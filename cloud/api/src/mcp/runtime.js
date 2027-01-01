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
import { replaceFrontmatterBody, splitFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
import {
  MAX_MCP_ATTACHMENT_UPLOAD,
  MAX_MCP_BODY_BYTES,
  registerMonosMcpCatalog,
} from '../../../../shared/mcp-catalog.js';
import {
  DEFAULT_MCP_SCOPE,
  canonicalOrigin,
  hasScope,
  mcpResourceUrl,
} from './oauth.js';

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

function getContext() {
  const ctx = mcpUserContext.getStore();
  if (!ctx?.userId) throw new CloudError(401, 'unauthorized', 'Authentication required');
  return ctx;
}

function requireCurrentUserId() {
  return getContext().userId;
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

function resourceMatchesOrigin(storedResource, req, config) {
  if (!storedResource) return true;
  try {
    const parsed = new URL(storedResource);
    const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    const origin = canonicalOrigin(req, config);
    return normalized === origin || normalized === `${origin}/mcp`;
  } catch {
    return false;
  }
}

function createCloudMcpServer({ vaultService }) {
  async function readUnlockedNote(target) {
    const userId = requireCurrentUserId();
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
        trashNote: 'Move one note into Monos Cloud recoverable trash.',
        moveNote: 'Move one note to a destination folder inside the vault. Wiki links follow the new location.',
      },
    },
    adapter: {
      formatError: errorPayload,
      invalidAttachmentError: (msg) => new CloudError(400, 'invalid_attachment', msg),
      payloadTooLargeError: () => new CloudError(413, 'payload_too_large', 'Attachment exceeds the 10 MiB MCP limit'),
      assertScope(requiredScope) {
        const ctx = getContext();
        if (!hasScope(ctx.scopes, requiredScope)) {
          throw new CloudError(403, 'insufficient_scope', `Token does not have required scope: ${requiredScope}`);
        }
      },

      // --- Core 19 tools ---
      search: ({ query, limit, offset }) => vaultService.search({
        userId: requireCurrentUserId(), query, limit, offset, sessionKey: '',
      }),
      readNote: async (target) => presentMcpNote(await readUnlockedNote(target)),
      createNote: async (args) => {
        const userId = requireCurrentUserId();
        if (!args.path && !args.title) {
          throw new CloudError(400, 'invalid_request', 'Provide title or path');
        }
        const { note, existed } = await vaultService.createNoteWithStatus({
          userId,
          path: args.path,
          title: args.title,
          category: args.category,
          tags: args.tags,
          content: args.content,
          openIfExists: Boolean(args.open_if_exists),
        });
        return { ...presentMcpNote(note), ...(args.open_if_exists ? { existed } : {}) };
      },
      updateNote: async ({ path, content, baseVersion }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const updated = await vaultService.updateNote({
          userId, noteId: resolved.id, content, baseVersion: baseVersion || resolved.currentVersion, sessionKey: '',
        });
        return presentMcpNote(updated);
      },
      conflictExtra: async (error, target) => {
        if (!(error instanceof NoteChangedError)) return {};
        try {
          const userId = requireCurrentUserId();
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
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target });
        return vaultService.deleteNote({ userId, noteId: resolved.id, permanent: false, sessionKey: '' });
      },
      getTree: () => vaultService.getTree({ userId: requireCurrentUserId(), sessionKey: '' }),
      getTreeChildren: ({ path, limit, offset }) => vaultService.getTreeChildren({
        userId: requireCurrentUserId(), requestPath: path, limit, offset, sessionKey: '',
      }),
      getBacklinks: async (target) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target });
        return vaultService.getBacklinks({ userId, noteId: resolved.id, sessionKey: '' });
      },
      renameNote: async ({ path, newName }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const res = await vaultService.renameNote({ userId, noteId: resolved.id, newName, sessionKey: '' });
        return { ...res, note: res?.note ? presentMcpNote(res.note) : res?.note };
      },
      moveNote: async ({ path, target }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const res = await vaultService.moveNote({ userId, noteId: resolved.id, targetFolder: target, sessionKey: '' });
        return { ...res, note: res?.note ? presentMcpNote(res.note) : res?.note };
      },
      listTrash: async ({ limit, offset }) => {
        const userId = requireCurrentUserId();
        const all = await vaultService.listTrash({ userId, limit: 1000 });
        const entries = all.slice(offset, offset + limit);
        return { entries, total: all.length, limit, offset, hasMore: offset + entries.length < all.length };
      },
      restoreNote: async (target) => {
        const userId = requireCurrentUserId();
        const noteId = await vaultService.resolveTrashedNoteId({ userId, target });
        const res = await vaultService.restoreTrash({ userId, noteId });
        return res?.path ? { ...res, path: displayPathOf(res.path) } : res;
      },
      listAttachments: async ({ limit, offset, folder, orphans_only: orphansOnly = false }) => {
        const userId = requireCurrentUserId();
        const { items, lockedNotes } = await vaultService.listAttachments({ userId, orphansOnly: Boolean(orphansOnly), sessionKey: '' });
        const prefix = normalizeFolderFilter(folder);
        const filtered = prefix ? items.filter((item) => item.path.startsWith(`${prefix}/`)) : items;
        const page = filtered.slice(offset, offset + limit);
        return { items: page, total: filtered.length, limit, offset, hasMore: offset + page.length < filtered.length, lockedNotes };
      },
      readAttachment: async (path) => {
        const userId = requireCurrentUserId();
        const { item, data } = await vaultService.getAttachmentBlob({ userId, attachmentPath: path });
        if (data.length > MAX_MCP_ATTACHMENT_UPLOAD) {
          throw new CloudError(413, 'payload_too_large', 'Attachment exceeds the 10 MiB MCP limit');
        }
        return { path: displayPathOf(item.path), name: item.name, mime: item.mime, size: item.size, content_base64: data.toString('base64') };
      },
      uploadAttachment: async ({ notePath, name, data }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: notePath });
        return vaultService.uploadAttachment({ userId, noteId: resolved.id, name, data });
      },
      renameAttachment: ({ path, newName }) => vaultService.renameAttachment({
        userId: requireCurrentUserId(), attachmentPath: path, newName,
      }),
      trashAttachment: async (path) => {
        const userId = requireCurrentUserId();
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
      listAttachmentTrash: () => vaultService.listAttachmentTrash({ userId: requireCurrentUserId() }),
      restoreAttachments: ({ batch, paths }) => vaultService.restoreAttachments({
        userId: requireCurrentUserId(), batchId: batch, paths: paths ?? null,
      }),

      // --- Extended full-vault tools (29) ---
      listNotes: async ({ limit, offset, sort, tag, favorite }) => {
        const userId = requireCurrentUserId();
        const page = await vaultService.listNotes({ userId, limit, offset, sort, tag, favorite, sessionKey: '' });
        return { ...page, limit, offset, hasMore: offset + page.notes.length < page.total };
      },
      patchNote: async ({ path, mode, old_text: oldText, new_text: newText, replace_all: replaceAll, base_version: baseVersion }) => {
        const userId = requireCurrentUserId();
        const note = await readUnlockedNote(path);
        let nextContent = note.content;
        if (mode === 'replace') {
          if (!oldText) throw new CloudError(400, 'invalid_request', 'old_text is required for mode=replace');
          const parts = note.content.split(oldText);
          if (parts.length === 1) throw new CloudError(400, 'patch_no_match', 'old_text was not found in note');
          if (!replaceAll && parts.length > 2) throw new CloudError(409, 'patch_ambiguous', 'old_text matched multiple locations; set replace_all=true or provide more context');
          nextContent = replaceAll ? parts.join(newText) : `${parts[0]}${newText}${parts.slice(1).join(oldText)}`;
        } else if (mode === 'append') {
          nextContent = note.content.endsWith('\n') || !note.content ? `${note.content}${newText}` : `${note.content}\n${newText}`;
        } else if (mode === 'prepend') {
          const split = splitFrontmatter(note.content);
          const nextBody = `${newText}${split.body && !newText.endsWith('\n') ? '\n' : ''}${split.body}`;
          nextContent = replaceFrontmatterBody(note.content, nextBody);
        }
        const updated = await vaultService.updateNote({
          userId, noteId: note.id, content: nextContent, baseVersion: baseVersion || note.version, sessionKey: '',
        });
        return presentMcpNote(updated);
      },
      updateNoteMetadata: async ({ path, title, category, tags, date, due, pinned, favorite, base_version: baseVersion }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const patch = {};
        if (title !== undefined) patch.title = title;
        if (category !== undefined) patch.category = category;
        if (tags !== undefined) patch.tags = tags;
        if (date !== undefined) patch.date = date;
        if (pinned !== undefined) patch.pinned = pinned;
        if (favorite !== undefined) patch.favorite = favorite;
        if (baseVersion !== undefined) patch.baseVersion = baseVersion;
        let updated = await vaultService.updateMetadata({ userId, noteId: resolved.id, patch, sessionKey: '' });
        if (due !== undefined) {
          updated = await vaultService.setProperty({
            userId,
            noteId: resolved.id,
            key: 'due',
            type: 'text',
            value: due || '',
            remove: !due,
            sessionKey: '',
          });
        }
        return presentMcpNote(updated);
      },
      setNoteProperty: async ({ path, key, type, value, remove }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        const updated = await vaultService.setProperty({ userId, noteId: resolved.id, key, type, value, remove, sessionKey: '' });
        return { id: updated.id, path: displayPathOf(updated.path), version: updated.version, properties: updated.properties };
      },
      setNoteColor: async ({ path, color }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        return vaultService.setNoteColor({ userId, noteId: resolved.id, color: color ?? null });
      },
      duplicateNote: async ({ path, suffix }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        return presentMcpNote(await vaultService.duplicateNote({ userId, noteId: resolved.id, suffix, sessionKey: '' }));
      },
      deleteNotePermanent: async (target) => {
        const userId = requireCurrentUserId();
        let noteId;
        try {
          noteId = (await vaultService.resolveNoteId({ userId, target })).id;
        } catch (err) {
          if (err instanceof CloudError && (err.code === 'not_found' || err.code === 'trashed')) {
            noteId = await vaultService.resolveTrashedNoteId({ userId, target });
          } else {
            throw err;
          }
        }
        return vaultService.deleteNote({ userId, noteId, permanent: true, sessionKey: '' });
      },
      noteHistory: async ({ path, action, version }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        if (action === 'list') return vaultService.listHistory({ userId, noteId: resolved.id });
        if (!version) throw new CloudError(400, 'invalid_request', 'version is required');
        if (action === 'read') return vaultService.getHistoryRevision({ userId, noteId: resolved.id, version, sessionKey: '' });
        return presentMcpNote(await vaultService.restoreHistoryRevision({ userId, noteId: resolved.id, version, sessionKey: '' }));
      },
      createFolder: (folderPath) => vaultService.createFolder({ userId: requireCurrentUserId(), folderPath }),
      renameFolder: ({ path, newName }) => vaultService.renameFolder({ userId: requireCurrentUserId(), folderPath: path, newName, sessionKey: '' }),
      moveFolder: ({ source, target }) => vaultService.moveFolder({ userId: requireCurrentUserId(), sourcePath: source, targetPath: target, sessionKey: '' }),
      deleteFolder: (folderPath) => vaultService.deleteFolder({ userId: requireCurrentUserId(), folderPath }),
      setFolderIcon: ({ path, icon, color }) => vaultService.setFolderIcon({ userId: requireCurrentUserId(), itemPath: path, icon, color }),
      listTags: async () => {
        const userId = requireCurrentUserId();
        const [tags, categories] = await Promise.all([
          vaultService.getTagStats({ userId, sessionKey: '' }),
          vaultService.listCategories({ userId, sessionKey: '' }),
        ]);
        return { tags, categories };
      },
      manageTags: async ({ action, tag, from, to, paths }) => {
        const userId = requireCurrentUserId();
        if (action === 'rename') {
          if (!from || !to) throw new CloudError(400, 'invalid_request', 'from and to are required for rename');
          return vaultService.renameTag({ userId, from, to, sessionKey: '' });
        }
        if (action === 'delete') {
          if (!tag) throw new CloudError(400, 'invalid_request', 'tag is required for delete');
          return vaultService.deleteTag({ userId, tag, sessionKey: '' });
        }
        if (!tag || !paths?.length) throw new CloudError(400, 'invalid_request', 'tag and paths are required for bulk operations');
        const ids = [];
        const notePaths = [];
        for (const p of paths) {
          const resolved = await vaultService.resolveNoteId({ userId, target: p });
          ids.push(resolved.id);
          notePaths.push(resolved.path);
        }
        return vaultService.bulkTag({ userId, ids, paths: notePaths, tag, remove: action === 'bulk_remove', sessionKey: '' });
      },
      queryTable: ({ query, sort, dir, limit }) => vaultService.getPropertyTable({
        userId: requireCurrentUserId(), query, sort, dir, limit, sessionKey: '',
      }),
      noteLinks: async ({ action, path, name, target_path: targetPath }) => {
        const userId = requireCurrentUserId();
        if (action === 'resolve_link') {
          if (!name) throw new CloudError(400, 'invalid_request', 'name is required for resolve_link');
          const match = await vaultService.resolveLink({ userId, name, sessionKey: '' });
          return { found: Boolean(match), ...(match || {}) };
        }
        if (!path) throw new CloudError(400, 'invalid_request', 'path is required');
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        if (action === 'neighbors') return vaultService.getNeighbors({ userId, noteId: resolved.id, sessionKey: '' });
        if (action === 'unlinked_mentions') return vaultService.getUnlinkedMentions({ userId, noteId: resolved.id, sessionKey: '' });
        let targetId;
        if (targetPath) targetId = (await vaultService.resolveNoteId({ userId, target: targetPath })).id;
        return vaultService.linkMention({ userId, sourceId: resolved.id, targetId, targetName: name, sessionKey: '' });
      },
      vaultGraph: ({ view, include_orphans: includeOrphans, stale_days: staleDays }) => {
        const userId = requireCurrentUserId();
        if (view === 'broken_links') return vaultService.getBrokenLinks({ userId, sessionKey: '' });
        if (view === 'maintenance') return vaultService.getMaintenance({ userId, sessionKey: '', staleDays });
        return vaultService.getGraph({ userId, includeOrphans, sessionKey: '' });
      },
      listTasks: () => vaultService.getTasks({ userId: requireCurrentUserId(), sessionKey: '' }),
      toggleTask: async ({ path, line_index: lineIndex, checked, todo_completed: todoCompleted }) => {
        const userId = requireCurrentUserId();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        return vaultService.toggleTask({ userId, noteId: resolved.id, lineIndex, checked, todoCompleted, sessionKey: '' });
      },
      ocr: ({ action }) => {
        const userId = requireCurrentUserId();
        return action === 'reindex' ? vaultService.reindexOcr({ userId }) : vaultService.getOcrStatus({ userId });
      },
      noteComments: async ({ action, path, share_id: shareId, note_share_id: noteShareId, comment_id: commentId, body, quote, parent_id: parentId, resolved }) => {
        const { userId, userEmail } = getContext();
        const noteId = path ? (await vaultService.resolveNoteId({ userId, target: path })).id : undefined;
        if (action === 'list') return vaultService.listComments({ userId, noteId, shareId: shareId || '', noteShareId: noteShareId || '' });
        if (action === 'create') {
          if (!body) throw new CloudError(400, 'invalid_request', 'body is required');
          return vaultService.createComment({
            userId, authorEmail: userEmail, noteId, shareId: shareId || '', noteShareId: noteShareId || '', body, quote: quote || '', parentId: parentId ?? null,
          });
        }
        if (!commentId) throw new CloudError(400, 'invalid_request', 'comment_id is required');
        if (action === 'update') {
          return vaultService.updateComment({
            userId, actorEmail: userEmail, noteId, shareId: shareId || '', noteShareId: noteShareId || '', commentId, body, resolved,
          });
        }
        return vaultService.deleteComment({ userId, noteId, shareId: shareId || '', noteShareId: noteShareId || '', commentId });
      },
      shareNote: async ({ action, path, email, permission, share_id: shareId, expires_in_days: expiresInDays, password, lang }) => {
        const { userId, userEmail } = getContext();
        const resolved = await vaultService.resolveNoteId({ userId, target: path });
        if (action === 'get') return vaultService.getNoteShare({ userId, noteId: resolved.id });
        if (action === 'create') {
          return vaultService.createNoteShare({
            userId, noteId: resolved.id, expiresInDays: expiresInDays ?? null, password: password || null, lang: lang || 'ru',
          });
        }
        if (action === 'delete') return vaultService.deleteNoteShare({ userId, noteId: resolved.id });
        if (action === 'list_collaborators') return vaultService.listNoteCollaborators({ userId, noteId: resolved.id });
        if (action === 'add_collaborator') {
          if (!email) throw new CloudError(400, 'invalid_request', 'email is required');
          return vaultService.createNoteCollaborator({ userId, ownerEmail: userEmail, noteId: resolved.id, email, permission: permission || 'read' });
        }
        if (!shareId) throw new CloudError(400, 'invalid_request', 'share_id is required');
        if (action === 'update_collaborator') {
          return vaultService.updateNoteCollaborator({ userId, noteId: resolved.id, shareId, permission: permission || 'read' });
        }
        return vaultService.deleteNoteCollaborator({ userId, noteId: resolved.id, shareId });
      },
      shareFolder: async ({ action, folder_path: folderPath, email, permission, share_id: shareId, title, password, expires_in_days: expiresInDays, allow_copy: allowCopy, lang, custom_domain: customDomain }) => {
        const { userId, userEmail } = getContext();
        if (action === 'list') return vaultService.listFolderShares({ userId });
        if (action === 'list_public') return vaultService.listPublicFolderShares({ userId });
        if (action === 'share') {
          if (!folderPath || !email) throw new CloudError(400, 'invalid_request', 'folder_path and email are required');
          return vaultService.createFolderShare({ userId, ownerEmail: userEmail, folderPath, email, permission: permission || 'read' });
        }
        if (action === 'update') {
          if (!shareId) throw new CloudError(400, 'invalid_request', 'share_id is required');
          return vaultService.updateFolderShare({ userId, shareId, permission: permission || 'read' });
        }
        if (action === 'unshare') {
          if (!shareId) throw new CloudError(400, 'invalid_request', 'share_id is required');
          return vaultService.deleteFolderShare({ userId, shareId });
        }
        if (!folderPath) throw new CloudError(400, 'invalid_request', 'folder_path is required');
        if (action === 'publish') {
          return vaultService.createPublicFolderShare({
            userId,
            folderPath,
            title: title || '',
            password: password || null,
            expiresInDays: expiresInDays ?? null,
            allowCopy: allowCopy !== false,
            lang: lang || 'ru',
            customDomain: customDomain ?? null,
          });
        }
        return vaultService.deletePublicFolderShare({ userId, folderPath });
      },
      sharedWithMe: async ({ action, share_id: shareId, note_id: noteId, title, content, base_version: baseVersion }) => {
        const userId = requireCurrentUserId();
        if (action === 'list_shares') {
          const [folders, notes] = await Promise.all([
            vaultService.listFolderShares({ userId }),
            vaultService.listNoteUserShares({ userId }),
          ]);
          return { folders, notes };
        }
        if (!shareId) throw new CloudError(400, 'invalid_request', 'share_id is required');
        if (action === 'read_note') return vaultService.readSharedNote({ userId, noteShareId: shareId });
        if (action === 'update_note') {
          if (content === undefined || !baseVersion) throw new CloudError(400, 'invalid_request', 'content and base_version are required');
          return vaultService.updateSharedNote({ userId, noteShareId: shareId, content, baseVersion });
        }
        if (action === 'list_folder_notes') return vaultService.listSharedFolderNotes({ userId, shareId });
        if (action === 'create_folder_note') {
          if (!title) throw new CloudError(400, 'invalid_request', 'title is required');
          return vaultService.createSharedFolderNote({ userId, shareId, title, content: content || '' });
        }
        if (!noteId) throw new CloudError(400, 'invalid_request', 'note_id is required');
        if (action === 'read_folder_note') return vaultService.readSharedFolderNote({ userId, shareId, noteId });
        if (content === undefined || !baseVersion) throw new CloudError(400, 'invalid_request', 'content and base_version are required');
        return vaultService.updateSharedFolderNote({ userId, shareId, noteId, content, baseVersion });
      },
      templates: ({ action, custom_templates: customTemplates, hidden_library_template_ids: hiddenLibraryTemplateIds }) => {
        const userId = requireCurrentUserId();
        if (action === 'set') {
          return vaultService.setTemplates({
            userId,
            data: {
              customTemplates: Array.isArray(customTemplates) ? customTemplates : [],
              hiddenLibraryTemplateIds: Array.isArray(hiddenLibraryTemplateIds) ? hiddenLibraryTemplateIds : [],
            },
          });
        }
        return vaultService.getTemplates({ userId });
      },
      savedSearches: ({ action, items }) => {
        const userId = requireCurrentUserId();
        if (action === 'set') return vaultService.setSavedSearches({ userId, data: Array.isArray(items) ? items : [] });
        return vaultService.getSavedSearches({ userId });
      },
      preferences: async ({ action, patch }) => {
        const userId = requireCurrentUserId();
        if (action === 'set') {
          const current = (await vaultService.getPreferences({ userId })) || {};
          const merged = { ...current, ...(patch && typeof patch === 'object' ? patch : {}) };
          return vaultService.setPreferences({ userId, data: merged });
        }
        return vaultService.getPreferences({ userId });
      },
      notifications: ({ action, unread_only: unreadOnly, limit, notification_id: notificationId }) => {
        const userId = requireCurrentUserId();
        if (action === 'mark_all_read') return vaultService.markAllNotificationsRead({ userId });
        if (action === 'mark_read') {
          if (!notificationId) throw new CloudError(400, 'invalid_request', 'notification_id is required');
          return vaultService.markNotificationRead({ userId, notificationId });
        }
        return vaultService.listNotifications({ userId, unreadOnly: Boolean(unreadOnly), limit });
      },
    },
  });
}

export function createCloudMcpMiddleware({
  repo,
  vaultService,
  config = null,
  clock = () => Date.now(),
  rateLimitStore = null,
  metrics = null,
} = {}) {
  const handler = createMcpHandler(
    () => createCloudMcpServer({ vaultService }),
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

  const MCP_BURST_MAX = 300;
  const MCP_BURST_WINDOW_MS = 60_000;
  const MCP_AUTHFAIL_MAX = 30;
  const MCP_AUTHFAIL_WINDOW_MS = 5 * 60_000;
  const hasLimiter = Boolean(rateLimitStore && typeof rateLimitStore.hit === 'function');

  function sendRateLimited(res, resetAt, now) {
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(429).json({ detail: 'Too many requests', code: 'too_many_requests' });
  }

  async function unauthorized(req, res, code, detail, { countFailure = false } = {}) {
    if (countFailure && hasLimiter) {
      const now = clock();
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      const failHit = await rateLimitStore.hit(`mcp:authfail:${ip}`, now, MCP_AUTHFAIL_WINDOW_MS);
      if (failHit && Number.isInteger(failHit.count) && failHit.count > MCP_AUTHFAIL_MAX) {
        sendRateLimited(res, failHit.resetAt, now);
        return;
      }
    }
    const origin = canonicalOrigin(req, config);
    const metaUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
    res.setHeader(
      'WWW-Authenticate',
      `Bearer realm="monos-cloud-mcp", resource_metadata="${metaUrl}", scope="${DEFAULT_MCP_SCOPE}"`,
    );
    res.status(401).json({ detail, code });
  }

  async function middleware(req, res, next) {
    if (req.get('Origin')) {
      res.status(403).json({ detail: 'MCP does not accept browser origins', code: 'origin' });
      return;
    }
    try {
      const now = clock();
      if (hasLimiter) {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const hit = await rateLimitStore.hit(`mcp:ip:${ip}`, now, MCP_BURST_WINDOW_MS);
        if (!hit || typeof hit !== 'object' || !Number.isInteger(hit.count) || hit.count < 1 || !Number.isFinite(hit.resetAt)) {
          next(new CloudError(500, 'invalid_rate_limit_result', 'Rate-limit store returned a malformed result'));
          return;
        }
        res.setHeader('X-RateLimit-Limit', String(MCP_BURST_MAX));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, MCP_BURST_MAX - hit.count)));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(hit.resetAt / 1000)));
        if (hit.count > MCP_BURST_MAX) {
          sendRateLimited(res, hit.resetAt, now);
          return;
        }
      }

      const match = /^Bearer\s+(\S+)$/i.exec(String(req.get('Authorization') || '').trim());
      if (!match?.[1]) {
        await unauthorized(req, res, 'mcp_token_required', 'MCP token required');
        return;
      }
      const rawToken = match[1];
      const tokenHash = hashCode(rawToken);
      let authCtx = null;

      if (rawToken.startsWith('mco_at_') && typeof repo?.findOAuthAccessToken === 'function') {
        const foundOAuth = await repo.findOAuthAccessToken({ tokenHash, now });
        if (!foundOAuth || foundOAuth.disabled || !foundOAuth.user) {
          await unauthorized(req, res, 'invalid_mcp_token', 'Invalid or expired OAuth token', { countFailure: true });
          return;
        }
        assertPublicUserShape(foundOAuth.user);
        if (!Number.isInteger(foundOAuth.user.verifiedAt)) {
          await unauthorized(req, res, 'invalid_mcp_token', 'Invalid or expired OAuth token', { countFailure: true });
          return;
        }
        if (!resourceMatchesOrigin(foundOAuth.token.resource, req, config)) {
          await unauthorized(req, res, 'invalid_mcp_token', `Token is not valid for ${mcpResourceUrl(req, config)}`, { countFailure: true });
          return;
        }
        if (typeof repo.touchOAuthToken === 'function') {
          try { await repo.touchOAuthToken({ tokenId: foundOAuth.token.id, now }); } catch { /* ignore */ }
        }
        authCtx = {
          userId: foundOAuth.user.id,
          userEmail: foundOAuth.user.email,
          scopes: foundOAuth.token.scope || 'mcp:read',
          authType: 'oauth',
          tokenId: null,
          tokenName: `OAuth: ${foundOAuth.token.clientName}`,
        };
      } else {
        if (typeof repo?.findUserByMcpTokenHash !== 'function') {
          await unauthorized(req, res, 'invalid_mcp_token', 'Invalid or disabled MCP token', { countFailure: true });
          return;
        }
        const found = await repo.findUserByMcpTokenHash(tokenHash);
        if (found && !found.disabled && found.mcp?.enabled && found.user) {
          assertPublicUserShape(found.user);
          if (!Number.isInteger(found.user.verifiedAt)) {
            await unauthorized(req, res, 'invalid_mcp_token', 'Invalid or disabled MCP token', { countFailure: true });
            return;
          }
          if (found.mcp.tokenId && typeof repo.touchMcpToken === 'function') {
            try { await repo.touchMcpToken({ tokenId: found.mcp.tokenId, now }); } catch { /* ignore */ }
          }
          authCtx = {
            userId: found.user.id,
            userEmail: found.user.email,
            scopes: found.mcp.scopes || DEFAULT_MCP_SCOPE,
            authType: 'pat',
            tokenId: found.mcp.tokenId ?? null,
            tokenName: found.mcp.tokenName ?? 'Default',
          };
        } else {
          await unauthorized(req, res, 'invalid_mcp_token', 'Invalid or disabled MCP token', { countFailure: true });
          return;
        }
      }

      const rpcMethod = typeof req.body?.method === 'string' ? req.body.method : '';
      const auditedMethod = rpcMethod === 'tools/call' || rpcMethod === 'resources/read' || rpcMethod === 'prompts/get';
      const toolName = rpcMethod === 'resources/read'
        ? String(req.body?.params?.uri || '').slice(0, 160)
        : String(req.body?.params?.name || '').slice(0, 120);
      if (auditedMethod) {
        res.once('finish', () => {
          const callStatus = res.statusCode < 400 ? 'ok' : 'error';
          metrics?.recordMcpCall({ method: rpcMethod, tool: toolName || 'unknown', status: callStatus });
          if (typeof repo.recordMcpAudit === 'function') {
            Promise.resolve(repo.recordMcpAudit({
              userId: authCtx.userId,
              tokenId: authCtx.tokenId,
              tokenName: authCtx.tokenName,
              method: rpcMethod,
              toolName: toolName || null,
              status: callStatus,
              now: Date.now(),
            })).catch(() => {});
          }
        });
      }
      await mcpUserContext.run(authCtx, () => Promise.resolve(nodeHandler(req, res, req.body)));
    } catch (err) {
      next(err);
    }
  }

  return {
    middleware,
    close: () => handler.close(),
  };
}
