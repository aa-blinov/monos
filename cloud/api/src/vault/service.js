import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CloudError } from '../errors.js';
import { readValidClock } from '../auth/time.js';
import { parseFrontmatter, upsertFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
import { cardExcerpt } from '../../../../webui/frontend/src/lib/card-excerpt.js';
import {
  displayPathOf,
  stripNotesPrefix,
  validateAttachmentName,
  validateAttachmentPath,
  validatePortableFolderPath,
  validatePortableNotePath,
} from './path.js';
import { presentNoteDetail, presentNoteSummary, presentNoteSummaryFromIndex } from './presenter.js';
import {
  applyBulkTagInContent,
  buildPropertyTable,
  collectCategories,
  collectTags,
  replaceTagInContent,
  setFrontmatterKey,
  updateMetadataInContent,
} from './frontmatter-ops.js';
import {
  buildGraph,
  extractAttachmentRefs,
  findBacklinks,
  findBrokenLinks,
  findNeighbors,
  findUnlinkedMentions,
  linkFirstMention,
  relinkContentForRenames,
  resolveWikiLink,
  suggestNotes,
} from './links.js';
import { searchIndexedVaultNotes, searchVaultNotes, tokenizeQuery } from './search.js';
import { isLockedNote, lockContent, readWithSession, sealWithSession, unlockContent } from './lock.js';
import { renderPrintableNote, renderPrintableTree } from './print.js';
import { buildZipBuffer, readZipEntries, TRANSFER_MANIFEST_FILE } from './archive.js';
import { extractNoteIndexEntry } from './indexer.js';
import { getAttachmentThumbnail, purgeOldThumbnails } from './thumbnails.js';

export const CLOUD_PARITY_CAPABILITIES = Object.freeze([
  'notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'notes.rename', 'notes.move',
  'tree.read', 'search', 'links.resolve', 'tags.list', 'notes.properties', 'notes.color', 'notes.pins',
  'favorites', 'map', 'attachments', 'trash', 'templates', 'savedSearches', 'locks', 'history', 'export',
  'commandPalette', 'help',
]);

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_LIST_LIMIT = 100;
const RENDERABLE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp', '.heic', '.tiff', '.pdf']);
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.tiff': 'image/tiff',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const KIND_BY_EXT = new Map([
  ['.jpg', 'image'], ['.jpeg', 'image'], ['.png', 'image'], ['.gif', 'image'],
  ['.webp', 'image'], ['.avif', 'image'], ['.svg', 'image'], ['.bmp', 'image'],
  ['.heic', 'image'], ['.tiff', 'image'],
  ['.pdf', 'pdf'],
  ['.mp4', 'video'], ['.mov', 'video'], ['.webm', 'video'], ['.m4v', 'video'],
  ['.mkv', 'video'], ['.avi', 'video'],
  ['.mp3', 'audio'], ['.m4a', 'audio'], ['.wav', 'audio'], ['.ogg', 'audio'],
  ['.flac', 'audio'], ['.aac', 'audio'], ['.opus', 'audio'],
]);

export function attachmentMimeForPath(filePath) {
  return MIME_BY_EXT[path.extname(String(filePath ?? '')).toLowerCase()] || 'application/octet-stream';
}

export function attachmentKind(name) {
  return KIND_BY_EXT.get(path.extname(String(name ?? '')).toLowerCase()) || 'file';
}

function attachmentFolderOf(displayPath) {
  const clean = stripNotesPrefix(displayPath);
  const parts = clean.split('/').filter(Boolean);
  const idx = parts.lastIndexOf('_attachments');
  if (idx > 0) return parts.slice(0, idx).join('/');
  return '';
}

export function isRenderableAttachment(filePath) {
  return RENDERABLE_EXTS.has(path.extname(String(filePath ?? '')).toLowerCase());
}

export class NoteChangedError extends CloudError {
  constructor(currentVersion) {
    super(409, 'note_changed', 'The note changed on the server');
    this.name = 'NoteChangedError';
    this.statusCode = 409;
    this.currentVersion = currentVersion;
  }
}

function invalidPagination() {
  return new CloudError(400, 'invalid_pagination', 'Invalid pagination parameters');
}

function invalidTreeCursor() {
  return new CloudError(400, 'invalid_cursor', 'Invalid tree cursor');
}

function noteNotFound() {
  return new CloudError(404, 'not_found', 'Note not found');
}

function noteExists() {
  return new CloudError(409, 'note_exists', 'A note with this path already exists');
}

function noteObjectMissing() {
  return new CloudError(500, 'note_object_missing', 'Note content object is missing');
}

function lockedError() {
  return new CloudError(423, 'locked', 'This note is locked');
}

function assertPagination(limit, offset) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) throw invalidPagination();
  if (!Number.isInteger(offset) || offset < 0) throw invalidPagination();
}

function encodeTreeCursor(parentPath, row) {
  return Buffer.from(JSON.stringify({ v: 1, parent: parentPath, is_dir: row.is_dir, name: row.name, path: row.path }), 'utf8').toString('base64url');
}

function decodeTreeCursor(cursor, parentPath) {
  try {
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw invalidTreeCursor();
    }
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw invalidTreeCursor();
    const val = JSON.parse(decoded.toString('utf8'));
    if (val?.v !== 1 || val.parent !== parentPath || ![0, 1].includes(val.is_dir)
      || typeof val.name !== 'string' || typeof val.path !== 'string'
      || val.path !== `${parentPath}/${val.name}`) {
      throw invalidTreeCursor();
    }
    return val;
  } catch (err) {
    if (err instanceof CloudError) throw err;
    throw invalidTreeCursor();
  }
}

function uniquePortablePath(repo, vaultId, desiredPath) {
  if (!repo.findNoteByPath({ vaultId, path: desiredPath })) return desiredPath;
  const dir = desiredPath.includes('/') ? `${desiredPath.slice(0, desiredPath.lastIndexOf('/'))}/` : '';
  const file = desiredPath.slice(dir.length);
  const base = file.replace(/\.md$/i, '');
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${dir}${base} ${idx}.md`;
    if (!repo.findNoteByPath({ vaultId, path: candidate })) return candidate;
    idx += 1;
  }
  throw noteExists();
}

function uniqueAttachmentPath(repo, vaultId, dir, rawName) {
  const cleanName = validateAttachmentName(rawName);
  const folderPrefix = dir ? `${dir}/_attachments/` : '_attachments/';
  const first = `${folderPrefix}${cleanName}`;
  if (!repo.findAttachmentByPath({ vaultId, path: first })) return { path: first, name: cleanName };
  const ext = path.extname(cleanName);
  const stem = cleanName.slice(0, cleanName.length - ext.length);
  let idx = 2;
  while (idx < 1000) {
    const candidateName = `${stem}-${idx}${ext}`;
    const candidatePath = `${folderPrefix}${candidateName}`;
    if (!repo.findAttachmentByPath({ vaultId, path: candidatePath })) return { path: candidatePath, name: candidateName };
    idx += 1;
  }
  throw new CloudError(409, 'attachment_exists', 'Attachment already exists');
}

function noteFolderOf(portablePath) {
  const idx = String(portablePath ?? '').lastIndexOf('/');
  return idx === -1 ? '' : portablePath.slice(0, idx);
}

function sanitizeSegment(name) {
  return String(name ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

export function createVaultService({
  repo,
  objects,
  clock = () => Date.now(),
  generateId,
  onDiagnostic,
  eventBus = null,
  thumbCacheDir = '',
  uploadTempDir = '',
} = {}) {
  if (typeof generateId !== 'function') {
    throw new CloudError(500, 'invalid_service_config', 'createVaultService requires an explicit generateId function');
  }
  const diagnostic = typeof onDiagnostic === 'function' ? onDiagnostic : () => {};
  const hasIndex = Boolean(repo?.supportsIndex);
  const indexedVaults = new Set();
  const resolvedUploadTempDir = uploadTempDir || (thumbCacheDir ? path.join(path.dirname(thumbCacheDir), 'uploads') : '');
  const contentBlobId = (hashHex) => `sha256-${hashHex}`;

  function publishChange(userId, event) {
    if (!eventBus || !userId) return;
    try {
      eventBus.publish(userId, { type: 'vault_changed', ...event });
    } catch {
      // event fan-out must never break vault mutations
    }
  }

  function syncNoteIndex(vaultId, record, rawContent) {
    if (!hasIndex || !record) return;
    try {
      repo.upsertNoteIndex({ vaultId, entry: extractNoteIndexEntry(record, rawContent) });
    } catch {
      diagnostic('note_index_update_failed');
    }
  }

  async function ensureVaultIndexed(vaultId) {
    if (!hasIndex) return;
    if (indexedVaults.has(vaultId)) {
      const stale = repo.listStaleNotes({ vaultId });
      if (stale.length === 0) return;
      for (const rec of stale) {
        try {
          const obj = await objects.getVersion({ vaultId, noteId: rec.id, version: rec.currentVersion });
          if (obj && typeof obj.content === 'string') syncNoteIndex(vaultId, rec, obj.content);
        } catch {
          diagnostic('note_index_hydrate_failed');
        }
      }
      return;
    }
    repo.pruneOrphanIndexEntries?.({ vaultId });
    const stale = repo.listStaleNotes({ vaultId });
    for (const rec of stale) {
      try {
        const obj = await objects.getVersion({ vaultId, noteId: rec.id, version: rec.currentVersion });
        if (obj && typeof obj.content === 'string') syncNoteIndex(vaultId, rec, obj.content);
      } catch {
        diagnostic('note_index_hydrate_failed');
      }
    }
    indexedVaults.add(vaultId);
  }

  async function loadIndexedNotesForSession(vaultId, sessionKey = '') {
    await ensureVaultIndexed(vaultId);
    const items = repo.listIndexedNotes({ vaultId });
    if (!sessionKey || typeof repo.listActiveLockSessionsForVault !== 'function') return items;
    const activeLocks = repo.listActiveLockSessionsForVault({ sessionKey, vaultId });
    if (!activeLocks || activeLocks.length === 0) return items;
    const lockByNote = new Map(activeLocks.map((entry) => [entry.noteId, entry.lockSession]));
    const out = [];
    for (const item of items) {
      const lockSession = item.locked ? lockByNote.get(item.id) : null;
      if (!lockSession) {
        out.push(item);
        continue;
      }
      try {
        const raw = await readRawContent(vaultId, item);
        const plain = readWithSession(raw, lockSession);
        const entry = extractNoteIndexEntry(item, plain);
        out.push({
          ...item,
          ...entry,
          locked: true,
          unlocked: true,
          indexed: true,
          content: plain,
        });
      } catch {
        out.push(item);
      }
    }
    return out;
  }

  async function ensureVaultId(userId) {
    const vault = await repo.ensureVault({ userId, vaultId: generateId() });
    return vault.id;
  }

  function readNow() {
    return readValidClock(clock, 'invalid_epoch', 'now must be a nonnegative safe-integer epoch milliseconds');
  }

  async function readRawContent(vaultId, record) {
    const object = await objects.getVersion({ vaultId, noteId: record.id, version: record.currentVersion });
    if (!object || typeof object.content !== 'string') throw noteObjectMissing();
    return object.content;
  }

  async function readReadableContent(vaultId, record, sessionKey = '') {
    const raw = await readRawContent(vaultId, record);
    if (!isLockedNote(raw)) return { raw, content: raw, locked: false, unlocked: false, lockSession: null };
    const lockSession = sessionKey ? await repo.getLockSession?.({ sessionKey, vaultId, noteId: record.id }) : null;
    if (!lockSession) return { raw, content: '', locked: true, unlocked: false, lockSession: null };
    try {
      const plaintext = readWithSession(raw, lockSession);
      return { raw, content: plaintext, locked: true, unlocked: true, lockSession };
    } catch {
      return { raw, content: '', locked: true, unlocked: false, lockSession: null };
    }
  }

  async function cleanupNewObject({ vaultId, noteId, version }) {
    try {
      await objects.deleteVersion({ vaultId, noteId, version });
    } catch {
      diagnostic('note_orphan_cleanup_failed');
    }
  }

  async function writeVersionedNote({ vaultId, noteId, baseVersion, storedContent, now, summary = 'edited' }) {
    const nextVersion = generateId();
    await objects.putVersion({ vaultId, noteId, version: nextVersion, content: storedContent });
    let result;
    try {
      result = await repo.compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now, summary });
    } catch (err) {
      await cleanupNewObject({ vaultId, noteId, version: nextVersion });
      throw err;
    }
    if (result.status === 'missing') {
      await cleanupNewObject({ vaultId, noteId, version: nextVersion });
      throw noteNotFound();
    }
    if (result.status === 'conflict') {
      await cleanupNewObject({ vaultId, noteId, version: nextVersion });
      throw new NoteChangedError(result.note.currentVersion);
    }
    if (Array.isArray(result.prunedVersions) && result.prunedVersions.length > 0) {
      for (const oldVer of result.prunedVersions) {
        await cleanupNewObject({ vaultId, noteId, version: oldVer });
      }
    }
    syncNoteIndex(vaultId, result.note, storedContent);
    return result.note;
  }

  async function loadAllReadableNotes(vaultId, sessionKey = '') {
    const records = await repo.listAllNotes({ vaultId });
    return Promise.all(records.map(async (record) => {
      const r = await readReadableContent(vaultId, record, sessionKey);
      return {
        ...record,
        raw: r.raw,
        content: r.content,
        locked: r.locked,
        unlocked: r.unlocked,
        lockSession: r.lockSession,
      };
    }));
  }

  async function relinkVault(vaultId, renames, now, sessionKey = '') {
    if (!renames.length) return { updatedLinks: 0, failedPaths: [] };
    const all = await loadAllReadableNotes(vaultId, sessionKey);
    let updatedLinks = 0;
    const failedPaths = [];
    for (const note of all) {
      if (note.locked && !note.unlocked) continue;
      const nextPlain = relinkContentForRenames(note.content, renames);
      if (nextPlain === null) continue;
      const stored = note.locked ? sealWithSession(nextPlain, note.lockSession) : nextPlain;
      try {
        await writeVersionedNote({ vaultId, noteId: note.id, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'relinked' });
        updatedLinks += 1;
      } catch {
        failedPaths.push(displayPathOf(note.path));
      }
    }
    return { updatedLinks, failedPaths };
  }

  return {
    uploadTempDir: resolvedUploadTempDir,

    async getVault({ userId }) {
      const vaultId = await ensureVaultId(userId);
      return { id: vaultId };
    },

    async listNotes({ userId, limit, offset, sort = 'recent', tag = '', favorite = false, sessionKey = '' }) {
      assertPagination(limit, offset);
      const vaultId = await ensureVaultId(userId);
      if (hasIndex) {
        const all = await loadIndexedNotesForSession(vaultId, sessionKey);
        let items = all.map(presentNoteSummaryFromIndex);
        if (tag) {
          const needle = String(tag).toLowerCase();
          items = items.filter((item) => item.tags.some((t) => t.toLowerCase() === needle));
        }
        if (favorite) items = items.filter((item) => item.favorite);
        if (sort === 'title' || sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
        else if (sort === 'opened') items.sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0) || b.updatedAt - a.updatedAt);
        else if (sort === 'created') items.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
        else items.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
        const total = items.length;
        return { notes: items.slice(offset, offset + limit), total };
      }
      if (!tag && !favorite && sort === 'recent') {
        const page = await repo.listNotes({ vaultId, limit, offset });
        const notes = await Promise.all(
          page.notes.map(async (record) => {
            const r = await readReadableContent(vaultId, record, sessionKey);
            const meta = await repo.getNoteExtras?.({ vaultId, noteId: record.id });
            return presentNoteSummary({ ...record, ...(meta || {}) }, r.content, { locked: r.locked, unlocked: r.unlocked });
          }),
        );
        return { notes, total: page.total };
      }

      const all = await loadAllReadableNotes(vaultId, sessionKey);
      let items = await Promise.all(all.map(async (n) => {
        const meta = await repo.getNoteExtras?.({ vaultId, noteId: n.id });
        return presentNoteSummary({ ...n, ...(meta || {}) }, n.content, { locked: n.locked, unlocked: n.unlocked });
      }));
      if (tag) {
        const needle = String(tag).toLowerCase();
        items = items.filter((item) => item.tags.some((t) => t.toLowerCase() === needle));
      }
      if (favorite) items = items.filter((item) => item.favorite);
      if (sort === 'title' || sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
      else if (sort === 'opened') items.sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0) || b.updatedAt - a.updatedAt);
      else if (sort === 'created') items.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
      else items.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      const total = items.length;
      return { notes: items.slice(offset, offset + limit), total };
    },

    async countNotes({ userId, tag = '', favorite = false, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      if (!tag && !favorite) {
        const all = await repo.listAllNotes({ vaultId });
        return all.length;
      }
      if (hasIndex) {
        const all = await loadIndexedNotesForSession(vaultId, sessionKey);
        let items = all.map(presentNoteSummaryFromIndex);
        if (tag) {
          const needle = String(tag).toLowerCase();
          items = items.filter((item) => item.tags.some((t) => t.toLowerCase() === needle));
        }
        if (favorite) items = items.filter((item) => item.favorite);
        return items.length;
      }
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      let items = all.map((n) => presentNoteSummary(n, n.content, { locked: n.locked, unlocked: n.unlocked }));
      if (tag) {
        const needle = String(tag).toLowerCase();
        items = items.filter((item) => item.tags.some((t) => t.toLowerCase() === needle));
      }
      if (favorite) items = items.filter((item) => item.favorite);
      return items.length;
    },

    async readNote({ userId, noteId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) {
        const trashed = await repo.findTrashedNote?.({ vaultId, noteId });
        if (trashed) throw new CloudError(410, 'trashed', 'Note is in trash');
        throw noteNotFound();
      }
      const r = await readReadableContent(vaultId, record, sessionKey);
      const meta = await repo.getNoteExtras?.({ vaultId, noteId: record.id });
      return presentNoteDetail({ ...record, ...(meta || {}) }, r.content, { locked: r.locked, unlocked: r.unlocked });
    },

    async resolveNoteId({ userId, target }) {
      const vaultId = await ensureVaultId(userId);
      const raw = String(target ?? '').trim();
      if (!raw) throw noteNotFound();
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
        const record = await repo.findNote({ vaultId, noteId: raw });
        if (!record) {
          const trashed = await repo.findTrashedNote?.({ vaultId, noteId: raw });
          if (trashed) throw new CloudError(410, 'trashed', 'Note is in trash');
          throw noteNotFound();
        }
        return {
          id: record.id,
          path: displayPathOf(record.path),
          portablePath: record.path,
          currentVersion: record.currentVersion,
        };
      }
      let clean = stripNotesPrefix(raw);
      if (!clean.toLowerCase().endsWith('.md')) clean = `${clean}.md`;
      const validPath = validatePortableNotePath(clean);
      const record = await repo.findNoteByPath({ vaultId, path: validPath });
      if (!record) throw noteNotFound();
      return {
        id: record.id,
        path: displayPathOf(record.path),
        portablePath: record.path,
        currentVersion: record.currentVersion,
      };
    },

    async resolveTrashedNoteId({ userId, target }) {
      const vaultId = await ensureVaultId(userId);
      const raw = String(target ?? '').trim();
      if (!raw) throw noteNotFound();
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
        const trashed = await repo.findTrashedNote?.({ vaultId, noteId: raw });
        if (!trashed) throw noteNotFound();
        return trashed.id;
      }
      let clean = stripNotesPrefix(raw);
      if (!clean.toLowerCase().endsWith('.md')) clean = `${clean}.md`;
      const items = await repo.listTrashedNotes({ vaultId, limit: 1000 });
      const exact = items.find((item) => item.originalPath === clean);
      if (exact) return exact.id;
      const lower = clean.toLowerCase();
      const ci = items.find((item) => item.originalPath.toLowerCase() === lower);
      if (ci) return ci.id;
      throw noteNotFound();
    },

    async createNote(args) {
      const { note } = await this.createNoteWithStatus(args);
      return note;
    },

    async createNoteWithStatus({ userId, path: notePath, content, title, category = '', tags = [], openIfExists = false }) {
      let validPath;
      let storedContent;
      if (notePath !== undefined) {
        validPath = validatePortableNotePath(notePath);
        storedContent = typeof content === 'string' ? content : '';
      } else {
        const cleanTitle = sanitizeSegment(title);
        if (!cleanTitle) throw new CloudError(400, 'invalid_path', 'Invalid note title');
        const cleanCategory = stripNotesPrefix(category);
        if (cleanCategory) validatePortableFolderPath(cleanCategory);
        validPath = validatePortableNotePath(cleanCategory ? `${cleanCategory}/${cleanTitle}.md` : `${cleanTitle}.md`);
        storedContent = upsertFrontmatter(typeof content === 'string' ? content : '', {
          title: cleanTitle,
          category: cleanCategory,
          tags: Array.isArray(tags) ? tags : [],
          pinned: false,
        });
      }

      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      if (openIfExists) {
        const existing = await repo.findNoteByPath({ vaultId, path: validPath });
        if (existing) {
          const raw = await readRawContent(vaultId, existing);
          return { note: presentNoteDetail(existing, raw), existed: true };
        }
      }

      const noteId = generateId();
      const version = generateId();
      await objects.putVersion({ vaultId, noteId, version, content: storedContent });
      let result;
      try {
        result = await repo.insertNote({ vaultId, noteId, path: validPath, currentVersion: version, now, summary: 'created' });
      } catch (err) {
        await cleanupNewObject({ vaultId, noteId, version });
        throw err;
      }
      if (result.status === 'exists') {
        await cleanupNewObject({ vaultId, noteId, version });
        if (openIfExists) {
          const raw = await readRawContent(vaultId, result.note);
          return { note: presentNoteDetail(result.note, raw), existed: true };
        }
        throw noteExists();
      }
      syncNoteIndex(vaultId, result.note, storedContent);
      publishChange(userId, { kind: 'note_created', noteId: result.note.id, path: displayPathOf(result.note.path), version: result.note.currentVersion });
      return { note: presentNoteDetail(result.note, await readRawContent(vaultId, result.note)), existed: false };
    },

    async updateNote({ userId, noteId, content, baseVersion, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const r = await readReadableContent(vaultId, existing, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const storedContent = r.locked ? sealWithSession(content, r.lockSession) : content;
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent, now, summary: 'edited' });
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, content, { locked: r.locked, unlocked: r.unlocked });
    },

    async updateMetadata({ userId, noteId, patch, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const r = await readReadableContent(vaultId, existing, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const nextPlain = patch.content !== undefined
        ? updateMetadataInContent(patch.content, patch)
        : updateMetadataInContent(r.content, patch);
      const baseVersion = patch.baseVersion || existing.currentVersion;
      const storedContent = r.locked ? sealWithSession(nextPlain, r.lockSession) : nextPlain;
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent, now, summary: 'metadata' });
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, nextPlain, { locked: r.locked, unlocked: r.unlocked });
    },

    async setProperty({ userId, noteId, key, value, remove = false, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const r = await readReadableContent(vaultId, existing, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const nextPlain = setFrontmatterKey(r.content, key, value, { remove });
      const storedContent = r.locked ? sealWithSession(nextPlain, r.lockSession) : nextPlain;
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: existing.currentVersion, storedContent, now, summary: 'property' });
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, nextPlain, { locked: r.locked, unlocked: r.unlocked });
    },

    async setNoteColor({ userId, noteId, color }) {
      const vaultId = await ensureVaultId(userId);
      const updated = await repo.setNoteColor({ vaultId, noteId, color });
      if (!updated) throw noteNotFound();
      publishChange(userId, { kind: 'note_color', noteId: updated.id, path: displayPathOf(updated.path) });
      return { id: updated.id, path: displayPathOf(updated.path), color: updated.color };
    },

    async touchNote({ userId, noteId }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const updated = await repo.touchNote({ vaultId, noteId, now });
      if (!updated) throw noteNotFound();
      return { id: updated.id, path: displayPathOf(updated.path), lastOpened: updated.lastOpened };
    },

    async renameNote({ userId, noteId, newName, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const cleanName = sanitizeSegment(newName).replace(/\.md$/i, '');
      if (!cleanName) throw new CloudError(400, 'invalid_path', 'Invalid note name');
      const dir = noteFolderOf(existing.path);
      const newPath = validatePortableNotePath(dir ? `${dir}/${cleanName}.md` : `${cleanName}.md`);
      if (newPath === existing.path) {
        const r = await readReadableContent(vaultId, existing, sessionKey);
        return { note: presentNoteDetail(existing, r.content, { locked: r.locked, unlocked: r.unlocked }), updatedLinks: 0, failedPaths: [] };
      }
      const moved = await repo.updateNotePath({ vaultId, noteId, newPath, now });
      if (moved.status === 'exists') throw noteExists();
      if (moved.status === 'missing') throw noteNotFound();
      const r = await readReadableContent(vaultId, moved.note, sessionKey);
      let note = moved.note;
      let plain = r.content;
      if (!r.locked || r.unlocked) {
        const fm = parseFrontmatter(r.content);
        if (fm.title) {
          plain = upsertFrontmatter(r.content, { ...fm, title: cleanName });
          const stored = r.locked ? sealWithSession(plain, r.lockSession) : plain;
          note = await writeVersionedNote({ vaultId, noteId, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'renamed' });
        }
      }
      const linkInfo = await relinkVault(vaultId, [{ oldPath: moved.oldPath, newPath }], now, sessionKey);
      publishChange(userId, { kind: 'note_renamed', noteId: note.id, path: displayPathOf(note.path), version: note.currentVersion });
      return { note: presentNoteDetail(note, plain, { locked: r.locked, unlocked: r.unlocked }), ...linkInfo };
    },

    async moveNote({ userId, noteId, targetFolder, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const cleanFolder = stripNotesPrefix(targetFolder);
      if (cleanFolder) validatePortableFolderPath(cleanFolder);
      const fileName = existing.path.split('/').pop();
      const newPath = validatePortableNotePath(cleanFolder ? `${cleanFolder}/${fileName}` : fileName);
      if (newPath === existing.path) {
        const r = await readReadableContent(vaultId, existing, sessionKey);
        return { note: presentNoteDetail(existing, r.content, { locked: r.locked, unlocked: r.unlocked }), updatedLinks: 0, failedPaths: [] };
      }
      const moved = await repo.updateNotePath({ vaultId, noteId, newPath, now });
      if (moved.status === 'exists') throw noteExists();
      const r = await readReadableContent(vaultId, moved.note, sessionKey);
      let note = moved.note;
      let plain = r.content;
      if (!r.locked || r.unlocked) {
        const fm = parseFrontmatter(r.content);
        plain = upsertFrontmatter(r.content, { ...fm, category: cleanFolder });
        const stored = r.locked ? sealWithSession(plain, r.lockSession) : plain;
        note = await writeVersionedNote({ vaultId, noteId, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'moved' });
      }
      const linkInfo = await relinkVault(vaultId, [{ oldPath: moved.oldPath, newPath }], now, sessionKey);
      publishChange(userId, { kind: 'note_moved', noteId: note.id, path: displayPathOf(note.path), version: note.currentVersion });
      return { note: presentNoteDetail(note, plain, { locked: r.locked, unlocked: r.unlocked }), ...linkInfo };
    },

    async duplicateNote({ userId, noteId, suffix = 'copy', sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const r = await readReadableContent(vaultId, existing, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const dir = noteFolderOf(existing.path);
      const stem = existing.path.split('/').pop().replace(/\.md$/i, '');
      const cleanSuffix = sanitizeSegment(suffix) || 'copy';
      const targetPath = uniquePortablePath(repo, vaultId, `${dir ? `${dir}/` : ''}${stem} (${cleanSuffix}).md`);
      const nextStem = targetPath.split('/').pop().replace(/\.md$/i, '');
      const fm = parseFrontmatter(r.content);
      const nextPlain = fm.title ? upsertFrontmatter(r.content, { ...fm, title: nextStem }) : r.content;
      const newId = generateId();
      const version = generateId();
      await objects.putVersion({ vaultId, noteId: newId, version, content: nextPlain });
      const created = await repo.insertNote({ vaultId, noteId: newId, path: targetPath, currentVersion: version, now, summary: 'duplicated' });
      syncNoteIndex(vaultId, created.note, nextPlain);
      publishChange(userId, { kind: 'note_created', noteId: created.note.id, path: displayPathOf(created.note.path), version: created.note.currentVersion });
      return presentNoteDetail(created.note, nextPlain);
    },

    async deleteNote({ userId, noteId, permanent = false, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      if (permanent) {
        const removed = await repo.deleteNotePermanently({ vaultId, noteId })
          || await repo.deleteTrashedNotePermanently({ vaultId, noteId });
        if (!removed) throw noteNotFound();
        if (typeof objects.deleteAllNoteVersions === 'function') {
          try { await objects.deleteAllNoteVersions({ vaultId, noteId }); } catch { diagnostic('note_orphan_cleanup_failed'); }
        } else {
          for (const v of removed.versions) {
            await cleanupNewObject({ vaultId, noteId, version: v });
          }
        }
        if (sessionKey) await repo.deleteLockSession?.({ sessionKey, vaultId, noteId });
        publishChange(userId, { kind: 'note_deleted', noteId, permanent: true });
        return { deleted: true, permanent: true, id: noteId };
      }
      const trashed = await repo.trashNote({ vaultId, noteId, now });
      if (!trashed) throw noteNotFound();
      publishChange(userId, { kind: 'note_trashed', noteId: trashed.id, path: displayPathOf(trashed.originalPath) });
      return { deleted: true, permanent: false, id: trashed.id, path: displayPathOf(trashed.originalPath) };
    },

    async listTrash({ userId, limit = 200 }) {
      const vaultId = await ensureVaultId(userId);
      const trashed = await repo.listTrashedNotes({ vaultId, limit });
      return Promise.all(trashed.map(async (record) => {
        const raw = await objects.getVersion({ vaultId, noteId: record.id, version: record.currentVersion });
        const content = raw?.content ?? '';
        const locked = isLockedNote(content);
        const fm = locked ? { title: '' } : parseFrontmatter(content);
        const stem = record.originalPath.split('/').pop().replace(/\.md$/i, '');
        return {
          id: record.id,
          path: displayPathOf(record.originalPath),
          originalPath: displayPathOf(record.originalPath),
          name: fm.title || stem,
          excerpt: locked ? '' : cardExcerpt(content, 240, fm.title || stem),
          deletedAt: new Date(record.deletedAt).toISOString(),
          trashedAt: new Date(record.deletedAt).toISOString(),
          locked,
        };
      }));
    },

    async restoreTrash({ userId, noteId }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const trashed = await repo.findTrashedNote({ vaultId, noteId });
      if (!trashed) throw noteNotFound();
      let targetPath = trashed.originalPath;
      if (await repo.findNoteByPath({ vaultId, path: targetPath })) {
        const dir = noteFolderOf(targetPath);
        const stem = targetPath.split('/').pop().replace(/\.md$/i, '');
        targetPath = uniquePortablePath(repo, vaultId, `${dir ? `${dir}/` : ''}${stem} (restored).md`);
      }
      const res = await repo.restoreTrashedNote({ vaultId, noteId, targetPath, now });
      if (res.status === 'missing') throw noteNotFound();
      if (res.status === 'exists') throw noteExists();
      if (hasIndex) {
        try {
          const obj = await objects.getVersion({ vaultId, noteId: res.note.id, version: res.note.currentVersion });
          if (obj?.content !== undefined) syncNoteIndex(vaultId, res.note, obj.content);
        } catch { diagnostic('note_index_update_failed'); }
      }
      publishChange(userId, { kind: 'note_restored', noteId: res.note.id, path: displayPathOf(res.note.path) });
      return { id: res.note.id, path: displayPathOf(res.note.path), name: res.note.path.split('/').pop().replace(/\.md$/i, '') };
    },

    async getTree({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      const folders = await repo.listFolders({ vaultId });
      const configs = await repo.getFolderConfigs({ vaultId });

      const root = { path: 'notes', name: 'notes', is_dir: true, children: [], total_notes: all.length };
      const folderNodes = new Map([['notes', root]]);

      const ensureFolderNode = (portableFolder) => {
        const full = displayPathOf(portableFolder);
        if (folderNodes.has(full)) return folderNodes.get(full);
        const parentPortable = noteFolderOf(portableFolder);
        const parentNode = parentPortable ? ensureFolderNode(parentPortable) : root;
        const cfg = configs.get(portableFolder) || {};
        const node = {
          path: full,
          name: portableFolder.split('/').pop(),
          is_dir: true,
          children: [],
          icon: cfg.icon || null,
          color: cfg.color || null,
          children_loaded: true,
        };
        parentNode.children.push(node);
        folderNodes.set(full, node);
        return node;
      };

      for (const f of folders) ensureFolderNode(f);
      for (const note of all) {
        const parentPortable = noteFolderOf(note.path);
        const parentNode = parentPortable ? ensureFolderNode(parentPortable) : root;
        const summary = note.indexed
          ? presentNoteSummaryFromIndex(note)
          : presentNoteSummary(note, note.content, { locked: note.locked, unlocked: note.unlocked });
        parentNode.children.push({
          id: summary.id,
          path: displayPathOf(note.path),
          name: note.path.split('/').pop(),
          is_dir: false,
          color: summary.color,
          metadata: {
            title: summary.name,
            tags: summary.tags,
            category: summary.category,
            pinned: summary.pinned,
            favorite: summary.favorite,
            locked: summary.locked,
          },
        });
      }

      const sortTree = (node) => {
        node.children.sort((a, b) => {
          if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
          return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.path.localeCompare(b.path);
        });
        for (const child of node.children) {
          if (child.is_dir) sortTree(child);
        }
      };
      sortTree(root);
      return root;
    },

    async getTreeChildren({ userId, requestPath = 'notes', limit = 200, offset = 0, cursor, sessionKey = '' }) {
      const cleanParent = stripNotesPrefix(requestPath);
      const parentPath = cleanParent ? `notes/${cleanParent}` : 'notes';
      if (cleanParent) validatePortableFolderPath(cleanParent);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw invalidPagination();
      if (!Number.isInteger(offset) || offset < 0) throw invalidPagination();
      const hasCursor = cursor !== undefined && cursor !== null;
      if (hasCursor && offset !== 0) throw invalidTreeCursor();
      const cursorPos = hasCursor ? decodeTreeCursor(cursor, parentPath) : null;

      const vaultId = await ensureVaultId(userId);
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      const folders = await repo.listFolders({ vaultId });
      const configs = await repo.getFolderConfigs({ vaultId });

      if (cleanParent && !folders.includes(cleanParent)) {
        throw new CloudError(404, 'folder_not_found', 'Folder not found');
      }

      const directFolders = folders
        .filter((f) => noteFolderOf(f) === cleanParent)
        .map((f) => {
          const name = f.split('/').pop();
          const cfg = configs.get(f) || {};
          return {
            path: displayPathOf(f),
            name,
            is_dir: 1,
            icon: cfg.icon || null,
            color: cfg.color || null,
            children: [],
            children_loaded: false,
            children_loading: false,
            children_has_more: false,
            children_total: 0,
            metadata: null,
          };
        });

      const directNotes = all
        .filter((n) => noteFolderOf(n.path) === cleanParent)
        .map((n) => {
          const name = n.path.split('/').pop();
          const summary = n.indexed
            ? presentNoteSummaryFromIndex(n)
            : presentNoteSummary(n, n.content, { locked: n.locked, unlocked: n.unlocked });
          return {
            id: summary.id,
            path: displayPathOf(n.path),
            name,
            is_dir: 0,
            color: summary.color,
            children: [],
            metadata: {
              title: summary.name,
              tags: summary.tags,
              category: summary.category,
              pinned: summary.pinned,
              favorite: summary.favorite,
              locked: summary.locked,
            },
          };
        });

      const rows = [...directFolders, ...directNotes].sort((a, b) => {
        if (a.is_dir !== b.is_dir) return b.is_dir - a.is_dir;
        const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        return cmp !== 0 ? cmp : (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      });

      const total = rows.length;
      let startIdx = offset;
      if (cursorPos) {
        startIdx = rows.findIndex((r) => {
          if (r.is_dir < cursorPos.is_dir) return true;
          if (r.is_dir > cursorPos.is_dir) return false;
          const cmp = r.name.toLowerCase().localeCompare(cursorPos.name.toLowerCase());
          if (cmp > 0) return true;
          return cmp === 0 && r.path > cursorPos.path;
        });
        if (startIdx === -1) startIdx = rows.length;
      }

      const pageRows = rows.slice(startIdx, startIdx + limit);
      const hasMore = cursorPos ? (startIdx + pageRows.length < total) : (offset + pageRows.length < total);
      const nextCursor = hasMore && pageRows.length > 0 ? encodeTreeCursor(parentPath, pageRows.at(-1)) : null;

      const children = pageRows.map((row) => ({ ...row, is_dir: Boolean(row.is_dir) }));
      const rootExtras = cleanParent === ''
        ? {
            total_notes: all.length,
            pinned: all
              .filter((n) => !n.locked && (n.indexed ? n.pinned : parseFrontmatter(n.content).pinned))
              .map((n) => ({
                id: n.id,
                path: displayPathOf(n.path),
                name: (n.indexed ? n.title : parseFrontmatter(n.content).title) || n.path.split('/').pop().replace(/\.md$/i, ''),
              })),
          }
        : {};

      return {
        path: parentPath,
        name: parentPath.split('/').pop(),
        is_dir: true,
        children,
        children_loaded: true,
        children_loading: false,
        children_has_more: hasMore,
        children_total: total,
        limit,
        offset: startIdx,
        next_cursor: nextCursor,
        ...rootExtras,
      };
    },

    async listDirectories({ userId }) {
      const vaultId = await ensureVaultId(userId);
      const folders = await repo.listFolders({ vaultId });
      return ['notes', ...folders.map((f) => displayPathOf(f))];
    },

    async createFolder({ userId, folderPath }) {
      const clean = stripNotesPrefix(folderPath);
      const valid = validatePortableFolderPath(clean);
      const vaultId = await ensureVaultId(userId);
      await repo.createFolder({ vaultId, path: valid });
      publishChange(userId, { kind: 'folder_created', path: displayPathOf(valid) });
      return { path: displayPathOf(valid), name: valid.split('/').pop() };
    },

    async renameFolder({ userId, folderPath, newName, sessionKey = '' }) {
      const now = readNow();
      const oldClean = stripNotesPrefix(folderPath);
      validatePortableFolderPath(oldClean);
      const cleanName = sanitizeSegment(newName);
      if (!cleanName) throw new CloudError(400, 'invalid_path', 'Invalid folder name');
      const parent = noteFolderOf(oldClean);
      const newClean = validatePortableFolderPath(parent ? `${parent}/${cleanName}` : cleanName);
      const vaultId = await ensureVaultId(userId);
      const renames = await repo.renameFolder({ vaultId, oldPath: oldClean, newPath: newClean, now });
      const linkInfo = await relinkVault(vaultId, renames, now, sessionKey);
      publishChange(userId, { kind: 'folder_renamed', path: displayPathOf(newClean) });
      return { path: displayPathOf(newClean), ...linkInfo };
    },

    async moveFolder({ userId, sourcePath, targetPath, sessionKey = '' }) {
      const now = readNow();
      const srcClean = stripNotesPrefix(sourcePath);
      validatePortableFolderPath(srcClean);
      const dstClean = stripNotesPrefix(targetPath);
      if (dstClean) validatePortableFolderPath(dstClean);
      if (dstClean === srcClean || dstClean.startsWith(`${srcClean}/`)) {
        throw new CloudError(400, 'invalid_path', 'Cannot move a folder into itself');
      }
      const folderName = srcClean.split('/').pop();
      const newClean = validatePortableFolderPath(dstClean ? `${dstClean}/${folderName}` : folderName);
      const vaultId = await ensureVaultId(userId);
      const renames = await repo.renameFolder({ vaultId, oldPath: srcClean, newPath: newClean, now });
      const linkInfo = await relinkVault(vaultId, renames, now, sessionKey);
      publishChange(userId, { kind: 'folder_moved', path: displayPathOf(newClean) });
      return { path: displayPathOf(newClean), ...linkInfo };
    },

    async deleteFolder({ userId, folderPath }) {
      const now = readNow();
      const clean = stripNotesPrefix(folderPath);
      validatePortableFolderPath(clean);
      const vaultId = await ensureVaultId(userId);
      const trashed = await repo.deleteFolder({ vaultId, path: clean, now });
      publishChange(userId, { kind: 'folder_deleted', path: displayPathOf(clean) });
      return { deleted: true, trashedCount: trashed.length };
    },

    async setFolderIcon({ userId, itemPath, icon, color }) {
      const clean = stripNotesPrefix(itemPath);
      const vaultId = await ensureVaultId(userId);
      if (clean.endsWith('.md')) {
        const note = await repo.findNoteByPath({ vaultId, path: clean });
        if (!note) throw noteNotFound();
        if (color !== undefined) await repo.setNoteColor({ vaultId, noteId: note.id, color });
        publishChange(userId, { kind: 'note_color', noteId: note.id, path: displayPathOf(clean) });
        return { path: displayPathOf(clean), icon: icon || null, color: color || null };
      }
      if (clean) validatePortableFolderPath(clean);
      const cfg = await repo.setFolderConfig({ vaultId, path: clean, icon, color });
      publishChange(userId, { kind: 'folder_updated', path: displayPathOf(clean) });
      return { path: displayPathOf(clean), ...cfg };
    },

    async listTags({ userId, sessionKey = '' }) {
      const stats = await this.getTagStats({ userId, sessionKey });
      return stats.map((item) => item.tag);
    },

    async getTagStats({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = (hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey))
        .filter((n) => !n.locked || n.unlocked);
      return collectTags(all);
    },

    async renameTag({ userId, from, to, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const all = (await loadAllReadableNotes(vaultId, sessionKey)).filter((n) => !n.locked || n.unlocked);
      let updated = 0;
      for (const note of all) {
        const nextPlain = replaceTagInContent(note.content, from, to);
        if (nextPlain === null) continue;
        const stored = note.locked ? sealWithSession(nextPlain, note.lockSession) : nextPlain;
        await writeVersionedNote({ vaultId, noteId: note.id, baseVersion: note.currentVersion, storedContent: stored, now, summary: 'tag_rename' });
        updated += 1;
      }
      if (updated > 0) publishChange(userId, { kind: 'tags_changed' });
      return { updated };
    },

    async deleteTag({ userId, tag, sessionKey = '' }) {
      return this.renameTag({ userId, from: tag, to: null, sessionKey });
    },

    async bulkTag({ userId, ids = [], paths = [], tag, remove = false, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const targets = new Map();
      for (const id of ids) {
        const rec = await repo.findNote({ vaultId, noteId: id });
        if (rec) targets.set(rec.id, rec);
      }
      for (const p of paths) {
        const clean = stripNotesPrefix(p);
        const rec = await repo.findNoteByPath({ vaultId, path: clean });
        if (rec) targets.set(rec.id, rec);
      }
      let updated = 0;
      for (const rec of targets.values()) {
        const r = await readReadableContent(vaultId, rec, sessionKey);
        if (r.locked && !r.unlocked) continue;
        const nextPlain = applyBulkTagInContent(r.content, tag, remove);
        if (nextPlain === null) continue;
        const stored = r.locked ? sealWithSession(nextPlain, r.lockSession) : nextPlain;
        await writeVersionedNote({ vaultId, noteId: rec.id, baseVersion: rec.currentVersion, storedContent: stored, now, summary: 'bulk_tag' });
        updated += 1;
      }
      if (updated > 0) publishChange(userId, { kind: 'tags_changed' });
      return { updated };
    },

    async listCategories({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = (hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey))
        .filter((n) => !n.locked || n.unlocked);
      return collectCategories(all);
    },

    async getPropertyTable({ userId, query = '', sort = 'modified', dir = 'desc', limit = 500, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = (hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey))
        .filter((n) => !n.locked || n.unlocked);
      const table = buildPropertyTable(all, { query, sort, dir, displayPathOf });
      return { ...table, rows: table.rows.slice(0, Math.max(1, Math.min(2000, Number(limit) || 500))) };
    },

    async search({ userId, query = '', limit = 50, offset = 0, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      if (hasIndex) {
        const all = await loadIndexedNotesForSession(vaultId, sessionKey);
        const tokens = tokenizeQuery(query);
        const positiveTerms = tokens.filter((t) => t.kind === 'term' && !t.negated).map((t) => t.value);
        const ftsHitIds = positiveTerms.length > 0 ? repo.searchFtsNoteIds({ vaultId, terms: positiveTerms }) : null;
        return searchIndexedVaultNotes(all, { query, ftsHitIds, limit, offset });
      }
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      return searchVaultNotes(all, { query, limit, offset });
    },

    async suggest({ userId, query = '', limit = 15, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      return suggestNotes(all, query, limit);
    },

    async resolveLink({ userId, name, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      return resolveWikiLink(all, name);
    },

    async getBacklinks({ userId, noteId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const target = await repo.findNote({ vaultId, noteId });
      if (!target) throw noteNotFound();
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      return findBacklinks(all, noteId);
    },

    async getUnlinkedMentions({ userId, noteId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const target = await repo.findNote({ vaultId, noteId });
      if (!target) throw noteNotFound();
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      return findUnlinkedMentions(all, noteId);
    },

    async linkMention({ userId, sourceId, targetId, targetName, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const source = await repo.findNote({ vaultId, noteId: sourceId });
      if (!source) throw noteNotFound();
      const r = await readReadableContent(vaultId, source, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      let name = targetName;
      if (!name && targetId) {
        const target = await repo.findNote({ vaultId, noteId: targetId });
        if (target) {
          const tr = await readReadableContent(vaultId, target, sessionKey);
          name = (!tr.locked || tr.unlocked ? parseFrontmatter(tr.content).title : '') || target.path.split('/').pop().replace(/\.md$/i, '');
        }
      }
      const res = linkFirstMention(r.content, name);
      if (!res.linked) return { linked: false };
      const stored = r.locked ? sealWithSession(res.content, r.lockSession) : res.content;
      const updated = await writeVersionedNote({ vaultId, noteId: source.id, baseVersion: source.currentVersion, storedContent: stored, now, summary: 'linked' });
      publishChange(userId, { kind: 'note_updated', noteId: source.id, path: displayPathOf(source.path), version: updated.currentVersion });
      return { linked: true, version: updated.currentVersion };
    },

    async getNeighbors({ userId, noteId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const target = await repo.findNote({ vaultId, noteId });
      if (!target) throw noteNotFound();
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      return findNeighbors(all, noteId);
    },

    async getBrokenLinks({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      return findBrokenLinks(all);
    },

    async getGraph({ userId, includeOrphans = true, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      return buildGraph(all, { includeOrphans });
    },

    // --- Attachments ---
    async uploadAttachment({ userId, noteId, notePath, name, data, tempPath, size, sha256 }) {
      const hasTempFile = typeof tempPath === 'string' && tempPath.length > 0;
      const finalSize = hasTempFile ? Number(size ?? 0) : (Buffer.isBuffer(data) ? data.length : 0);
      if ((!hasTempFile && !Buffer.isBuffer(data)) || finalSize <= 0) {
        throw new CloudError(400, 'invalid_request', 'Attachment file is required');
      }
      if (finalSize > MAX_ATTACHMENT_BYTES) {
        throw new CloudError(413, 'payload_too_large', 'Attachment exceeds maximum allowed size');
      }
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const note = noteId
        ? await repo.findNote({ vaultId, noteId })
        : await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(notePath) });
      if (!note) throw noteNotFound();
      const dir = noteFolderOf(note.path);
      const { path: portablePath, name: finalName } = uniqueAttachmentPath(repo, vaultId, dir, name);
      const attachmentId = generateId();
      let blobId;
      if (hasTempFile) {
        const digest = sha256 || createHash('sha256').update(fs.readFileSync(tempPath)).digest('hex');
        blobId = contentBlobId(digest);
        if (typeof objects.putBlobFromFile === 'function') {
          await objects.putBlobFromFile({ vaultId, blobId, tempPath });
        } else {
          await objects.putBlob({ vaultId, blobId, data: fs.readFileSync(tempPath) });
        }
      } else {
        blobId = contentBlobId(createHash('sha256').update(data).digest('hex'));
        await objects.putBlob({ vaultId, blobId, data });
      }
      const attachment = {
        id: attachmentId,
        vaultId,
        blobId,
        path: portablePath,
        name: finalName,
        size: finalSize,
        mime: attachmentMimeForPath(finalName),
        created: now,
        modified: now,
      };
      await repo.insertAttachment({ vaultId, attachment });
      publishChange(userId, { kind: 'attachments_changed' });
      return {
        id: attachment.id,
        path: displayPathOf(attachment.path),
        relativePath: `_attachments/${finalName}`,
        name: finalName,
        size: attachment.size,
        mime: attachment.mime,
        url: `/api/cloud/attachments/raw?path=${encodeURIComponent(displayPathOf(attachment.path))}`,
      };
    },

    async getAttachmentBlob({ userId, attachmentPath }) {
      const clean = stripNotesPrefix(attachmentPath);
      validateAttachmentPath(clean);
      const vaultId = await ensureVaultId(userId);
      const item = await repo.findAttachmentByPath({ vaultId, path: clean });
      if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
      const data = await objects.getBlob({ vaultId, blobId: item.blobId });
      if (!data) throw new CloudError(404, 'not_found', 'Attachment data not found');
      return { item, data };
    },

    async getAttachmentStreamInfo({ userId, attachmentPath }) {
      const clean = stripNotesPrefix(attachmentPath);
      validateAttachmentPath(clean);
      const vaultId = await ensureVaultId(userId);
      const item = await repo.findAttachmentByPath({ vaultId, path: clean });
      if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
      const meta = typeof objects.getBlobMeta === 'function'
        ? await objects.getBlobMeta({ vaultId, blobId: item.blobId })
        : null;
      if (typeof objects.getBlobMeta === 'function' && !meta) {
        throw new CloudError(404, 'not_found', 'Attachment data not found');
      }
      return {
        item,
        vaultId,
        size: meta ? meta.size : Number(item.size ?? 0),
        mtimeMs: meta?.mtimeMs ?? Number(item.modified ?? 0),
        blobPath: meta?.path ?? null,
        createStream: (range) => (typeof objects.createBlobStream === 'function'
          ? objects.createBlobStream({ vaultId, blobId: item.blobId, ...(range || {}) })
          : null),
        readBuffer: () => objects.getBlob({ vaultId, blobId: item.blobId }),
      };
    },

    async getAttachmentThumb({ userId, attachmentPath, width }) {
      const info = await this.getAttachmentStreamInfo({ userId, attachmentPath });
      const thumb = await getAttachmentThumbnail({
        blobPath: info.blobPath,
        readBuffer: info.readBuffer,
        name: info.item.name,
        width,
        cacheDir: thumbCacheDir,
        cacheKey: `${info.vaultId}-${info.item.blobId}-${info.item.modified || 0}`,
      });
      return { ...info, thumb };
    },

    async listAttachments({ userId, orphansOnly = false, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const items = await repo.listAttachments({ vaultId });
      const allNotes = hasIndex ? await loadIndexedNotesForSession(vaultId, sessionKey) : await loadAllReadableNotes(vaultId, sessionKey);
      const lockedNotes = allNotes.filter((n) => n.locked && !n.unlocked).length;
      const refsByFileName = new Map();
      for (const note of allNotes) {
        if (note.locked && !note.unlocked) continue;
        const title = note.indexed
          ? (note.title || note.path.split('/').pop().replace(/\.md$/i, ''))
          : (parseFrontmatter(note.content).title || note.path.split('/').pop().replace(/\.md$/i, ''));
        const refs = note.indexed ? (note.attachmentRefs || []) : extractAttachmentRefs(note.content);
        for (const ref of refs) {
          let list = refsByFileName.get(ref);
          if (!list) { list = []; refsByFileName.set(ref, list); }
          list.push({ id: note.id, path: displayPathOf(note.path), name: title });
        }
      }
      const mapped = items.map((item) => {
        const usedBy = refsByFileName.get(item.name) || [];
        const displayPath = displayPathOf(item.path);
        return {
          id: item.id,
          path: displayPath,
          name: item.name,
          kind: attachmentKind(item.name),
          folder: attachmentFolderOf(displayPath),
          size: item.size,
          mime: item.mime,
          modified: new Date(item.modified).toISOString(),
          usedBy,
        };
      }).sort((a, b) => b.modified.localeCompare(a.modified));
      if (orphansOnly) return { items: mapped.filter((i) => i.usedBy.length === 0), lockedNotes };
      return { items: mapped, lockedNotes };
    },

    async renameAttachment({ userId, attachmentPath, newName }) {
      const now = readNow();
      const cleanOld = stripNotesPrefix(attachmentPath);
      validateAttachmentPath(cleanOld);
      const validName = validateAttachmentName(newName);
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findAttachmentByPath({ vaultId, path: cleanOld });
      if (!existing) throw new CloudError(404, 'not_found', 'Attachment not found');
      const dir = cleanOld.slice(0, cleanOld.lastIndexOf('/') + 1);
      const newPath = `${dir}${validName}`;
      const res = await repo.updateAttachmentPath({ vaultId, attachmentId: existing.id, newPath, newName: validName, now });
      if (res.status === 'exists') throw new CloudError(409, 'attachment_exists', 'An attachment with that name already exists');
      publishChange(userId, { kind: 'attachments_changed' });
      return {
        path: displayPathOf(newPath),
        oldPath: displayPathOf(cleanOld),
        relativePath: `_attachments/${validName}`,
        name: validName,
      };
    },

    async deleteAttachments({ userId, paths = [] }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const cleanPaths = paths.map((p) => validateAttachmentPath(stripNotesPrefix(p)));
      const batchId = generateId();
      const moved = await repo.trashAttachments({ vaultId, paths: cleanPaths, batchId, now });
      if (moved.length > 0) publishChange(userId, { kind: 'attachments_changed' });
      return { batchId, deleted: moved.length };
    },

    async listAttachmentTrash({ userId }) {
      const vaultId = await ensureVaultId(userId);
      const batches = await repo.listAttachmentTrash({ vaultId });
      return batches.map((b) => ({
        batchId: b.batchId,
        deletedAt: new Date(b.deletedAt).toISOString(),
        items: b.items.map((i) => ({ path: displayPathOf(i.path), name: i.name, size: i.size })),
      }));
    },

    async restoreAttachments({ userId, batchId, paths = null }) {
      const vaultId = await ensureVaultId(userId);
      const cleanPaths = Array.isArray(paths) ? paths.map((p) => stripNotesPrefix(p)) : null;
      const restored = await repo.restoreAttachmentBatch({ vaultId, batchId, paths: cleanPaths });
      if (restored.length > 0) publishChange(userId, { kind: 'attachments_changed' });
      return { restored: restored.length };
    },

    // --- Templates, Saved Searches, Preferences ---
    async getTemplates({ userId }) {
      const vaultId = await ensureVaultId(userId);
      return repo.getTemplates({ vaultId });
    },

    async setTemplates({ userId, data }) {
      const vaultId = await ensureVaultId(userId);
      const saved = await repo.setTemplates({ vaultId, data });
      publishChange(userId, { kind: 'templates_changed' });
      return saved;
    },

    async getSavedSearches({ userId }) {
      const vaultId = await ensureVaultId(userId);
      return repo.getSavedSearches({ vaultId });
    },

    async setSavedSearches({ userId, data }) {
      const vaultId = await ensureVaultId(userId);
      const saved = await repo.setSavedSearches({ vaultId, data });
      publishChange(userId, { kind: 'saved_searches_changed' });
      return saved;
    },

    async getPreferences({ userId }) {
      const vaultId = await ensureVaultId(userId);
      return repo.getPreferences({ vaultId });
    },

    async setPreferences({ userId, data }) {
      const vaultId = await ensureVaultId(userId);
      const saved = await repo.setPreferences({ vaultId, data });
      publishChange(userId, { kind: 'preferences_changed' });
      return saved;
    },

    // --- Locks ---
    async lockNote({ userId, noteId, passphrase, sessionKey }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (isLockedNote(raw)) return { locked: true, unlocked: false, version: existing.currentVersion };
      const { text: sealedText, session } = lockContent(raw, passphrase);
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: existing.currentVersion, storedContent: sealedText, now, summary: 'locked' });
      await repo.setLockSession({ userId, sessionKey, vaultId, noteId, lockSession: session });
      publishChange(userId, { kind: 'note_locked', noteId, path: displayPathOf(updated.path) });
      return { locked: true, unlocked: true, version: updated.currentVersion };
    },

    async unlockNote({ userId, noteId, passphrase, sessionKey }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (!isLockedNote(raw)) return { locked: false, unlocked: false, content: raw, version: existing.currentVersion };
      const { plaintext, session } = unlockContent(raw, passphrase);
      await repo.setLockSession({ userId, sessionKey, vaultId, noteId, lockSession: session });
      return { locked: true, unlocked: true, content: plaintext, version: existing.currentVersion };
    },

    async relockNote({ userId, noteId, sessionKey }) {
      const vaultId = await ensureVaultId(userId);
      await repo.deleteLockSession({ sessionKey, vaultId, noteId });
      return { locked: true, unlocked: false };
    },

    async unprotectNote({ userId, noteId, passphrase, sessionKey }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (!isLockedNote(raw)) return { locked: false, content: raw, version: existing.currentVersion };
      const { plaintext } = unlockContent(raw, passphrase);
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: existing.currentVersion, storedContent: plaintext, now, summary: 'unlocked' });
      await repo.deleteLockSession({ sessionKey, vaultId, noteId });
      publishChange(userId, { kind: 'note_unlocked', noteId, path: displayPathOf(updated.path) });
      return { locked: false, content: plaintext, version: updated.currentVersion };
    },

    // --- History ---
    async listHistory({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const versions = await repo.listNoteVersions({ vaultId, noteId });
      return {
        tracked: true,
        revisions: versions.map((v) => ({
          sha: v.version,
          version: v.version,
          date: new Date(v.createdAt).toISOString(),
          message: v.summary || 'edited',
          author: 'Cloud',
        })),
      };
    },

    async getHistoryRevision({ userId, noteId, version, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const versions = await repo.listNoteVersions({ vaultId, noteId });
      if (!versions.some((v) => v.version === version)) throw new CloudError(404, 'not_found', 'Revision not found');
      const obj = await objects.getVersion({ vaultId, noteId, version });
      if (!obj) throw new CloudError(404, 'not_found', 'Revision content not found');
      let content = obj.content;
      if (isLockedNote(content)) {
        const lockSession = sessionKey ? await repo.getLockSession?.({ sessionKey, vaultId, noteId }) : null;
        if (!lockSession) throw lockedError();
        content = readWithSession(content, lockSession);
      }
      return { version, content };
    },

    async restoreHistoryRevision({ userId, noteId, version, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const versions = await repo.listNoteVersions({ vaultId, noteId });
      if (!versions.some((v) => v.version === version)) throw new CloudError(404, 'not_found', 'Revision not found');
      const obj = await objects.getVersion({ vaultId, noteId, version });
      if (!obj) throw new CloudError(404, 'not_found', 'Revision content not found');
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: existing.currentVersion, storedContent: obj.content, now, summary: 'restored' });
      const r = await readReadableContent(vaultId, updated, sessionKey);
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, r.content, { locked: r.locked, unlocked: r.unlocked });
    },

    // --- Print ---
    async printNote({ userId, noteId, notePath, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const record = noteId
        ? await repo.findNote({ vaultId, noteId })
        : await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(notePath) });
      if (!record) throw noteNotFound();
      const r = await readReadableContent(vaultId, record, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      return renderPrintableNote({ path: record.path, content: r.content });
    },

    async printTree({ userId, folderPath = '', ids = null, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      const cleanFolder = stripNotesPrefix(folderPath);
      const idSet = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
      const selected = all
        .filter((n) => (!n.locked || n.unlocked))
        .filter((n) => (idSet ? idSet.has(n.id) : (!cleanFolder || n.path.startsWith(`${cleanFolder}/`))))
        .sort((a, b) => a.path.localeCompare(b.path));
      return renderPrintableTree(selected, cleanFolder || 'Monos Cloud');
    },

    // --- Explicit Transfer (Versioned ZIP Export / Previewed Import) ---
    async *exportArchiveEntries({ userId }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const records = (await repo.listAllNotes({ vaultId })).sort((a, b) => a.path.localeCompare(b.path));
      const attachments = (await repo.listAttachments({ vaultId })).sort((a, b) => a.path.localeCompare(b.path));
      const configs = await repo.getFolderConfigs({ vaultId });
      const templates = await repo.getTemplates({ vaultId });
      const savedSearches = await repo.getSavedSearches({ vaultId });

      const manifest = {
        formatVersion: 1,
        direction: 'cloud-export',
        exportedAt: new Date(now).toISOString(),
        notes: records.map((rec) => ({ path: rec.path, version: rec.currentVersion })),
        attachments: attachments.map((att) => ({ path: att.path, size: att.size, mime: att.mime })),
      };
      yield { name: TRANSFER_MANIFEST_FILE, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') };

      for (const rec of records) {
        const raw = await readRawContent(vaultId, rec);
        yield { name: rec.path, data: Buffer.from(raw, 'utf8') };
      }
      for (const att of attachments) {
        const blob = await objects.getBlob({ vaultId, blobId: att.blobId });
        if (!blob) continue;
        yield { name: att.path, data: blob };
      }
      if (configs.size > 0) {
        yield { name: 'monos-folders.json', data: Buffer.from(JSON.stringify(Object.fromEntries(configs.entries()), null, 2), 'utf8') };
      }
      if (templates.customTemplates?.length || templates.hiddenLibraryTemplateIds?.length) {
        yield { name: 'monos-templates.json', data: Buffer.from(JSON.stringify(templates, null, 2), 'utf8') };
      }
      if (savedSearches.length > 0) {
        yield { name: 'monos-saved-searches.json', data: Buffer.from(JSON.stringify(savedSearches, null, 2), 'utf8') };
      }
    },

    async exportArchive({ userId }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const records = await repo.listAllNotes({ vaultId });
      const attachments = await repo.listAttachments({ vaultId });
      const configs = await repo.getFolderConfigs({ vaultId });
      const templates = await repo.getTemplates({ vaultId });
      const savedSearches = await repo.getSavedSearches({ vaultId });

      const entries = [];
      const manifestNotes = [];
      for (const rec of records.sort((a, b) => a.path.localeCompare(b.path))) {
        const raw = await readRawContent(vaultId, rec);
        entries.push({ name: rec.path, data: Buffer.from(raw, 'utf8') });
        manifestNotes.push({ path: rec.path, version: rec.currentVersion });
      }
      const manifestAttachments = [];
      for (const att of attachments.sort((a, b) => a.path.localeCompare(b.path))) {
        const blob = await objects.getBlob({ vaultId, blobId: att.blobId });
        if (!blob) continue;
        entries.push({ name: att.path, data: blob });
        manifestAttachments.push({ path: att.path, size: blob.length, mime: att.mime });
      }
      if (configs.size > 0) {
        entries.push({ name: 'monos-folders.json', data: JSON.stringify(Object.fromEntries(configs.entries()), null, 2) });
      }
      if (templates.customTemplates?.length || templates.hiddenLibraryTemplateIds?.length) {
        entries.push({ name: 'monos-templates.json', data: JSON.stringify(templates, null, 2) });
      }
      if (savedSearches.length > 0) {
        entries.push({ name: 'monos-saved-searches.json', data: JSON.stringify(savedSearches, null, 2) });
      }

      const manifest = {
        formatVersion: 1,
        direction: 'cloud-export',
        exportedAt: new Date(now).toISOString(),
        notes: manifestNotes,
        attachments: manifestAttachments,
      };
      entries.unshift({ name: TRANSFER_MANIFEST_FILE, data: JSON.stringify(manifest, null, 2) });
      return buildZipBuffer(entries);
    },

    async inspectImportArchive({ userId, buffer }) {
      const vaultId = await ensureVaultId(userId);
      const entries = readZipEntries(buffer);
      const manifestEntry = entries.find((e) => e.name === TRANSFER_MANIFEST_FILE);
      if (!manifestEntry) {
        throw new CloudError(400, 'manifest_required', 'Cloud import requires a versioned monos-transfer.json manifest');
      }
      let manifest;
      try {
        manifest = JSON.parse(manifestEntry.data.toString('utf8'));
      } catch {
        throw new CloudError(400, 'invalid_manifest', 'Transfer manifest is not valid JSON');
      }
      if (manifest?.formatVersion !== 1) {
        throw new CloudError(400, 'unsupported_manifest_version', 'Unsupported transfer manifest format version');
      }

      const notes = [];
      const attachments = [];
      const collisions = [];
      const skipped = [];
      let totalBytes = 0;

      for (const entry of entries) {
        if (entry.name === TRANSFER_MANIFEST_FILE || entry.name === 'monos-folders.json' || entry.name === 'monos-templates.json' || entry.name === 'monos-saved-searches.json') {
          continue;
        }
        totalBytes += entry.data.length;
        const clean = entry.name.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^notes\/?/, '');
        if (clean.split('/').some((seg) => seg.startsWith('.') || seg === '..' || seg === '__MACOSX')) {
          skipped.push(entry.name);
          continue;
        }
        if (clean.includes('/_attachments/') || clean.startsWith('_attachments/')) {
          try {
            validateAttachmentPath(clean);
            attachments.push({ path: clean, size: entry.data.length });
          } catch {
            skipped.push(entry.name);
          }
        } else if (clean.toLowerCase().endsWith('.md')) {
          try {
            const normalized = clean.replace(/\.MD$/i, '.md');
            validatePortableNotePath(normalized);
            const exists = Boolean(await repo.findNoteByPath({ vaultId, path: normalized }));
            if (exists) collisions.push(normalized);
            notes.push({ path: normalized, size: entry.data.length });
          } catch {
            skipped.push(entry.name);
          }
        } else {
          skipped.push(entry.name);
        }
      }

      return {
        manifest,
        notesCount: notes.length,
        attachmentsCount: attachments.length,
        collisions,
        skipped,
        totalBytes,
        entries,
      };
    },

    async importArchive({ userId, buffer }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const preview = await this.inspectImportArchive({ userId, buffer });
      const entryByClean = new Map();
      for (const entry of preview.entries) {
        const clean = entry.name.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^notes\/?/, '');
        entryByClean.set(clean, entry);
      }

      const importedNotes = [];
      const renamed = [];
      const renames = [];

      for (const entry of preview.entries) {
        if (entry.name === 'monos-folders.json') {
          try {
            const cfg = JSON.parse(entry.data.toString('utf8'));
            if (cfg && typeof cfg === 'object') {
              for (const [k, v] of Object.entries(cfg)) {
                if (!k || k.startsWith('.')) continue;
                await repo.setFolderConfig({ vaultId, path: stripNotesPrefix(k), icon: v?.icon, color: v?.color });
              }
            }
          } catch {
            // Skip malformed folder metadata
          }
          continue;
        }
        if (entry.name === 'monos-templates.json') {
          try {
            const tpl = JSON.parse(entry.data.toString('utf8'));
            if (tpl && typeof tpl === 'object') await repo.setTemplates({ vaultId, data: tpl });
          } catch {
            // Skip malformed template metadata
          }
          continue;
        }
        if (entry.name === 'monos-saved-searches.json') {
          try {
            const ss = JSON.parse(entry.data.toString('utf8'));
            if (Array.isArray(ss)) await repo.setSavedSearches({ vaultId, data: ss });
          } catch {
            // Skip malformed saved searches
          }
          continue;
        }
        if (entry.name === TRANSFER_MANIFEST_FILE) continue;

        const clean = entry.name.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^notes\/?/, '');
        if (clean.split('/').some((seg) => seg.startsWith('.') || seg === '..' || seg === '__MACOSX')) continue;

        if (clean.includes('/_attachments/') || clean.startsWith('_attachments/')) {
          try {
            validateAttachmentPath(clean);
            const idx = clean.lastIndexOf('/_attachments/');
            const dir = idx === -1 ? '' : clean.slice(0, idx);
            const rawName = clean.split('/').pop();
            const { path: finalPath, name: finalName } = uniqueAttachmentPath(repo, vaultId, dir, rawName);
            const blobId = contentBlobId(createHash('sha256').update(entry.data).digest('hex'));
            await objects.putBlob({ vaultId, blobId, data: entry.data });
            await repo.insertAttachment({
              vaultId,
              attachment: {
                id: generateId(),
                vaultId,
                blobId,
                path: finalPath,
                name: finalName,
                size: entry.data.length,
                mime: attachmentMimeForPath(finalName),
                created: now,
                modified: now,
              },
            });
          } catch {
            // Already counted in skipped during inspect
          }
          continue;
        }

        if (clean.toLowerCase().endsWith('.md')) {
          const normalized = clean.replace(/\.MD$/i, '.md');
          try {
            validatePortableNotePath(normalized);
          } catch {
            continue;
          }
          const finalPath = uniquePortablePath(repo, vaultId, normalized);
          if (finalPath !== normalized) {
            renamed.push({ from: normalized, to: finalPath });
            renames.push({ oldPath: normalized, newPath: finalPath });
          }
          const noteId = generateId();
          const version = generateId();
          const content = entry.data.toString('utf8');
          await objects.putVersion({ vaultId, noteId, version, content });
          const created = await repo.insertNote({ vaultId, noteId, path: finalPath, currentVersion: version, now, summary: 'imported' });
          syncNoteIndex(vaultId, created.note, content);
          importedNotes.push({ id: noteId, path: displayPathOf(finalPath) });
        }
      }

      // Relink renamed notes inside the imported set only.
      if (renames.length > 0) {
        for (const imported of importedNotes) {
          const rec = await repo.findNote({ vaultId, noteId: imported.id });
          if (!rec) continue;
          const raw = await readRawContent(vaultId, rec);
          if (isLockedNote(raw)) continue;
          const next = relinkContentForRenames(raw, renames);
          if (next !== null) {
            await writeVersionedNote({ vaultId, noteId: rec.id, baseVersion: rec.currentVersion, storedContent: next, now, summary: 'import_relink' });
          }
        }
      }

      if (importedNotes.length > 0 || preview.attachmentsCount > 0) {
        publishChange(userId, { kind: 'vault_imported', imported: importedNotes.length });
      }
      return {
        imported: importedNotes.length,
        attachmentsImported: preview.attachmentsCount,
        skipped: preview.skipped,
        renamed,
      };
    },

    async runGarbageCollection({ maxTrashAgeMs = 30 * 24 * 60 * 60 * 1000, orphanMinAgeMs = 5 * 60 * 1000 } = {}) {
      const now = readNow();
      const expired = typeof repo.purgeExpiredAttachmentTrash === 'function'
        ? (await repo.purgeExpiredAttachmentTrash({ cutoffMs: now - maxTrashAgeMs })) || []
        : [];
      const refs = typeof repo.listReferencedVersionsAndBlobs === 'function'
        ? repo.listReferencedVersionsAndBlobs()
        : null;
      let removedExpiredBlobs = 0;
      const seenExpired = new Set();
      for (const item of expired) {
        if (!item?.vaultId || !item?.blobId) continue;
        const key = `${item.vaultId}/${item.blobId}`;
        if (seenExpired.has(key)) continue;
        seenExpired.add(key);
        if (refs && refs.isBlobReferenced({ vaultId: item.vaultId, blobId: item.blobId })) continue;
        try {
          await objects.deleteBlob({ vaultId: item.vaultId, blobId: item.blobId });
          removedExpiredBlobs += 1;
        } catch { /* ignore */ }
      }
      let swept = { removedVersions: 0, removedBlobs: 0 };
      if (typeof objects.sweepOrphans === 'function' && refs) {
        swept = objects.sweepOrphans({
          isVersionReferenced: refs.isVersionReferenced,
          isBlobReferenced: refs.isBlobReferenced,
          minAgeMs: orphanMinAgeMs,
        });
      }
      const removedThumbs = thumbCacheDir ? purgeOldThumbnails(thumbCacheDir) : 0;
      return { removedExpiredBlobs, ...swept, removedThumbs };
    },
  };
}
