import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createMcpHandler, McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { hashCode } from '../auth/codes.js';
import { assertPublicUserShape } from '../auth/user-record.js';
import { NoteChangedError } from '../vault/service.js';
import { displayPathOf, stripNotesPrefix } from '../vault/path.js';
import {
  MAX_MCP_ATTACHMENT_UPLOAD,
  MAX_MCP_BODY_BYTES,
  registerMonosMcpCatalog,
} from '../../../../shared/mcp-catalog.js';

const packageInfo = JSON.parse(fs.readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
const mcpUserContext = new AsyncLocalStorage();

function errorPayload(error) {
  if (error instanceof NoteChangedError) {
    return { code: 'note_changed', detail: error.detail, changed: true, version: error.currentVersion };
  }
  if (error instanceof CloudError) {
    return { code: error.code, detail: error.detail };
  }
  return { code: 'internal_error', detail: 'Internal server error' };
}

function requireCurrentUserId(getUserId) {
  const userId = getUserId();
  if (!userId) throw new CloudError(401, 'unauthorized', 'Authentication required');
  return userId;
}

function normalizeFolderFilter(raw) {
  const stripped = stripNotesPrefix(String(raw ?? '').trim()).replace(/\/+$/, '');
  return stripped ? displayPathOf(stripped) : '';
}

function presentMcpNote(note) {
  return {
    id: note.id,
    path: displayPathOf(note.path),
    name: note.name,
    content: note.content,
    version: note.version,
    modified: note.updatedAt,
    created: note.createdAt,
    tags: note.tags,
    category: note.category,
    pinned: note.pinned,
    favorite: note.favorite,
    properties: note.properties,
  };
}

function createCloudMcpServer({ vaultService, getUserId }) {
  async function readUnlockedNote(target) {
    const userId = requireCurrentUserId(getUserId);
    const resolved = await vaultService.resolveNoteId({ userId, target });
    const note = await vaultService.readNote({ userId, noteId: resolved.id, sessionKey: '' });
    if (note.locked) {
      throw new CloudError(423, 'locked', 'Locked notes cannot be read over MCP');
    }
    return note;
  }

  return registerMonosMcpCatalog({
    McpServer,
    ResourceTemplate,
    z,
    serverName: 'monos-cloud',
    version: packageInfo.version,
    options: {
      resourceTitlePrefix: 'Monos Cloud',
      noteTargetDescription: 'Vault-relative Markdown path (for example notes/Projects/Plan.md or Projects/Plan.md) or note UUID',
      allowEmptyMoveTarget: true,
      optionalRenameNotePath: true,
      descriptions: {
        search: 'Search titles, tags, properties and unlocked note bodies in Monos Cloud. Returns a page with hasMore and total. Supports path:, tag:, prop:, is:pinned, is:favorite and negative filters.',
        searchContent: 'Accepted for Local MCP compatibility; Cloud searches unlocked note bodies as well',
        readNote: 'Read a Cloud note by path or UUID and return its exact Markdown plus a version UUID for conflict-safe updates. Locked notes are refused.',
        trashNote: 'Move one note into Monos Cloud recoverable trash. Folders and permanent deletion are not available over MCP.',
        moveNote: 'Move one note to a destination folder inside the vault. Wiki links follow the new location.',
      },
    },
    adapter: {
      formatError: errorPayload,
      invalidAttachmentError: (msg) => new CloudError(400, 'invalid_attachment', msg),
      payloadTooLargeError: () => new CloudError(413, 'payload_too_large', 'Attachment exceeds the 10 MiB MCP limit'),
      search: ({ query, limit, offset }) => vaultService.search({
        userId: requireCurrentUserId(getUserId), query, limit, offset, sessionKey: '',
      }),
      readNote: async (target) => presentMcpNote(await readUnlockedNote(target)),
      createNote: async (args) => {
        const userId = requireCurrentUserId(getUserId);
        const { note } = await vaultService.createNoteWithStatus({
          userId, title: args.title, category: args.category, tags: args.tags, content: args.content, openIfExists: false,
        });
        return presentMcpNote(note);
      },
      updateNote: async ({ path, content, baseVersion }) => {
        const userId = requireCurrentUserId(getUserId);
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const updated = await vaultService.updateNote({
          userId, noteId: resolved.id, content, baseVersion: baseVersion || resolved.currentVersion, sessionKey: '',
        });
        return presentMcpNote(updated);
      },
      conflictExtra: async (error, target) => {
        if (!(error instanceof NoteChangedError)) return {};
        try {
          const userId = requireCurrentUserId(getUserId);
          const resolved = await vaultService.resolveNoteId({ userId, target });
          const extra = { path: resolved.path };
          const latest = await vaultService.readNote({ userId, noteId: resolved.id, sessionKey: '' });
          if (!latest.locked) extra.content = latest.content;
          return extra;
        } catch {
          return {};
        }
      },
      trashNote: async (target) => {
        const userId = requireCurrentUserId(getUserId);
        const resolved = await vaultService.resolveNoteId({ userId, target });
        return vaultService.deleteNote({ userId, noteId: resolved.id, permanent: false, sessionKey: '' });
      },
      getTree: () => vaultService.getTree({ userId: requireCurrentUserId(getUserId), sessionKey: '' }),
      getTreeChildren: ({ path, limit, offset }) => vaultService.getTreeChildren({
        userId: requireCurrentUserId(getUserId), requestPath: path, limit, offset, sessionKey: '',
      }),
      getBacklinks: async (target) => {
        const userId = requireCurrentUserId(getUserId);
        const resolved = await vaultService.resolveNoteId({ userId, target });
        return vaultService.getBacklinks({ userId, noteId: resolved.id, sessionKey: '' });
      },
      renameNote: async ({ path, newName }) => {
        const userId = requireCurrentUserId(getUserId);
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const res = await vaultService.renameNote({ userId, noteId: resolved.id, newName, sessionKey: '' });
        return { ...res, note: res?.note ? presentMcpNote(res.note) : res?.note };
      },
      moveNote: async ({ path, target }) => {
        const userId = requireCurrentUserId(getUserId);
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const res = await vaultService.moveNote({ userId, noteId: resolved.id, targetFolder: target, sessionKey: '' });
        return { ...res, note: res?.note ? presentMcpNote(res.note) : res?.note };
      },
      listTrash: async ({ limit, offset }) => {
        const userId = requireCurrentUserId(getUserId);
        const all = await vaultService.listTrash({ userId, limit: 1000 });
        const entries = all.slice(offset, offset + limit);
        return { entries, total: all.length, limit, offset, hasMore: offset + entries.length < all.length };
      },
      restoreNote: async (target) => {
        const userId = requireCurrentUserId(getUserId);
        const noteId = await vaultService.resolveTrashedNoteId({ userId, target });
        const res = await vaultService.restoreTrash({ userId, noteId });
        return res?.path ? { ...res, path: displayPathOf(res.path) } : res;
      },
      listAttachments: async ({ limit, offset, folder }) => {
        const userId = requireCurrentUserId(getUserId);
        const { items, lockedNotes } = await vaultService.listAttachments({ userId, sessionKey: '' });
        const prefix = normalizeFolderFilter(folder);
        const filtered = prefix ? items.filter((item) => item.path.startsWith(`${prefix}/`)) : items;
        const page = filtered.slice(offset, offset + limit);
        return { items: page, total: filtered.length, limit, offset, hasMore: offset + page.length < filtered.length, lockedNotes };
      },
      readAttachment: async (path) => {
        const userId = requireCurrentUserId(getUserId);
        const { item, data } = await vaultService.getAttachmentBlob({ userId, attachmentPath: path });
        if (data.length > MAX_MCP_ATTACHMENT_UPLOAD) {
          throw new CloudError(413, 'payload_too_large', 'Attachment exceeds the 10 MiB MCP limit');
        }
        return { path: displayPathOf(item.path), name: item.name, mime: item.mime, size: item.size, content_base64: data.toString('base64') };
      },
      uploadAttachment: async ({ notePath, name, data }) => {
        const userId = requireCurrentUserId(getUserId);
        const resolved = await vaultService.resolveNoteId({ userId, target: notePath });
        return vaultService.uploadAttachment({ userId, noteId: resolved.id, name, data });
      },
      renameAttachment: ({ path, newName }) => vaultService.renameAttachment({
        userId: requireCurrentUserId(getUserId), attachmentPath: path, newName,
      }),
      trashAttachment: async (path) => {
        const userId = requireCurrentUserId(getUserId);
        const normalized = displayPathOf(stripNotesPrefix(path));
        const { items, lockedNotes } = await vaultService.listAttachments({ userId, sessionKey: '' });
        if (lockedNotes > 0) {
          throw new CloudError(409, 'attachment_usage_unknown', 'Cannot confirm attachment is unused while locked notes exist');
        }
        const match = items.find((item) => item.path === normalized);
        if (!match) throw new CloudError(404, 'not_found', 'Attachment not found');
        if (match.usedBy.length > 0) throw new CloudError(409, 'attachment_in_use', 'Attachment is still used by a note');
        return vaultService.deleteAttachments({ userId, paths: [normalized] });
      },
      listAttachmentTrash: () => vaultService.listAttachmentTrash({ userId: requireCurrentUserId(getUserId) }),
      restoreAttachments: ({ batch, paths }) => vaultService.restoreAttachments({
        userId: requireCurrentUserId(getUserId), batchId: batch, paths: paths ?? null,
      }),
    },
  });
}

export function createCloudMcpMiddleware({ repo, vaultService } = {}) {
  const handler = createMcpHandler(
    () => createCloudMcpServer({ vaultService, getUserId: () => mcpUserContext.getStore() || null }),
    {
      legacy: 'stateless',
      responseMode: 'json',
      maxRequestBodySize: MAX_MCP_BODY_BYTES,
      onerror() {
        console.error('monos-cloud-api mcp error [mcp_request_failed]');
      },
    },
  );
  const nodeHandler = toNodeHandler(handler, {
    maxRequestBodySize: MAX_MCP_BODY_BYTES,
    onerror() {
      console.error('monos-cloud-api mcp error [mcp_adapter_failed]');
    },
  });

  function unauthorized(res, code, detail) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="monos-cloud-mcp"');
    res.status(401).json({ detail, code });
  }

  async function middleware(req, res, next) {
    if (req.get('Origin')) {
      res.status(403).json({ detail: 'MCP does not accept browser origins', code: 'origin' });
      return;
    }
    const match = /^Bearer\s+(\S+)$/i.exec(String(req.get('Authorization') || '').trim());
    if (!match?.[1]) {
      unauthorized(res, 'mcp_token_required', 'MCP token required');
      return;
    }
    if (typeof repo?.findUserByMcpTokenHash !== 'function') {
      unauthorized(res, 'invalid_mcp_token', 'Invalid or disabled MCP token');
      return;
    }
    try {
      const tokenHash = hashCode(match[1]);
      const found = await repo.findUserByMcpTokenHash(tokenHash);
      if (!found || found.disabled || !found.mcp?.enabled || !found.user) {
        unauthorized(res, 'invalid_mcp_token', 'Invalid or disabled MCP token');
        return;
      }
      assertPublicUserShape(found.user);
      if (!Number.isInteger(found.user.verifiedAt)) {
        unauthorized(res, 'invalid_mcp_token', 'Invalid or disabled MCP token');
        return;
      }
      const now = Date.now();
      if (found.mcp.tokenId && typeof repo.touchMcpToken === 'function') {
        try { await repo.touchMcpToken({ tokenId: found.mcp.tokenId, now }); } catch { /* ignore */ }
      }
      const rpcMethod = typeof req.body?.method === 'string' ? req.body.method : '';
      const auditedMethod = rpcMethod === 'tools/call' || rpcMethod === 'resources/read' || rpcMethod === 'prompts/get';
      const toolName = rpcMethod === 'resources/read'
        ? String(req.body?.params?.uri || '').slice(0, 160)
        : String(req.body?.params?.name || '').slice(0, 120);
      if (auditedMethod && typeof repo.recordMcpAudit === 'function') {
        res.once('finish', () => {
          Promise.resolve(repo.recordMcpAudit({
            userId: found.user.id,
            tokenId: found.mcp.tokenId ?? null,
            tokenName: found.mcp.tokenName ?? 'Default',
            method: rpcMethod,
            toolName: toolName || null,
            status: res.statusCode < 400 ? 'ok' : 'error',
            now: Date.now(),
          })).catch(() => {});
        });
      }
      await mcpUserContext.run(found.user.id, () => Promise.resolve(nodeHandler(req, res, req.body)));
    } catch (err) {
      next(err);
    }
  }

  return {
    middleware,
    close: () => handler.close(),
  };
}
