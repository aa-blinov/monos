import crypto from 'crypto';
import fs from 'fs';
import { createMcpHandler, McpServer, ResourceTemplate, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { errorResponse } from './api-errors.js';
import { isThisComputerRequest } from './lan-access.js';
import { readMcpConfig } from './mcp-config.js';
import { httpError } from './utils.js';
import {
  createNote,
  getBacklinks,
  getTree,
  getTreeChildren,
  listTrashNotes,
  moveNote,
  readNote,
  renameNote,
  restoreNote,
  searchNotes,
  trashNote,
  updateNote,
} from './note-service.js';
import {
  listAttachments,
  listAttachmentTrash,
  readAttachment,
  renameAttachment,
  restoreAttachments,
  trashAttachments,
  uploadAttachment,
} from './attachment-service.js';
import {
  MAX_MCP_ATTACHMENT_UPLOAD,
  MAX_MCP_BODY_BYTES,
  registerMonosMcpCatalog,
} from '../../shared/mcp-catalog.js';

const packageInfo = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));

function formatLocalError(error) {
  const { body } = errorResponse(error);
  const detail = { ...body };
  if (typeof error.content === 'string') detail.content = error.content;
  if (typeof error.version === 'string') detail.version = error.version;
  if (error.changed === true) detail.changed = true;
  if (typeof error.path === 'string') detail.path = error.path;
  return detail;
}

function trashNotePayload(entry) {
  let tags = [];
  try { tags = JSON.parse(entry.tags || '[]'); } catch { /* keep an empty list */ }
  return {
    path: entry.original_path || entry.path,
    trashPath: entry.path,
    name: entry.title?.trim() || entry.name.replace(/\.md$/i, ''),
    category: entry.category || '',
    tags: Array.isArray(tags) ? tags : [],
    modified: entry.modified_at || null,
    trashedAt: entry.trashed_at || null,
    locked: Boolean(entry.locked),
    conflict: Boolean(entry.conflict),
  };
}

/** One registration catalogue serves every HTTP request; no note text or unlock session is kept in the server. */
export function createMonosMcpServer() {
  return registerMonosMcpCatalog({
    McpServer,
    ResourceTemplate,
    z,
    serverName: 'monos',
    version: packageInfo.version,
    options: {
      resourceTitlePrefix: 'Monos',
      descriptions: {
        search: 'Search titles, tags, properties and optionally note bodies. Uses Monos ranking and returns a page with hasMore and total. Supports path:, tag:, prop:, body:, updated: and negative filters.',
        readNote: 'Read a note from disk and return its exact Markdown plus a version for conflict-safe updates. Locked notes are refused, even if the Monos window has unlocked them.',
        trashNote: 'Move one note into Monos recoverable trash. Folders and permanent deletion are not available over MCP.',
        tree: 'Return the complete indexed folder and note tree without note bodies. This can be large.',
        renameNote: 'Rename one note inside its current folder. Wiki links and the index follow the new name. Folders are not renamed over MCP.',
        moveNote: 'Move one note to an existing folder inside the vault. Its attachments are carried with it. Folders are not moved over MCP.',
        restoreNote: 'Restore one note to the place it was deleted from. A taken name is never overwritten; the restored note receives a restored suffix.',
      },
    },
    adapter: {
      formatError: formatLocalError,
      invalidAttachmentError: (msg) => httpError(400, msg, 'invalid_attachment'),
      payloadTooLargeError: () => httpError(413, 'Attachment exceeds the 10 MiB MCP limit', 'payload_too_large'),
      search: ({ query, search_content: searchContent, limit, offset }) => searchNotes({
        query, searchContent, limit, offset, paginated: true,
      }),
      readNote: (path) => readNote(path, { allowUnlockedSession: false }),
      createNote: (args) => createNote({ ...args, agent: true }),
      updateNote: ({ path, content, baseVersion }) => updateNote(path, content, {
        baseVersion, allowUnlockedSession: false, agent: true,
      }),
      trashNote: (path) => trashNote(path, { agent: true }),
      getTree: () => getTree(),
      getTreeChildren: (args) => getTreeChildren(args.path, { limit: args.limit, offset: args.offset }),
      getBacklinks: (path) => getBacklinks(path),
      renameNote: ({ path, newName }) => renameNote(path, newName, { agent: true, allowFolders: false }),
      moveNote: ({ path, target }) => moveNote(path, target, { agent: true, allowFolders: false }),
      listTrash: ({ limit, offset }) => {
        const page = listTrashNotes({ limit, offset });
        return { ...page, entries: page.entries.map(trashNotePayload) };
      },
      restoreNote: (path) => restoreNote(path, { agent: true }),
      listAttachments: ({ limit, offset, folder }) => listAttachments({
        limit, offset, folder, allowUnlockedSession: false,
      }),
      readAttachment: (path) => readAttachment(path),
      uploadAttachment: ({ notePath, name, mime, data }) => uploadAttachment({
        notePath, name, mime, data, agent: true, requireNote: true, maxBytes: MAX_MCP_ATTACHMENT_UPLOAD,
      }),
      renameAttachment: ({ notePath, path, newName }) => renameAttachment({ notePath, path, newName, agent: true }),
      trashAttachment: (path) => trashAttachments([path], { agent: true, allowUnlockedSession: false }),
      listAttachmentTrash: () => listAttachmentTrash(),
      restoreAttachments: ({ batch, paths }) => restoreAttachments({ batch, paths, agent: true }),
    },
  });
}

function openHandler() {
  const handler = createMcpHandler(createMonosMcpServer, {
    legacy: 'stateless',
    responseMode: 'json',
    maxRequestBodySize: MAX_MCP_BODY_BYTES,
    onerror(error) { console.error('MCP request failed:', error); },
  });
  return {
    handler,
    node: toNodeHandler(handler, {
      maxRequestBodySize: MAX_MCP_BODY_BYTES,
      onerror(error) { console.error('MCP adapter failed:', error); },
    }),
  };
}

let runtime = openHandler();

function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * MCP is deliberately narrower than the rest of the API: direct loopback only, its own bearer token, no
 * browser Origin, no LAN cookie and no forwarding headers. Enabling LAN access therefore cannot expose it.
 */
export function registerMcpRuntime(app) {
  app.all('/mcp', (req, res, next) => {
    if (!readMcpConfig().enabled) {
      res.status(404).json({ detail: 'MCP is disabled', code: 'mcp_disabled' });
      return;
    }
    if (!isThisComputerRequest({ remoteAddress: req.socket.remoteAddress, headers: req.headers })) {
      res.status(403).json({ detail: 'MCP is available on this computer only', code: 'this_computer_only' });
      return;
    }
    if (req.get('Origin')) {
      res.status(403).json({ detail: 'MCP does not accept browser origins', code: 'origin' });
      return;
    }
    const match = /^Bearer\s+(.+)$/i.exec(String(req.get('Authorization') || ''));
    if (!tokenMatches(match?.[1], readMcpConfig().token)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="monos-mcp"');
      res.status(401).json({ detail: 'MCP token required', code: 'mcp_token_required' });
      return;
    }
    Promise.resolve(currentNodeHandler()(req, res, req.body)).catch(next);
  });
}

export async function closeMcpRuntime() {
  const closing = runtime;
  runtime = null;
  if (closing) await closing.handler.close();
}

function currentNodeHandler() {
  if (!runtime) runtime = openHandler();
  return runtime.node;
}

export { SUPPORTED_PROTOCOL_VERSIONS };
