import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CloudError } from '../errors.js';
import { readValidClock } from '../auth/time.js';
import { dueStatus, parseFrontmatter, parseNoteExtras, replaceFrontmatterBody, splitFrontmatter, upsertFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';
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
import { isClientE2eeNote, isLockedNote, lockContent, readWithSession, sealWithSession, unlockContent } from './lock.js';
import { renderPrintableNote, renderPrintableTree } from './print.js';
import { buildZipBuffer, TRANSFER_MANIFEST_FILE } from './archive.js';
import { detectAndParseImportArchive } from './importers.js';
import { extractNoteIndexEntry } from './indexer.js';
import { getAttachmentThumbnail, purgeOldThumbnails } from './thumbnails.js';
import { generateVapidKeys, sendWebPush } from './web-push.js';
import { detectOcrAvailability, extractAttachmentText, isOcrCandidate } from './ocr.js';
import { createShareCredentials, verifySharePassword } from './share.js';

export const CLOUD_PARITY_CAPABILITIES = Object.freeze([
  'notes.list', 'notes.read', 'notes.create', 'notes.update', 'notes.delete', 'notes.rename', 'notes.move',
  'tree.read', 'search', 'links.resolve', 'tags.list', 'notes.properties', 'notes.color', 'notes.pins',
  'favorites', 'map', 'attachments', 'trash', 'templates', 'savedSearches', 'locks', 'history', 'export',
  'commandPalette', 'help',
]);

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_LIST_LIMIT = 100;
const RENDERABLE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp', '.heic', '.tiff',
  '.pdf',
  '.mp3', '.m4a', '.wav', '.ogg', '.webm', '.flac', '.aac', '.opus',
]);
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

const PERMISSION_RANK = { read: 1, comment: 2, write: 3 };

function normalizeSharePermission(raw) {
  if (raw === 'write') return 'write';
  if (raw === 'comment') return 'comment';
  return 'read';
}

function canCommentPermission(permission) {
  return permission === 'write' || permission === 'comment';
}

function normalizeCustomDomain(raw, reservedHosts = new Set()) {
  if (raw === null || raw === undefined) return null;
  let value = String(raw).trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!value || value.length > 253 || /[\s/:?#]/.test(value)) {
    throw new CloudError(400, 'invalid_domain', 'Custom domain must be a bare hostname like docs.example.com');
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) || value.includes('[') || value.includes(']')) {
    throw new CloudError(400, 'invalid_domain', 'IP addresses cannot be used as a custom domain');
  }
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local')) {
    throw new CloudError(400, 'invalid_domain', 'Local hostnames cannot be used as a custom domain');
  }
  if (reservedHosts.has(value)) {
    throw new CloudError(400, 'invalid_domain', 'This domain is reserved for the main Monos app');
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)) {
    throw new CloudError(400, 'invalid_domain', 'Custom domain must be a valid domain name');
  }
  return value;
}

export function createVaultService({
  repo,
  authRepo = null,
  objects,
  clock = () => Date.now(),
  generateId,
  onDiagnostic,
  eventBus = null,
  thumbCacheDir = '',
  uploadTempDir = '',
  vapidSubject = 'mailto:admin@monos.local',
  reservedHosts = [],
  onCommentsChanged = null,
  onTitleChanged = null,
} = {}) {
  const reservedHostSet = new Set(
    (Array.isArray(reservedHosts) ? reservedHosts : [])
      .map((h) => String(h || '').trim().toLowerCase())
      .filter(Boolean),
  );
  if (typeof generateId !== 'function') {
    throw new CloudError(500, 'invalid_service_config', 'createVaultService requires an explicit generateId function');
  }
  const diagnostic = typeof onDiagnostic === 'function' ? onDiagnostic : () => {};
  const hasIndex = Boolean(repo?.supportsIndex);
  const indexedVaults = new Set();
  const resolvedUploadTempDir = uploadTempDir || (thumbCacheDir ? path.join(path.dirname(thumbCacheDir), 'uploads') : '');
  const contentBlobId = (hashHex) => `sha256-${hashHex}`;

  // Background single-concurrency OCR queue.
  const ocrQueue = [];
  const ocrSeen = new Set();
  let ocrRunning = false;
  let stopped = false;

  function enqueueOcr(vaultId, attachment) {
    if (stopped || !attachment?.blobId || !isOcrCandidate(attachment.name, attachment.mime)) return false;
    if (typeof repo?.upsertAttachmentText !== 'function') return false;
    const key = `${vaultId}:${attachment.blobId}`;
    if (ocrSeen.has(key)) return false;
    if (repo.getAttachmentText?.({ vaultId, blobId: attachment.blobId })) return false;
    ocrSeen.add(key);
    ocrQueue.push({ vaultId, blobId: attachment.blobId, name: attachment.name, mime: attachment.mime });
    void drainOcrQueue();
    return true;
  }

  async function drainOcrQueue() {
    if (ocrRunning || stopped) return;
    ocrRunning = true;
    try {
      while (!stopped && ocrQueue.length > 0) {
        const job = ocrQueue.shift();
        const key = `${job.vaultId}:${job.blobId}`;
        try {
          if (repo.getAttachmentText?.({ vaultId: job.vaultId, blobId: job.blobId })) continue;
          const meta = typeof objects.getBlobMeta === 'function'
            ? await objects.getBlobMeta({ vaultId: job.vaultId, blobId: job.blobId })
            : null;
          const buffer = meta?.path ? null : await objects.getBlob({ vaultId: job.vaultId, blobId: job.blobId });
          if (!meta?.path && !buffer) {
            ocrSeen.delete(key);
            continue;
          }
          const result = await extractAttachmentText({
            filePath: meta?.path || '',
            buffer,
            name: job.name,
            mime: job.mime,
          });
          if (stopped) {
            ocrSeen.delete(key);
            break;
          }
          if (result.status !== 'skipped' && result.status !== 'unavailable') {
            repo.upsertAttachmentText({
              vaultId: job.vaultId,
              blobId: job.blobId,
              text: result.text,
              status: result.status,
              now: readNow(),
            });
          } else {
            ocrSeen.delete(key);
          }
        } catch {
          ocrSeen.delete(key);
        }
      }
    } finally {
      ocrRunning = false;
    }
  }

  function getOrCreateVapidKeys() {
    const existing = repo.getAppKv?.('vapid_keys');
    if (existing?.publicKey && existing?.privateKeyJwk) {
      return { ...existing, subject: vapidSubject };
    }
    const generated = generateVapidKeys();
    repo.setAppKv?.('vapid_keys', generated);
    return { ...generated, subject: vapidSubject };
  }

  function publishChange(userId, event) {
    if (!eventBus || !userId) return;
    try {
      eventBus.publish(userId, { type: 'vault_changed', ...event });
    } catch {
      // event fan-out must never break vault mutations
    }
  }

  function emitNotification({
    userId,
    kind,
    actorEmail = '',
    noteId = null,
    noteTitle = '',
    shareId = null,
    noteShareId = null,
    folderPath = '',
    excerpt = '',
    now = readNow(),
  }) {
    if (!userId || typeof repo?.createNotification !== 'function') return null;
    try {
      const created = repo.createNotification({
        id: generateId(),
        userId,
        kind,
        actorEmail,
        noteId,
        noteTitle,
        shareId,
        noteShareId,
        folderPath,
        excerpt: String(excerpt || '').slice(0, 240),
        now,
      });
      publishChange(userId, { kind: 'notifications_changed', notificationId: created.id });
      return created;
    } catch {
      return null;
    }
  }

  function listMergedSharedUsers({ ownerVaultId, noteId, notePath }) {
    const folderShares = repo.listFolderSharesCoveringPath?.({ ownerVaultId, notePath }) || [];
    const directShares = repo.listNoteUserSharesForNote?.({ ownerVaultId, noteId }) || [];
    const byUser = new Map();
    for (const s of folderShares) {
      const existing = byUser.get(s.targetUserId);
      if (!existing || (PERMISSION_RANK[s.permission] || 0) > (PERMISSION_RANK[existing.permission] || 0)) {
        byUser.set(s.targetUserId, {
          shareId: s.id,
          userId: s.targetUserId,
          email: s.targetEmail,
          permission: s.permission,
          scope: 'folder',
          folderPath: s.folderPath,
        });
      }
    }
    for (const s of directShares) {
      const existing = byUser.get(s.targetUserId);
      if (!existing || (PERMISSION_RANK[s.permission] || 0) > (PERMISSION_RANK[existing.permission] || 0)) {
        byUser.set(s.targetUserId, {
          shareId: s.id,
          userId: s.targetUserId,
          email: s.targetEmail,
          permission: s.permission,
          scope: 'note',
        });
      }
    }
    return [...byUser.values()];
  }

  function resolveParticipantRecipients({ ownerVaultId, ownerUserId, ownerEmail = '', noteId, notePath }) {
    const folderShares = repo.listFolderSharesCoveringPath?.({ ownerVaultId, notePath }) || [];
    const directShares = repo.listNoteUserSharesForNote?.({ ownerVaultId, noteId }) || [];
    const participants = new Map();
    if (ownerUserId) participants.set(ownerUserId, { userId: ownerUserId, email: ownerEmail, shareId: null, noteShareId: null });
    for (const s of folderShares) {
      const cur = participants.get(s.targetUserId);
      participants.set(s.targetUserId, {
        userId: s.targetUserId,
        email: s.targetEmail,
        shareId: s.id,
        noteShareId: cur?.noteShareId || null,
      });
    }
    for (const s of directShares) {
      const cur = participants.get(s.targetUserId);
      participants.set(s.targetUserId, {
        userId: s.targetUserId,
        email: s.targetEmail,
        shareId: cur?.shareId || null,
        noteShareId: s.id,
      });
    }
    return participants;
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
    if (!isLockedNote(raw)) return { raw, content: raw, locked: false, unlocked: false, e2ee: false, lockSession: null };
    if (isClientE2eeNote(raw)) return { raw, content: '', locked: true, unlocked: false, e2ee: true, lockSession: null };
    const lockSession = sessionKey ? await repo.getLockSession?.({ sessionKey, vaultId, noteId: record.id }) : null;
    if (!lockSession) return { raw, content: '', locked: true, unlocked: false, e2ee: false, lockSession: null };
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
      const detail = presentNoteDetail({ ...record, ...(meta || {}) }, r.content, {
        locked: r.locked,
        unlocked: r.unlocked,
        e2ee: r.e2ee,
        ciphertext: r.e2ee ? r.raw : undefined,
      });
      if (!r.locked && !r.e2ee) {
        const mergedShared = listMergedSharedUsers({ ownerVaultId: vaultId, noteId: record.id, notePath: record.path });
        if (mergedShared.length > 0) {
          detail.sharedWith = mergedShared.map((s) => ({
            shareId: s.shareId,
            userId: s.userId,
            email: s.email,
            permission: s.permission,
          }));
        }
        const openCommentsCount = repo.countOpenNoteComments?.({ vaultId, noteId: record.id }) || 0;
        if (openCommentsCount > 0) detail.openCommentsCount = openCommentsCount;
      }
      return detail;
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
      // Client-side E2EE ciphertext-to-ciphertext saves never require server passphrase unlock.
      if (r.e2ee && isClientE2eeNote(content)) {
        const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent: content, now, summary: 'e2ee_edited' });
        repo.deleteNoteShareByNoteId?.({ vaultId, noteId });
        publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
        return presentNoteDetail(updated, '', { locked: true, unlocked: false, e2ee: true, ciphertext: content });
      }
      if (r.locked && !r.unlocked) throw lockedError();
      const storedContent = r.locked ? sealWithSession(content, r.lockSession) : content;
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent, now, summary: 'edited' });
      if (isClientE2eeNote(storedContent)) {
        repo.deleteNoteShareByNoteId?.({ vaultId, noteId });
        publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
        return presentNoteDetail(updated, '', { locked: true, unlocked: false, e2ee: true, ciphertext: storedContent });
      }
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, content, { locked: r.locked, unlocked: r.unlocked });
    },

    async replaceE2eeNote({ userId, noteId, content, baseVersion }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (!isClientE2eeNote(raw)) {
        throw new CloudError(400, 'not_e2ee', 'Note is not client-side E2EE encrypted');
      }
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion, storedContent: content, now, summary: 'e2ee_decrypted' });
      const e2ee = isClientE2eeNote(content);
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, e2ee ? '' : content, {
        locked: e2ee,
        unlocked: false,
        e2ee,
        ciphertext: e2ee ? content : undefined,
      });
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
      const prevTitle = parseFrontmatter(r.content).title || '';
      const nextTitle = parseFrontmatter(nextPlain).title || '';
      if (nextTitle && nextTitle !== prevTitle) {
        try { onTitleChanged?.(vaultId, updated.id, nextTitle); } catch { /* ignore */ }
      }
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return presentNoteDetail(updated, nextPlain, { locked: r.locked, unlocked: r.unlocked });
    },

    async setProperty({ userId, noteId, key, type, value, remove = false, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const r = await readReadableContent(vaultId, existing, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const nextPlain = setFrontmatterKey(r.content, key, value, { remove, type });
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
          try { onTitleChanged?.(vaultId, note.id, cleanName); } catch { /* ignore */ }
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
      const tokens = tokenizeQuery(query);
      const positiveTerms = tokens.filter((t) => t.kind === 'term' && !t.negated).map((t) => t.value);
      const buildAttachmentHitMap = async (notes) => {
        if (positiveTerms.length === 0 || typeof repo.searchAttachmentFts !== 'function') return null;
        const attHits = repo.searchAttachmentFts({ vaultId, terms: positiveTerms }) || [];
        if (attHits.length === 0) return null;
        const allAtts = await repo.listAttachments({ vaultId });
        const snippetByPath = new Map();
        const snippetByName = new Map();
        const textByBlob = new Map(attHits.map((h) => [h.blobId, h.text]));
        for (const att of allAtts) {
          const text = textByBlob.get(att.blobId);
          if (!text) continue;
          const lower = text.toLowerCase();
          const idx = positiveTerms.map((t) => lower.indexOf(t)).find((i) => i !== -1) ?? 0;
          const start = Math.max(0, idx - 40);
          const snippet = `[${att.name}] ${start > 0 ? '…' : ''}${text.slice(start, start + 140).replace(/\s+/g, ' ').trim()}`;
          snippetByPath.set(att.path, snippet);
          if (!snippetByName.has(att.name)) snippetByName.set(att.name, snippet);
        }
        if (snippetByPath.size === 0) return null;
        const hitMap = new Map();
        for (const n of notes) {
          if (n.locked && !n.unlocked) continue;
          const noteDir = noteFolderOf(n.path);
          const refs = n.indexed ? (n.attachmentRefs || []) : extractAttachmentRefs(n.content || '');
          for (const ref of refs) {
            const candidate = noteDir ? `${noteDir}/_attachments/${ref}` : `_attachments/${ref}`;
            const hit = snippetByPath.get(candidate) || snippetByName.get(ref);
            if (hit) {
              hitMap.set(n.id, hit);
              break;
            }
          }
        }
        return hitMap.size > 0 ? hitMap : null;
      };
      if (hasIndex) {
        const all = await loadIndexedNotesForSession(vaultId, sessionKey);
        const ftsHitIds = positiveTerms.length > 0 ? repo.searchFtsNoteIds({ vaultId, terms: positiveTerms }) : null;
        const attachmentHitMap = await buildAttachmentHitMap(all);
        return searchIndexedVaultNotes(all, { query, ftsHitIds, attachmentHitMap, limit, offset });
      }
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      const attachmentHitMap = await buildAttachmentHitMap(all);
      return searchVaultNotes(all, { query, attachmentHitMap, limit, offset });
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
    async uploadAttachment({ userId, noteId, notePath, folder, name, data, tempPath, size, sha256 }) {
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
      let dir;
      if (folder !== undefined && !noteId && !notePath) {
        const cleanFolder = stripNotesPrefix(String(folder || '').trim()).replace(/\/+$/, '');
        if (cleanFolder) {
          validatePortableFolderPath(cleanFolder);
          await repo.createFolder?.({ vaultId, path: cleanFolder });
        }
        dir = cleanFolder;
      } else {
        const note = noteId
          ? await repo.findNote({ vaultId, noteId })
          : await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(notePath) });
        if (!note) throw noteNotFound();
        dir = noteFolderOf(note.path);
      }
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
      enqueueOcr(vaultId, attachment);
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
      repo.deleteNoteShareByNoteId?.({ vaultId, noteId });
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
          short: String(v.version || '').slice(0, 8),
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
      const curObj = await objects.getVersion({ vaultId, noteId, version: existing.currentVersion });
      let currentContent = curObj?.content ?? '';
      if (isLockedNote(currentContent)) {
        const lockSession = sessionKey ? await repo.getLockSession?.({ sessionKey, vaultId, noteId }) : null;
        if (lockSession) currentContent = readWithSession(currentContent, lockSession);
      }
      const changed = content !== currentContent;
      let diff = '';
      if (changed) {
        const oldLines = content.split(/\r?\n/);
        const newLines = currentContent.split(/\r?\n/);
        const diffLines = [`--- revision ${String(version).slice(0, 8)}`, '+++ current'];
        let prefix = 0;
        while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
        let oldEnd = oldLines.length - 1;
        let newEnd = newLines.length - 1;
        while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) { oldEnd -= 1; newEnd -= 1; }
        const ctxStart = Math.max(0, prefix - 2);
        const oldCtxEnd = Math.min(oldLines.length - 1, oldEnd + 2);
        const newCtxEnd = Math.min(newLines.length - 1, newEnd + 2);
        diffLines.push(`@@ -${ctxStart + 1},${Math.max(0, oldCtxEnd - ctxStart + 1)} +${ctxStart + 1},${Math.max(0, newCtxEnd - ctxStart + 1)} @@`);
        for (let i = ctxStart; i < prefix; i += 1) diffLines.push(` ${oldLines[i]}`);
        for (let i = prefix; i <= oldEnd; i += 1) diffLines.push(`-${oldLines[i]}`);
        for (let i = prefix; i <= newEnd; i += 1) diffLines.push(`+${newLines[i]}`);
        for (let i = oldEnd + 1; i <= oldCtxEnd; i += 1) diffLines.push(` ${oldLines[i]}`);
        diff = diffLines.join('\n');
      }
      return { version, content, changed, diff };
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

    // --- Print & Point Export ---
    async printNote({ userId, noteId, notePath, sessionKey = '', autoPrint = false }) {
      const vaultId = await ensureVaultId(userId);
      const record = noteId
        ? await repo.findNote({ vaultId, noteId })
        : await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(notePath) });
      if (!record) throw noteNotFound();
      const r = await readReadableContent(vaultId, record, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const allAtts = await repo.listAttachments({ vaultId });
      const dataUriMap = new Map();
      const noteDir = noteFolderOf(record.path);
      for (const ref of extractAttachmentRefs(r.content)) {
        const candidate = noteDir ? `${noteDir}/_attachments/${ref}` : `_attachments/${ref}`;
        const item = allAtts.find((a) => a.path === candidate) || allAtts.find((a) => a.name === ref);
        if (!item || !item.mime?.startsWith('image/') || item.size > 4 * 1024 * 1024) continue;
        const blob = await objects.getBlob({ vaultId, blobId: item.blobId });
        if (blob) dataUriMap.set(ref, `data:${item.mime};base64,${blob.toString('base64')}`);
      }
      return renderPrintableNote(
        { path: record.path, content: r.content },
        {
          autoPrint,
          resolveImage: (rawUrl) => {
            const stripped = String(rawUrl || '').split('?')[0].split('#')[0];
            let decoded = stripped;
            try { decoded = decodeURIComponent(stripped); } catch { decoded = stripped; }
            const m = /(?:^|\/)_attachments\/([^/]+)$/i.exec(decoded);
            return m && dataUriMap.has(m[1]) ? dataUriMap.get(m[1]) : null;
          },
        },
      );
    },

    async buildNoteExportBundleZip({ userId, noteId, notePath, fileName = '', content = null, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const record = noteId
        ? await repo.findNote({ vaultId, noteId })
        : await repo.findNoteByPath({ vaultId, path: stripNotesPrefix(notePath) });
      if (!record) throw noteNotFound();
      const r = await readReadableContent(vaultId, record, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();
      const noteText = typeof content === 'string' ? content : r.content;
      const refs = [...extractAttachmentRefs(noteText)];
      if (refs.length === 0) return null;
      const allAtts = await repo.listAttachments({ vaultId });
      const noteDir = noteFolderOf(record.path);
      const entries = [];
      const baseName = fileName || record.path.split('/').pop();
      entries.push({ name: baseName, data: Buffer.from(noteText, 'utf8') });
      let attached = 0;
      for (const ref of refs) {
        const candidate = noteDir ? `${noteDir}/_attachments/${ref}` : `_attachments/${ref}`;
        const item = allAtts.find((a) => a.path === candidate) || allAtts.find((a) => a.name === ref);
        if (!item) continue;
        const blob = await objects.getBlob({ vaultId, blobId: item.blobId });
        if (!blob) continue;
        entries.push({ name: `_attachments/${item.name}`, data: blob });
        attached += 1;
      }
      if (attached === 0) return null;
      const zipName = `${baseName.replace(/\.[^.]+$/, '') || 'note'}.zip`;
      return { zipName, buffer: buildZipBuffer(entries) };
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
      const allAtts = await repo.listAttachments({ vaultId });
      const dataUriByName = new Map();
      for (const n of selected) {
        const noteDir = noteFolderOf(n.path);
        for (const ref of extractAttachmentRefs(n.content)) {
          if (dataUriByName.has(ref)) continue;
          const candidate = noteDir ? `${noteDir}/_attachments/${ref}` : `_attachments/${ref}`;
          const item = allAtts.find((a) => a.path === candidate) || allAtts.find((a) => a.name === ref);
          if (!item || !item.mime?.startsWith('image/') || item.size > 4 * 1024 * 1024) continue;
          const blob = await objects.getBlob({ vaultId, blobId: item.blobId });
          if (blob) dataUriByName.set(ref, `data:${item.mime};base64,${blob.toString('base64')}`);
        }
      }
      return renderPrintableTree(selected, cleanFolder || 'Monos Cloud', {
        resolveImage: (rawUrl) => {
          const stripped = String(rawUrl || '').split('?')[0].split('#')[0];
          let decoded = stripped;
          try { decoded = decodeURIComponent(stripped); } catch { decoded = stripped; }
          const m = /(?:^|\/)_attachments\/([^/]+)$/i.exec(decoded);
          return m && dataUriByName.has(m[1]) ? dataUriByName.get(m[1]) : null;
        },
      });
    },

    // --- Explicit Transfer (Versioned ZIP Export / Multi-format Import) ---
    async *exportArchiveEntries({ userId, folderPath = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
      if (cleanFolder) validatePortableFolderPath(cleanFolder);
      const prefix = cleanFolder ? `${cleanFolder}/` : '';
      const records = (await repo.listAllNotes({ vaultId }))
        .filter((r) => (!prefix || r.path.startsWith(prefix)))
        .sort((a, b) => a.path.localeCompare(b.path));
      const attachments = (await repo.listAttachments({ vaultId }))
        .filter((a) => (!prefix || a.path.startsWith(prefix)))
        .sort((a, b) => a.path.localeCompare(b.path));
      const configs = await repo.getFolderConfigs({ vaultId });
      const templates = cleanFolder ? { customTemplates: [], hiddenLibraryTemplateIds: [] } : await repo.getTemplates({ vaultId });
      const savedSearches = cleanFolder ? [] : await repo.getSavedSearches({ vaultId });

      const relPath = (p) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p);

      const manifest = {
        formatVersion: 1,
        direction: cleanFolder ? 'cloud-folder-export' : 'cloud-export',
        folder: cleanFolder || null,
        exportedAt: new Date(now).toISOString(),
        notes: records.map((rec) => ({ path: relPath(rec.path), version: rec.currentVersion })),
        attachments: attachments.map((att) => ({ path: relPath(att.path), size: att.size, mime: att.mime })),
      };
      yield { name: TRANSFER_MANIFEST_FILE, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') };

      for (const rec of records) {
        const raw = await readRawContent(vaultId, rec);
        yield { name: relPath(rec.path), data: Buffer.from(raw, 'utf8') };
      }
      for (const att of attachments) {
        const blob = await objects.getBlob({ vaultId, blobId: att.blobId });
        if (!blob) continue;
        yield { name: relPath(att.path), data: blob };
      }
      if (!cleanFolder && configs.size > 0) {
        yield { name: 'monos-folders.json', data: Buffer.from(JSON.stringify(Object.fromEntries(configs.entries()), null, 2), 'utf8') };
      }
      if (!cleanFolder && (templates.customTemplates?.length || templates.hiddenLibraryTemplateIds?.length)) {
        yield { name: 'monos-templates.json', data: Buffer.from(JSON.stringify(templates, null, 2), 'utf8') };
      }
      if (!cleanFolder && savedSearches.length > 0) {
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

    async inspectImportArchive({ userId, buffer, filename = '' }) {
      const vaultId = await ensureVaultId(userId);
      const parsed = detectAndParseImportArchive(buffer, filename);
      const notes = [];
      const attachments = [];
      const collisions = [];
      const skipped = [...parsed.skipped];

      for (const n of parsed.notes) {
        try {
          validatePortableNotePath(n.path);
          const exists = Boolean(await repo.findNoteByPath({ vaultId, path: n.path }));
          if (exists) collisions.push(n.path);
          notes.push(n);
        } catch {
          skipped.push(n.path);
        }
      }
      for (const att of parsed.attachments) {
        try {
          validateAttachmentPath(att.path);
          attachments.push(att);
        } catch {
          skipped.push(att.path);
        }
      }

      return {
        format: parsed.format,
        manifest: parsed.manifest,
        notesCount: notes.length,
        attachmentsCount: attachments.length,
        relinkedCount: parsed.relinkedCount || 0,
        unresolved: parsed.unresolved || [],
        collisions,
        skipped,
        totalBytes: parsed.totalBytes,
        parsed: { ...parsed, notes, attachments },
      };
    },

    async importArchive({ userId, buffer, filename = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const preview = await this.inspectImportArchive({ userId, buffer, filename });
      const { parsed } = preview;

      for (const [k, v] of Object.entries(parsed.folders || {})) {
        if (!k || k.startsWith('.')) continue;
        try {
          await repo.setFolderConfig({ vaultId, path: stripNotesPrefix(k), icon: v?.icon, color: v?.color });
        } catch { /* skip malformed folder metadata */ }
      }
      if (parsed.templates && typeof parsed.templates === 'object') {
        try { await repo.setTemplates({ vaultId, data: parsed.templates }); } catch { /* ignore */ }
      }
      if (Array.isArray(parsed.savedSearches)) {
        try { await repo.setSavedSearches({ vaultId, data: parsed.savedSearches }); } catch { /* ignore */ }
      }

      const importedNotes = [];
      const renamed = [];
      const renames = [];
      const attRenamesByDir = new Map();
      let attachmentsImported = 0;

      for (const att of parsed.attachments) {
        try {
          const idx = att.path.lastIndexOf('/_attachments/');
          const dir = idx === -1 ? '' : att.path.slice(0, idx);
          const rawName = att.path.split('/').pop();
          const { path: finalPath, name: finalName } = uniqueAttachmentPath(repo, vaultId, dir, rawName);
          if (finalName !== rawName) {
            let map = attRenamesByDir.get(dir);
            if (!map) { map = []; attRenamesByDir.set(dir, map); }
            map.push({ from: rawName, to: finalName });
          }
          const blobId = contentBlobId(createHash('sha256').update(att.data).digest('hex'));
          await objects.putBlob({ vaultId, blobId, data: att.data });
          const attachment = {
            id: generateId(),
            vaultId,
            blobId,
            path: finalPath,
            name: finalName,
            size: att.data.length,
            mime: attachmentMimeForPath(finalName),
            created: now,
            modified: now,
          };
          await repo.insertAttachment({ vaultId, attachment });
          enqueueOcr(vaultId, attachment);
          attachmentsImported += 1;
        } catch {
          // ignore individual malformed attachment
        }
      }

      for (const n of parsed.notes) {
        const finalPath = uniquePortablePath(repo, vaultId, n.path);
        if (finalPath !== n.path) {
          renamed.push({ from: n.path, to: finalPath });
          renames.push({ oldPath: n.path, newPath: finalPath });
        }
        const noteId = generateId();
        const version = generateId();
        let content = n.data.toString('utf8');
        const noteDir = noteFolderOf(n.path);
        const attRenames = attRenamesByDir.get(noteDir);
        if (attRenames && !isLockedNote(content)) {
          for (const ar of attRenames) {
            const escFrom = ar.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const escEnc = encodeURIComponent(ar.from).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const toEnc = encodeURIComponent(ar.to).replace(/\(/g, '%28').replace(/\)/g, '%29');
            content = content.replace(new RegExp(`_attachments/(?:${escFrom}|${escEnc})`, 'g'), `_attachments/${toEnc}`);
          }
        }
        await objects.putVersion({ vaultId, noteId, version, content });
        const created = await repo.insertNote({ vaultId, noteId, path: finalPath, currentVersion: version, now, summary: 'imported' });
        syncNoteIndex(vaultId, created.note, content);
        importedNotes.push({ id: noteId, path: displayPathOf(finalPath) });
      }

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

      if (importedNotes.length > 0 || attachmentsImported > 0) {
        publishChange(userId, { kind: 'vault_imported', imported: importedNotes.length });
      }
      return {
        format: preview.format,
        imported: importedNotes.length,
        attachmentsImported,
        relinkedCount: preview.relinkedCount,
        unresolved: preview.unresolved,
        skipped: preview.skipped,
        renamed,
      };
    },

    // --- Tasks, To-Do & Web Push Reminders ---
    async getTasks({ userId, sessionKey = '' }) {
      const vaultId = await ensureVaultId(userId);
      const all = await loadAllReadableNotes(vaultId, sessionKey);
      const nowDate = new Date(readNow());
      const items = [];
      const counts = { overdue: 0, today: 0, upcoming: 0, openChecklists: 0, completed: 0 };

      for (const note of all) {
        if (note.locked && !note.unlocked) continue;
        const raw = String(note.content || '');
        const fm = parseFrontmatter(raw);
        const extras = parseNoteExtras(raw);
        const bodyLines = raw.split(/\r?\n/);
        const tasks = [];
        let inFence = false;
        let inFm = false;
        for (let i = 0; i < bodyLines.length; i += 1) {
          const line = bodyLines[i];
          if (i === 0 && line.trim() === '---') { inFm = true; continue; }
          if (inFm) { if (line.trim() === '---') inFm = false; continue; }
          if (/^```|^~~~/.test(line.trim())) { inFence = !inFence; continue; }
          if (inFence) continue;
          const m = /^[ \t]*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
          if (m) {
            const checked = m[1].toLowerCase() === 'x';
            tasks.push({ lineIndex: i, text: m[2].trim(), checked });
            if (checked) counts.completed += 1;
            else counts.openChecklists += 1;
          }
        }

        const hasDue = Boolean(fm.due);
        const isTodo = Boolean(extras.todo);
        if (!hasDue && !isTodo && tasks.length === 0) continue;

        const status = hasDue ? dueStatus(fm.due, nowDate) : 'none';
        if (!extras.todoCompleted) {
          if (status === 'overdue') counts.overdue += 1;
          else if (status === 'today') counts.today += 1;
          else if (status === 'soon' || status === 'later') counts.upcoming += 1;
        } else {
          counts.completed += 1;
        }
        const stem = note.path.split('/').pop().replace(/\.md$/i, '');
        items.push({
          id: note.id,
          path: displayPathOf(note.path),
          title: fm.title || stem,
          category: fm.category || '',
          tags: fm.tags || [],
          due: fm.due || '',
          dueStatus: status,
          todo: isTodo,
          todoCompleted: Boolean(extras.todoCompleted),
          tasks,
          updatedAt: new Date(note.updatedAt).toISOString(),
        });
      }

      const rank = { overdue: 0, today: 1, soon: 2, later: 3, none: 4 };
      items.sort((a, b) => {
        if (Boolean(a.todoCompleted) !== Boolean(b.todoCompleted)) return a.todoCompleted ? 1 : -1;
        if (rank[a.dueStatus] !== rank[b.dueStatus]) return rank[a.dueStatus] - rank[b.dueStatus];
        if (a.due && b.due && a.due !== b.due) return a.due.localeCompare(b.due);
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      return { items, counts };
    },

    async toggleTask({ userId, noteId, lineIndex, checked, todoCompleted, sessionKey = '' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
      const r = await readReadableContent(vaultId, record, sessionKey);
      if (r.locked && !r.unlocked) throw lockedError();

      let nextPlain = r.content;
      if (typeof todoCompleted === 'boolean') {
        const parsed = parseFrontmatter(nextPlain);
        nextPlain = upsertFrontmatter(nextPlain, {
          title: parsed.title,
          category: parsed.category,
          tags: parsed.tags,
          pinned: parsed.pinned,
          due: parsed.due || undefined,
          todo: true,
          todo_completed: todoCompleted,
        });
      } else if (Number.isInteger(lineIndex) && lineIndex >= 0) {
        const eol = nextPlain.includes('\r\n') ? '\r\n' : '\n';
        const lines = nextPlain.split(/\r?\n/);
        if (lineIndex >= lines.length) throw new CloudError(400, 'invalid_request', 'Task line index out of range');
        const m = /^([ \t]*[-*]\s+\[)([ xX])(\]\s+.*)$/.exec(lines[lineIndex]);
        if (!m) throw new CloudError(400, 'invalid_request', 'Line is not a checklist task');
        const nextMark = checked === undefined ? (m[2].toLowerCase() === 'x' ? ' ' : 'x') : (checked ? 'x' : ' ');
        lines[lineIndex] = `${m[1]}${nextMark}${m[3]}`;
        nextPlain = lines.join(eol);
      } else {
        throw new CloudError(400, 'invalid_request', 'Provide lineIndex or todoCompleted');
      }

      const stored = r.locked ? sealWithSession(nextPlain, r.lockSession) : nextPlain;
      const updated = await writeVersionedNote({ vaultId, noteId, baseVersion: record.currentVersion, storedContent: stored, now, summary: 'task_toggle' });
      publishChange(userId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      return { id: updated.id, version: updated.currentVersion };
    },

    getVapidPublicKey() {
      const keys = getOrCreateVapidKeys();
      return { publicKey: keys.publicKey };
    },

    subscribePush({ userId, subscription, userAgent = null }) {
      const now = readNow();
      return repo.upsertPushSubscription({
        id: generateId(),
        userId,
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        userAgent,
        now,
      });
    },

    unsubscribePush({ userId, endpoint }) {
      repo.deletePushSubscription?.({ userId, endpoint });
      return { removed: true };
    },

    async sendTestPush({ userId }) {
      const subs = repo.listPushSubscriptionsForUser?.(userId) || [];
      if (subs.length === 0) return { sent: 0, failed: 0 };
      const vapid = getOrCreateVapidKeys();
      let sent = 0;
      let failed = 0;
      for (const sub of subs) {
        try {
          const res = await sendWebPush({
            subscription: sub,
            payload: { title: 'Monos Cloud', body: 'Push notifications are active.', url: '/tasks' },
            vapid,
            nowMs: readNow(),
          });
          if (res.ok) sent += 1;
          else {
            failed += 1;
            if (res.gone) repo.deletePushSubscription?.({ endpoint: sub.endpoint });
          }
        } catch {
          failed += 1;
        }
      }
      return { sent, failed };
    },

    async checkDueReminders({ fetchImpl = globalThis.fetch } = {}) {
      if (stopped || typeof repo.listAllVaults !== 'function') return { notified: 0 };
      const nowMs = readNow();
      const now = new Date(nowMs);
      const vaults = repo.listAllVaults();
      let notified = 0;
      let vapid = null;

      const zonedToUtcMs = (dueStr, timeZone) => {
        const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(dueStr);
        if (hasTz) return new Date(dueStr).getTime();
        const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/.exec(dueStr);
        if (!m) return NaN;
        const y = Number(m[1]);
        const mo = Number(m[2]);
        const d = Number(m[3]);
        const h = m[4] !== undefined ? Number(m[4]) : 9;
        const mi = m[5] !== undefined ? Number(m[5]) : 0;
        const utcGuess = Date.UTC(y, mo - 1, d, h, mi, 0);
        try {
          const dtf = new Intl.DateTimeFormat('en-US', {
            timeZone: timeZone || 'UTC',
            hour12: false,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          });
          const parts = Object.fromEntries(dtf.formatToParts(new Date(utcGuess)).map((p) => [p.type, p.value]));
          const asUtc = Date.UTC(
            Number(parts.year),
            Number(parts.month) - 1,
            Number(parts.day),
            Number(parts.hour === '24' ? 0 : parts.hour),
            Number(parts.minute),
            Number(parts.second),
          );
          return utcGuess - (asUtc - utcGuess);
        } catch {
          return utcGuess;
        }
      };

      for (const v of vaults) {
        if (typeof authRepo?.isUserDisabled === 'function' && await authRepo.isUserDisabled(v.userId)) continue;
        await ensureVaultIndexed(v.id);
        const notes = hasIndex ? repo.listIndexedNotes({ vaultId: v.id }) : [];
        const prefs = repo.getPreferences?.({ vaultId: v.id }) || {};
        const tz = typeof prefs.timeZone === 'string' && prefs.timeZone ? prefs.timeZone : 'UTC';
        const subs = repo.listPushSubscriptionsForUser?.(v.userId) || [];
        for (const n of notes) {
          if (n.locked || n.todoCompleted || !n.due) continue;
          const triggerAt = zonedToUtcMs(n.due, tz);
          if (!Number.isFinite(triggerAt) || triggerAt > nowMs) continue;
          // Do not spam alerts for dates older than 30 days on first boot.
          if (nowMs - triggerAt > 30 * 24 * 60 * 60 * 1000) continue;
          if (repo.hasSentReminder?.({ vaultId: v.id, noteId: n.id, dueValue: n.due })) continue;

          repo.markReminderSent?.({ vaultId: v.id, noteId: n.id, dueValue: n.due, now: nowMs });
          publishChange(v.userId, { kind: 'due_reminder', noteId: n.id, path: displayPathOf(n.path), title: n.title, due: n.due });
          notified += 1;

          if (subs.length > 0) {
            if (!vapid) vapid = getOrCreateVapidKeys();
            const safeTitle = String(n.title || 'Reminder').slice(0, 120);
            const safeBody = `Due: ${String(n.due).replace('T', ' ').slice(0, 64)}`;
            for (const sub of subs) {
              try {
                const res = await sendWebPush({
                  subscription: sub,
                  payload: { title: safeTitle, body: safeBody, url: `/notes/${n.id}`, tag: `monos-due-${n.id}` },
                  vapid,
                  nowMs: now.getTime(),
                  fetchImpl,
                });
                if (res.gone) repo.deletePushSubscription?.({ endpoint: sub.endpoint });
              } catch { /* ignore push delivery failure */ }
            }
          }
        }
      }
      return { notified };
    },

    // --- Public Note Shares ---
    async getNoteShare({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const share = repo.findNoteShareByNoteId?.({ vaultId, noteId });
      if (!share || (share.expiresAt && share.expiresAt <= readNow())) return { shared: false };
      return {
        shared: true,
        token: share.token,
        url: `/s/${share.token}`,
        hasPassword: Boolean(share.hasPassword),
        lang: share.lang === 'en' ? 'en' : 'ru',
        expiresAt: share.expiresAt ? new Date(share.expiresAt).toISOString() : null,
      };
    },

    async createNoteShare({ userId, noteId, expiresInDays = null, password = null, lang = 'ru' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) throw noteNotFound();
      const raw = await readRawContent(vaultId, existing);
      if (isLockedNote(raw)) throw lockedError();
      const token = generateId().replace(/-/g, '') + generateId().replace(/-/g, '').slice(0, 8);
      const expiresAt = Number.isFinite(expiresInDays) && expiresInDays > 0
        ? now + Math.round(expiresInDays * 24 * 60 * 60 * 1000)
        : null;
      const passwordHash = password ? createShareCredentials(password) : null;
      const safeLang = lang === 'en' ? 'en' : 'ru';
      const saved = repo.upsertNoteShare({ token, vaultId, noteId, now, expiresAt, passwordHash, lang: safeLang });
      return {
        shared: true,
        token: saved.token,
        url: `/s/${saved.token}`,
        hasPassword: Boolean(saved.hasPassword),
        lang: saved.lang === 'en' ? 'en' : 'ru',
        expiresAt: saved.expiresAt ? new Date(saved.expiresAt).toISOString() : null,
      };
    },

    async deleteNoteShare({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      repo.deleteNoteShareByNoteId?.({ vaultId, noteId });
      return { shared: false };
    },

    // --- Shared Folders Between Users ---
    async listFolderShares({ userId }) {
      return {
        outgoing: repo.listOutgoingFolderShares?.(userId) || [],
        incoming: repo.listIncomingFolderShares?.(userId) || [],
      };
    },

    async createFolderShare({ userId, ownerEmail, folderPath, email, permission = 'read' }) {
      const now = readNow();
      const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
      if (!cleanFolder) throw new CloudError(400, 'invalid_path', 'Folder path is required');
      validatePortableFolderPath(cleanFolder);
      if (!authRepo || typeof authRepo.findUserByEmail !== 'function') {
        throw new CloudError(500, 'sharing_unavailable', 'Folder sharing is unavailable');
      }
      const targetEmail = String(email || '').trim().toLowerCase();
      const targetUser = await authRepo.findUserByEmail(targetEmail);
      if (!targetUser) {
        throw new CloudError(404, 'user_not_found', 'No verified user found with that email');
      }
      const targetDisabled = typeof authRepo.isUserDisabled === 'function'
        ? await authRepo.isUserDisabled(targetUser.id)
        : Boolean(targetUser.disabledAt);
      if (targetDisabled || !Number.isInteger(targetUser.verifiedAt)) {
        throw new CloudError(404, 'user_not_found', 'No verified user found with that email');
      }
      if (targetUser.id === userId) {
        throw new CloudError(400, 'invalid_request', 'Cannot share a folder with yourself');
      }
      const ownerVaultId = await ensureVaultId(userId);
      const safePermission = normalizeSharePermission(permission);
      const share = repo.upsertFolderShare({
        id: generateId(),
        ownerVaultId,
        ownerUserId: userId,
        ownerEmail: ownerEmail || '',
        folderPath: cleanFolder,
        targetUserId: targetUser.id,
        targetEmail: targetUser.email,
        permission: safePermission,
        now,
      });
      emitNotification({
        userId: targetUser.id,
        kind: 'folder_shared',
        actorEmail: ownerEmail || '',
        shareId: share.id,
        folderPath: cleanFolder,
        excerpt: safePermission,
        now,
      });
      publishChange(userId, { kind: 'shares_changed' });
      publishChange(targetUser.id, { kind: 'shares_changed' });
      return share;
    },

    async updateFolderShare({ userId, shareId, permission }) {
      const safePermission = normalizeSharePermission(permission);
      const updated = repo.updateFolderSharePermission?.({ shareId, ownerUserId: userId, permission: safePermission });
      if (!updated) throw new CloudError(404, 'not_found', 'Shared folder not found');
      publishChange(updated.ownerUserId, { kind: 'shares_changed' });
      publishChange(updated.targetUserId, { kind: 'shares_changed' });
      return updated;
    },

    async deleteFolderShare({ userId, shareId }) {
      const existing = repo.findFolderShareById?.(shareId);
      const ok = repo.deleteFolderShare?.({ shareId, userId });
      if (!ok) throw new CloudError(404, 'not_found', 'Shared folder not found');
      if (existing) {
        publishChange(existing.ownerUserId, { kind: 'shares_changed' });
        publishChange(existing.targetUserId, { kind: 'shares_changed' });
      }
      return { deleted: true };
    },

    // --- Shared Individual Notes Between Users ---
    async listNoteCollaborators({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      const rec = await repo.findNote({ vaultId, noteId });
      if (!rec) throw noteNotFound();
      const collaborators = repo.listNoteUserSharesForNote?.({ ownerVaultId: vaultId, noteId: rec.id }) || [];
      return { collaborators };
    },

    async createNoteCollaborator({ userId, ownerEmail, noteId, email, permission = 'read' }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const rec = await repo.findNote({ vaultId, noteId });
      if (!rec) throw noteNotFound();
      const raw = await readRawContent(vaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      if (!authRepo || typeof authRepo.findUserByEmail !== 'function') {
        throw new CloudError(500, 'sharing_unavailable', 'Note sharing is unavailable');
      }
      const targetEmail = String(email || '').trim().toLowerCase();
      const targetUser = await authRepo.findUserByEmail(targetEmail);
      if (!targetUser) {
        throw new CloudError(404, 'user_not_found', 'No verified user found with that email');
      }
      const targetDisabled = typeof authRepo.isUserDisabled === 'function'
        ? await authRepo.isUserDisabled(targetUser.id)
        : Boolean(targetUser.disabledAt);
      if (targetDisabled || !Number.isInteger(targetUser.verifiedAt)) {
        throw new CloudError(404, 'user_not_found', 'No verified user found with that email');
      }
      if (targetUser.id === userId) {
        throw new CloudError(400, 'invalid_request', 'Cannot share a note with yourself');
      }
      const safePermission = normalizeSharePermission(permission);
      const noteTitle = parseFrontmatter(raw).title || rec.path.split('/').pop().replace(/\.md$/i, '');
      const share = repo.upsertNoteUserShare({
        id: generateId(),
        ownerVaultId: vaultId,
        ownerUserId: userId,
        ownerEmail: ownerEmail || '',
        noteId: rec.id,
        targetUserId: targetUser.id,
        targetEmail: targetUser.email,
        permission: safePermission,
        now,
      });
      emitNotification({
        userId: targetUser.id,
        kind: 'note_shared',
        actorEmail: ownerEmail || '',
        noteId: rec.id,
        noteTitle,
        noteShareId: share.id,
        excerpt: safePermission,
        now,
      });
      publishChange(userId, { kind: 'shares_changed' });
      publishChange(targetUser.id, { kind: 'shares_changed' });
      return { ...share, noteTitle, notePath: displayPathOf(rec.path) };
    },

    async updateNoteCollaborator({ userId, noteId, shareId, permission }) {
      const vaultId = await ensureVaultId(userId);
      const existing = repo.findNoteUserShareById?.(shareId);
      if (!existing || existing.ownerVaultId !== vaultId || existing.noteId !== noteId) {
        throw new CloudError(404, 'not_found', 'Shared note access not found');
      }
      const safePermission = normalizeSharePermission(permission);
      const updated = repo.updateNoteUserSharePermission?.({ shareId, ownerUserId: userId, permission: safePermission });
      if (!updated) throw new CloudError(404, 'not_found', 'Shared note access not found');
      publishChange(updated.ownerUserId, { kind: 'shares_changed' });
      publishChange(updated.targetUserId, { kind: 'shares_changed' });
      return updated;
    },

    async deleteNoteCollaborator({ userId, noteId, shareId }) {
      const vaultId = await ensureVaultId(userId);
      const existing = repo.findNoteUserShareById?.(shareId);
      if (!existing || existing.ownerVaultId !== vaultId || existing.noteId !== noteId) {
        throw new CloudError(404, 'not_found', 'Shared note access not found');
      }
      const ok = repo.deleteNoteUserShare?.({ shareId, userId });
      if (!ok) throw new CloudError(404, 'not_found', 'Shared note access not found');
      publishChange(existing.ownerUserId, { kind: 'shares_changed' });
      publishChange(existing.targetUserId, { kind: 'shares_changed' });
      return { deleted: true };
    },

    async deleteNoteUserShare({ userId, shareId }) {
      const existing = repo.findNoteUserShareById?.(shareId);
      const ok = repo.deleteNoteUserShare?.({ shareId, userId });
      if (!ok) throw new CloudError(404, 'not_found', 'Shared note access not found');
      if (existing) {
        publishChange(existing.ownerUserId, { kind: 'shares_changed' });
        publishChange(existing.targetUserId, { kind: 'shares_changed' });
      }
      return { deleted: true };
    },

    async listNoteUserShares({ userId }) {
      const enrich = async (list, { hideLocked = false } = {}) => {
        const out = [];
        for (const s of list) {
          const rec = await repo.findNote({ vaultId: s.ownerVaultId, noteId: s.noteId });
          if (!rec) continue;
          const raw = await readRawContent(s.ownerVaultId, rec);
          if (hideLocked && isLockedNote(raw)) continue;
          const title = isLockedNote(raw)
            ? rec.path.split('/').pop().replace(/\.md$/i, '')
            : (parseFrontmatter(raw).title || rec.path.split('/').pop().replace(/\.md$/i, ''));
          out.push({
            ...s,
            noteTitle: title,
            notePath: displayPathOf(rec.path),
          });
        }
        return out;
      };
      const [outgoing, incoming] = await Promise.all([
        enrich(repo.listOutgoingNoteUserShares?.(userId) || []),
        enrich(repo.listIncomingNoteUserShares?.(userId) || [], { hideLocked: true }),
      ]);
      return { outgoing, incoming };
    },

    async readSharedNote({ userId, noteShareId }) {
      const share = repo.findNoteUserShareById?.(noteShareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared note not found');
      }
      const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId: share.noteId });
      if (!rec) throw noteNotFound();
      const raw = await readRawContent(share.ownerVaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      const note = presentNoteDetail(rec, raw);
      note.openCommentsCount = repo.countOpenNoteComments?.({ vaultId: share.ownerVaultId, noteId: rec.id }) || 0;
      return {
        share: {
          ...share,
          noteTitle: note.name,
          notePath: note.path,
        },
        note,
      };
    },

    async updateSharedNote({ userId, noteShareId, content, baseVersion }) {
      const now = readNow();
      const share = repo.findNoteUserShareById?.(noteShareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared note not found');
      }
      if (share.ownerUserId !== userId && share.permission !== 'write') {
        throw new CloudError(403, 'forbidden', 'This shared note does not allow editing');
      }
      const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId: share.noteId });
      if (!rec) throw noteNotFound();
      const raw = await readRawContent(share.ownerVaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      if (isLockedNote(content)) {
        throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      }
      const updated = await writeVersionedNote({
        vaultId: share.ownerVaultId,
        noteId: rec.id,
        baseVersion,
        storedContent: content,
        now,
        summary: 'shared_edited',
      });
      const participants = resolveParticipantRecipients({
        ownerVaultId: share.ownerVaultId,
        ownerUserId: share.ownerUserId,
        noteId: updated.id,
        notePath: updated.path,
      });
      for (const recipientId of participants.keys()) {
        publishChange(recipientId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      }
      return { note: presentNoteDetail(updated, content) };
    },

    async getSharedNoteAttachmentBlob({ userId, noteShareId, attachmentPath }) {
      const share = repo.findNoteUserShareById?.(noteShareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared note not found');
      }
      const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId: share.noteId });
      if (!rec) throw noteNotFound();
      const raw = await readRawContent(share.ownerVaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      const clean = stripNotesPrefix(String(attachmentPath || ''));
      validateAttachmentPath(clean);
      const noteDir = rec.path.includes('/') ? rec.path.slice(0, rec.path.lastIndexOf('/')) : '';
      const expectedPrefix = noteDir ? `${noteDir}/_attachments/` : '_attachments/';
      if (!clean.startsWith(expectedPrefix)) {
        throw new CloudError(404, 'not_found', 'Attachment not found');
      }
      const item = await repo.findAttachmentByPath({ vaultId: share.ownerVaultId, path: clean });
      if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
      const referenced = extractAttachmentRefs(raw);
      const tracked = repo.getVaultKv?.({ vaultId: share.ownerVaultId, key: `shared_note_atts:${rec.id}` }) || [];
      if (!referenced.has(item.name) && !(Array.isArray(tracked) && tracked.includes(item.name))) {
        throw new CloudError(404, 'not_found', 'Attachment not found');
      }
      const data = await objects.getBlob({ vaultId: share.ownerVaultId, blobId: item.blobId });
      if (!data) throw new CloudError(404, 'not_found', 'Attachment data not found');
      return { item, data };
    },

    async uploadSharedNoteAttachment({ userId, noteShareId, name, data, tempPath, size, sha256 }) {
      const share = repo.findNoteUserShareById?.(noteShareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared note not found');
      }
      if (share.ownerUserId !== userId && share.permission !== 'write') {
        throw new CloudError(403, 'forbidden', 'This shared note does not allow uploads');
      }
      const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId: share.noteId });
      if (!rec) throw noteNotFound();
      const uploaded = await this.uploadAttachment({
        userId: share.ownerUserId,
        noteId: rec.id,
        name,
        data,
        tempPath,
        size,
        sha256,
      });
      if (uploaded?.name) {
        const key = `shared_note_atts:${rec.id}`;
        const prev = repo.getVaultKv?.({ vaultId: share.ownerVaultId, key });
        const next = [...new Set([...(Array.isArray(prev) ? prev : []), uploaded.name])].slice(-500);
        repo.setVaultKv?.({ vaultId: share.ownerVaultId, key, value: next });
      }
      return uploaded;
    },

    async listSharedFolderNotes({ userId, shareId }) {
      const share = repo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      const prefix = `${share.folderPath}/`;
      const records = (await repo.listAllNotes({ vaultId: share.ownerVaultId }))
        .filter((r) => r.path.startsWith(prefix))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const notes = [];
      for (const rec of records) {
        const raw = await readRawContent(share.ownerVaultId, rec);
        if (isLockedNote(raw)) continue;
        notes.push(presentNoteSummary(rec, raw));
      }
      return { share, notes };
    },

    async readSharedFolderNote({ userId, shareId, noteId }) {
      const share = repo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId });
      if (!rec || !rec.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
      const raw = await readRawContent(share.ownerVaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      const note = presentNoteDetail(rec, raw);
      note.openCommentsCount = repo.countOpenNoteComments?.({ vaultId: share.ownerVaultId, noteId: rec.id }) || 0;
      return { share, note };
    },

    async updateSharedFolderNote({ userId, shareId, noteId, content, baseVersion }) {
      const now = readNow();
      const share = repo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      if (share.ownerUserId !== userId && share.permission !== 'write') {
        throw new CloudError(403, 'forbidden', 'This shared folder is read-only');
      }
      const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId });
      if (!rec || !rec.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
      const raw = await readRawContent(share.ownerVaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      if (isLockedNote(content)) {
        throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      }
      const updated = await writeVersionedNote({ vaultId: share.ownerVaultId, noteId, baseVersion, storedContent: content, now, summary: 'shared_edited' });
      const covering = repo.listFolderSharesCoveringPath?.({ ownerVaultId: share.ownerVaultId, notePath: updated.path }) || [];
      const recipients = new Set([share.ownerUserId, ...covering.map((s) => s.targetUserId)]);
      for (const recipientId of recipients) {
        publishChange(recipientId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      }
      return { note: presentNoteDetail(updated, content) };
    },

    // --- Real-Time Collaboration Helpers ---
    async readCollabBootstrap({ vaultId, noteId }) {
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
      const raw = await readRawContent(vaultId, record);
      if (isLockedNote(raw)) throw lockedError();
      const fm = parseFrontmatter(raw);
      return {
        version: record.currentVersion,
        path: displayPathOf(record.path),
        title: fm.title || record.path.split('/').pop().replace(/\.md$/i, ''),
        body: splitFrontmatter(raw).body,
        raw,
      };
    },

    async saveCollabNoteTitle({ vaultId, noteId, userId, title }) {
      const cleanTitle = String(title || '').replace(/[\r\n]/g, ' ').trim().slice(0, 200);
      if (!cleanTitle) return null;
      const now = readNow();
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
      const raw = await readRawContent(vaultId, record);
      if (isLockedNote(raw)) throw lockedError();
      const fm = parseFrontmatter(raw);
      if (fm.title === cleanTitle) {
        return { title: cleanTitle, version: record.currentVersion, updatedAt: record.updatedAt, unchanged: true };
      }
      const nextFull = upsertFrontmatter(raw, { ...fm, title: cleanTitle });
      const updated = await writeVersionedNote({
        vaultId,
        noteId,
        baseVersion: record.currentVersion,
        storedContent: nextFull,
        now,
        summary: 'collab_title',
      });
      const covering = repo.listFolderSharesCoveringPath?.({ ownerVaultId: vaultId, notePath: updated.path }) || [];
      const direct = repo.listNoteUserSharesForNote?.({ ownerVaultId: vaultId, noteId: updated.id }) || [];
      const ownerId = covering[0]?.ownerUserId || direct[0]?.ownerUserId || userId;
      const recipients = new Set([ownerId, userId, ...covering.map((s) => s.targetUserId), ...direct.map((s) => s.targetUserId)]);
      for (const recipientId of recipients) {
        publishChange(recipientId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      }
      return { title: cleanTitle, version: updated.currentVersion, updatedAt: updated.updatedAt };
    },

    async saveCollabNoteBody({ vaultId, noteId, userId, body }) {
      const now = readNow();
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) throw noteNotFound();
      const raw = await readRawContent(vaultId, record);
      if (isLockedNote(raw)) throw lockedError();
      const nextBody = String(body ?? '');
      if (isLockedNote(nextBody)) {
        throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      }
      const nextFull = replaceFrontmatterBody(raw, nextBody);
      if (nextFull === raw) return null;
      const updated = await writeVersionedNote({
        vaultId,
        noteId,
        baseVersion: record.currentVersion,
        storedContent: nextFull,
        now,
        summary: 'collab_edited',
      });
      const covering = repo.listFolderSharesCoveringPath?.({ ownerVaultId: vaultId, notePath: updated.path }) || [];
      const direct = repo.listNoteUserSharesForNote?.({ ownerVaultId: vaultId, noteId: updated.id }) || [];
      const ownerId = covering[0]?.ownerUserId || direct[0]?.ownerUserId || userId;
      const recipients = new Set([ownerId, userId, ...covering.map((s) => s.targetUserId), ...direct.map((s) => s.targetUserId)]);
      for (const recipientId of recipients) {
        publishChange(recipientId, { kind: 'note_updated', noteId: updated.id, path: displayPathOf(updated.path), version: updated.currentVersion });
      }
      return { version: updated.currentVersion, updatedAt: updated.updatedAt };
    },

    // --- Shared Folder Note Creation & Attachments ---
    async createSharedFolderNote({ userId, shareId, title, content = '' }) {
      const now = readNow();
      const share = repo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      if (share.ownerUserId !== userId && share.permission !== 'write') {
        throw new CloudError(403, 'forbidden', 'This shared folder is read-only');
      }
      const rawTitle = String(title || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!rawTitle) throw new CloudError(400, 'invalid_request', 'Note title is required');
      const portablePath = `${share.folderPath}/${rawTitle}.md`;
      validatePortableNotePath(portablePath);
      const body = String(content || '');
      if (isLockedNote(body)) {
        throw new CloudError(400, 'invalid_request', 'Collaborators cannot lock or encrypt a shared note');
      }
      const fullContent = body.startsWith('---') ? body : `---\ntitle: ${JSON.stringify(rawTitle)}\ncategory: ${JSON.stringify(share.folderPath)}\n---\n\n${body}\n`;
      const created = await this.createNote({ userId: share.ownerUserId, path: portablePath, content: fullContent });
      const covering = repo.listFolderSharesCoveringPath?.({ ownerVaultId: share.ownerVaultId, notePath: portablePath }) || [];
      for (const recipientId of new Set([share.ownerUserId, ...covering.map((s) => s.targetUserId)])) {
        publishChange(recipientId, { kind: 'note_created', noteId: created.id, path: displayPathOf(created.path) });
      }
      return { note: created };
    },

    async getSharedFolderAttachmentBlob({ userId, shareId, attachmentPath }) {
      const share = repo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      const clean = stripNotesPrefix(String(attachmentPath || ''));
      validateAttachmentPath(clean);
      if (!clean.startsWith(`${share.folderPath}/`)) {
        throw new CloudError(404, 'not_found', 'Attachment not found');
      }
      const item = await repo.findAttachmentByPath({ vaultId: share.ownerVaultId, path: clean });
      if (!item) throw new CloudError(404, 'not_found', 'Attachment not found');
      const data = await objects.getBlob({ vaultId: share.ownerVaultId, blobId: item.blobId });
      if (!data) throw new CloudError(404, 'not_found', 'Attachment data not found');
      return { item, data };
    },

    async uploadSharedFolderAttachment({ userId, shareId, noteId, name, data, tempPath, size, sha256 }) {
      const share = repo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      if (share.ownerUserId !== userId && share.permission !== 'write') {
        throw new CloudError(403, 'forbidden', 'This shared folder is read-only');
      }
      let scopedNoteId;
      let scopedFolder = share.folderPath;
      if (noteId) {
        const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId });
        if (!rec || !rec.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
        scopedNoteId = rec.id;
        scopedFolder = undefined;
      }
      return this.uploadAttachment({
        userId: share.ownerUserId,
        noteId: scopedNoteId,
        folder: scopedFolder,
        name,
        data,
        tempPath,
        size,
        sha256,
      });
    },

    // --- Notifications (Inbox) ---
    async listNotifications({ userId, unreadOnly = false, limit = 50 }) {
      const notifications = repo.listNotifications?.({ userId, unreadOnly: Boolean(unreadOnly), limit }) || [];
      const unreadCount = repo.countUnreadNotifications?.(userId) || 0;
      return { notifications, unreadCount };
    },

    async markNotificationRead({ userId, notificationId }) {
      const now = readNow();
      const notification = repo.markNotificationRead?.({ userId, notificationId, now });
      if (!notification) throw new CloudError(404, 'not_found', 'Notification not found');
      const unreadCount = repo.countUnreadNotifications?.(userId) || 0;
      publishChange(userId, { kind: 'notifications_changed', notificationId });
      return { notification, unreadCount };
    },

    async markAllNotificationsRead({ userId }) {
      const now = readNow();
      const updated = repo.markAllNotificationsRead?.({ userId, now }) || 0;
      publishChange(userId, { kind: 'notifications_changed' });
      return { updated, unreadCount: 0 };
    },

    // --- Threaded Note Comments & @mentions ---
    async listComments({ userId, noteId, shareId = '', noteShareId = '' }) {
      const access = await (async () => {
        if (noteShareId) {
          const share = repo.findNoteUserShareById?.(noteShareId);
          if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
            throw new CloudError(404, 'not_found', 'Shared note not found');
          }
          const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId: share.noteId });
          if (!rec) throw noteNotFound();
          const raw = await readRawContent(share.ownerVaultId, rec);
          if (isLockedNote(raw)) throw lockedError();
          const participants = resolveParticipantRecipients({
            ownerVaultId: share.ownerVaultId,
            ownerUserId: share.ownerUserId,
            ownerEmail: share.ownerEmail,
            noteId: rec.id,
            notePath: rec.path,
          });
          return {
            vaultId: share.ownerVaultId,
            ownerUserId: share.ownerUserId,
            record: rec,
            collaborators: [...participants.values()],
            canWrite: share.ownerUserId === userId || canCommentPermission(share.permission),
          };
        }
        if (shareId) {
          const share = repo.findFolderShareById?.(shareId);
          if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
            throw new CloudError(404, 'not_found', 'Shared folder not found');
          }
          const rec = await repo.findNote({ vaultId: share.ownerVaultId, noteId });
          if (!rec || !rec.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
          const raw = await readRawContent(share.ownerVaultId, rec);
          if (isLockedNote(raw)) throw lockedError();
          const participants = resolveParticipantRecipients({
            ownerVaultId: share.ownerVaultId,
            ownerUserId: share.ownerUserId,
            ownerEmail: share.ownerEmail,
            noteId: rec.id,
            notePath: rec.path,
          });
          return {
            vaultId: share.ownerVaultId,
            ownerUserId: share.ownerUserId,
            record: rec,
            collaborators: [...participants.values()],
            canWrite: share.ownerUserId === userId || canCommentPermission(share.permission),
          };
        }
        const vaultId = await ensureVaultId(userId);
        const rec = await repo.findNote({ vaultId, noteId });
        if (!rec) throw noteNotFound();
        const raw = await readRawContent(vaultId, rec);
        if (isLockedNote(raw)) throw lockedError();
        const ownerUser = typeof authRepo?.findUserById === 'function' ? await authRepo.findUserById(userId) : null;
        const participants = resolveParticipantRecipients({
          ownerVaultId: vaultId,
          ownerUserId: userId,
          ownerEmail: ownerUser?.email || '',
          noteId: rec.id,
          notePath: rec.path,
        });
        return { vaultId, ownerUserId: userId, record: rec, collaborators: [...participants.values()], canWrite: true };
      })();
      const uniqueCollaborators = [];
      const seen = new Set();
      for (const c of access.collaborators) {
        if (!c?.userId || !c?.email || seen.has(c.userId)) continue;
        seen.add(c.userId);
        uniqueCollaborators.push({ userId: c.userId, email: c.email });
      }
      const comments = repo.listNoteComments?.({ vaultId: access.vaultId, noteId: access.record.id }) || [];
      return { comments, collaborators: uniqueCollaborators, canWrite: access.canWrite };
    },

    async createComment({ userId, authorEmail, noteId, shareId = '', noteShareId = '', body, quote = '', parentId = null }) {
      const cleanBody = String(body || '').trim();
      if (!cleanBody) throw new CloudError(400, 'invalid_request', 'Comment text is required');
      if (cleanBody.length > 4000) throw new CloudError(400, 'invalid_request', 'Comment is too long');
      const cleanQuote = String(quote || '').trim().slice(0, 500);
      const now = readNow();
      let vaultId;
      let ownerUserId;
      let ownerEmail = '';
      let rec;
      if (noteShareId) {
        const share = repo.findNoteUserShareById?.(noteShareId);
        if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
          throw new CloudError(404, 'not_found', 'Shared note not found');
        }
        if (share.ownerUserId !== userId && !canCommentPermission(share.permission)) {
          throw new CloudError(403, 'forbidden', 'This shared note is read-only');
        }
        vaultId = share.ownerVaultId;
        ownerUserId = share.ownerUserId;
        ownerEmail = share.ownerEmail || '';
        rec = await repo.findNote({ vaultId, noteId: share.noteId });
        if (!rec) throw noteNotFound();
      } else if (shareId) {
        const share = repo.findFolderShareById?.(shareId);
        if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
          throw new CloudError(404, 'not_found', 'Shared folder not found');
        }
        if (share.ownerUserId !== userId && !canCommentPermission(share.permission)) {
          throw new CloudError(403, 'forbidden', 'This shared folder is read-only');
        }
        vaultId = share.ownerVaultId;
        ownerUserId = share.ownerUserId;
        ownerEmail = share.ownerEmail || '';
        rec = await repo.findNote({ vaultId, noteId });
        if (!rec || !rec.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
      } else {
        vaultId = await ensureVaultId(userId);
        ownerUserId = userId;
        ownerEmail = authorEmail || '';
        rec = await repo.findNote({ vaultId, noteId });
        if (!rec) throw noteNotFound();
      }
      const raw = await readRawContent(vaultId, rec);
      if (isLockedNote(raw)) throw lockedError();
      let normalizedParent = null;
      let parentComment = null;
      if (parentId) {
        const parent = repo.findNoteCommentById?.({ vaultId, commentId: parentId });
        if (!parent || parent.noteId !== rec.id || parent.parentId) {
          throw new CloudError(400, 'invalid_request', 'Invalid parent comment');
        }
        normalizedParent = parent.id;
        parentComment = parent;
      }
      const comment = repo.createNoteComment({
        id: generateId(),
        vaultId,
        noteId: rec.id,
        parentId: normalizedParent,
        authorUserId: userId,
        authorEmail: String(authorEmail || ''),
        quote: normalizedParent ? '' : cleanQuote,
        body: cleanBody,
        now,
      });
      const participants = resolveParticipantRecipients({
        ownerVaultId: vaultId,
        ownerUserId,
        ownerEmail,
        noteId: rec.id,
        notePath: rec.path,
      });
      try { onCommentsChanged?.(vaultId, rec.id); } catch { /* ignore */ }
      for (const participantId of participants.keys()) {
        publishChange(participantId, { kind: 'comments_changed', noteId: rec.id, path: displayPathOf(rec.path) });
      }
      const excerpt = cleanBody.slice(0, 140);
      const noteTitle = parseFrontmatter(raw).title || rec.path.split('/').pop().replace(/\.md$/i, '');
      const notifiedIds = new Set([userId]);
      // Notify @mentioned collaborators via Inbox, SSE, and best-effort Web Push.
      const mentionedEmails = new Set(
        [...cleanBody.matchAll(/@([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1].toLowerCase()),
      );
      if (mentionedEmails.size > 0) {
        let vapid = null;
        for (const [targetId, targetMeta] of participants.entries()) {
          if (notifiedIds.has(targetId)) continue;
          if (!mentionedEmails.has(String(targetMeta.email || '').toLowerCase())) continue;
          notifiedIds.add(targetId);
          const targetShareId = targetId === ownerUserId ? null : (targetMeta.shareId || null);
          const targetNoteShareId = targetId === ownerUserId ? null : (targetMeta.noteShareId || null);
          emitNotification({
            userId: targetId,
            kind: 'mention',
            actorEmail: String(authorEmail || ''),
            noteId: rec.id,
            noteTitle,
            shareId: targetShareId,
            noteShareId: targetNoteShareId,
            excerpt,
            now,
          });
          publishChange(targetId, {
            kind: 'mention',
            noteId: rec.id,
            notePath: displayPathOf(rec.path),
            noteTitle,
            shareId: targetShareId || '',
            noteShareId: targetNoteShareId || '',
            authorEmail: String(authorEmail || ''),
            excerpt,
          });
          const subs = repo.listPushSubscriptions?.(targetId) || [];
          if (subs.length > 0) {
            if (!vapid) vapid = getOrCreateVapidKeys();
            const targetUrl = targetNoteShareId
              ? `/shared/note/${targetNoteShareId}?comments=1`
              : targetShareId
                ? `/shared/${targetShareId}/${rec.id}?comments=1`
                : `/notes/${rec.id}?comments=1`;
            for (const sub of subs) {
              sendWebPush({
                subscription: sub,
                payload: {
                  title: `${String(authorEmail || 'Someone')} mentioned you`,
                  body: excerpt.slice(0, 120),
                  url: targetUrl,
                  tag: `monos-mention-${comment.id}`,
                },
                vapid,
                nowMs: now,
              }).catch(() => {});
            }
          }
        }
      }
      // Notify thread participants (reply) or note owner (new root comment).
      const replyTargets = new Set();
      if (parentComment) {
        replyTargets.add(parentComment.authorUserId);
        const allComments = repo.listNoteComments?.({ vaultId, noteId: rec.id }) || [];
        for (const c of allComments) {
          if (c.parentId === parentComment.id) replyTargets.add(c.authorUserId);
        }
      } else if (ownerUserId) {
        replyTargets.add(ownerUserId);
      }
      for (const targetId of replyTargets) {
        if (notifiedIds.has(targetId)) continue;
        const targetMeta = participants.get(targetId);
        if (!targetMeta) continue;
        notifiedIds.add(targetId);
        emitNotification({
          userId: targetId,
          kind: 'comment_reply',
          actorEmail: String(authorEmail || ''),
          noteId: rec.id,
          noteTitle,
          shareId: targetId === ownerUserId ? null : (targetMeta.shareId || null),
          noteShareId: targetId === ownerUserId ? null : (targetMeta.noteShareId || null),
          excerpt,
          now,
        });
      }
      return { comment };
    },

    async updateComment({ userId, actorEmail, noteId, shareId = '', noteShareId = '', commentId, body, resolved }) {
      const now = readNow();
      let vaultId;
      let ownerUserId;
      let canWrite = true;
      let rec;
      if (noteShareId) {
        const share = repo.findNoteUserShareById?.(noteShareId);
        if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
          throw new CloudError(404, 'not_found', 'Shared note not found');
        }
        vaultId = share.ownerVaultId;
        ownerUserId = share.ownerUserId;
        canWrite = share.ownerUserId === userId || canCommentPermission(share.permission);
        rec = await repo.findNote({ vaultId, noteId: share.noteId });
        if (!rec) throw noteNotFound();
      } else if (shareId) {
        const share = repo.findFolderShareById?.(shareId);
        if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
          throw new CloudError(404, 'not_found', 'Shared folder not found');
        }
        vaultId = share.ownerVaultId;
        ownerUserId = share.ownerUserId;
        canWrite = share.ownerUserId === userId || canCommentPermission(share.permission);
        rec = await repo.findNote({ vaultId, noteId });
        if (!rec || !rec.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
      } else {
        vaultId = await ensureVaultId(userId);
        ownerUserId = userId;
        rec = await repo.findNote({ vaultId, noteId });
        if (!rec) throw noteNotFound();
      }
      const existing = repo.findNoteCommentById?.({ vaultId, commentId });
      if (!existing || existing.noteId !== rec.id) {
        throw new CloudError(404, 'not_found', 'Comment not found');
      }
      const patch = {};
      if (body !== undefined) {
        if (existing.authorUserId !== userId) {
          throw new CloudError(403, 'forbidden', 'Only the author can edit this comment');
        }
        const cleanBody = String(body || '').trim();
        if (!cleanBody || cleanBody.length > 4000) {
          throw new CloudError(400, 'invalid_request', 'Invalid comment text');
        }
        patch.body = cleanBody;
      }
      if (resolved !== undefined) {
        if (!canWrite && existing.authorUserId !== userId && ownerUserId !== userId) {
          throw new CloudError(403, 'forbidden', 'Forbidden');
        }
        patch.resolvedAt = resolved ? now : null;
        patch.resolvedBy = resolved ? String(actorEmail || '') : null;
      }
      const updated = repo.updateNoteComment({ vaultId, commentId, ...patch, now });
      try { onCommentsChanged?.(vaultId, rec.id); } catch { /* ignore */ }
      const participants = resolveParticipantRecipients({ ownerVaultId: vaultId, ownerUserId, noteId: rec.id, notePath: rec.path });
      for (const participantId of participants.keys()) {
        publishChange(participantId, { kind: 'comments_changed', noteId: rec.id, path: displayPathOf(rec.path) });
      }
      return { comment: updated };
    },

    async deleteComment({ userId, noteId, shareId = '', noteShareId = '', commentId }) {
      let vaultId;
      let ownerUserId;
      let rec;
      if (noteShareId) {
        const share = repo.findNoteUserShareById?.(noteShareId);
        if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
          throw new CloudError(404, 'not_found', 'Shared note not found');
        }
        vaultId = share.ownerVaultId;
        ownerUserId = share.ownerUserId;
        rec = await repo.findNote({ vaultId, noteId: share.noteId });
        if (!rec) throw noteNotFound();
      } else if (shareId) {
        const share = repo.findFolderShareById?.(shareId);
        if (!share || (share.targetUserId !== userId && share.ownerUserId !== userId)) {
          throw new CloudError(404, 'not_found', 'Shared folder not found');
        }
        vaultId = share.ownerVaultId;
        ownerUserId = share.ownerUserId;
        rec = await repo.findNote({ vaultId, noteId });
        if (!rec || !rec.path.startsWith(`${share.folderPath}/`)) throw noteNotFound();
      } else {
        vaultId = await ensureVaultId(userId);
        ownerUserId = userId;
        rec = await repo.findNote({ vaultId, noteId });
        if (!rec) throw noteNotFound();
      }
      const existing = repo.findNoteCommentById?.({ vaultId, commentId });
      if (!existing || existing.noteId !== rec.id) {
        throw new CloudError(404, 'not_found', 'Comment not found');
      }
      if (existing.authorUserId !== userId && ownerUserId !== userId) {
        throw new CloudError(403, 'forbidden', 'Only the author or owner can delete this comment');
      }
      repo.deleteNoteComment({ vaultId, commentId });
      try { onCommentsChanged?.(vaultId, rec.id); } catch { /* ignore */ }
      const participants = resolveParticipantRecipients({ ownerVaultId: vaultId, ownerUserId, noteId: rec.id, notePath: rec.path });
      for (const participantId of participants.keys()) {
        publishChange(participantId, { kind: 'comments_changed', noteId: rec.id, path: displayPathOf(rec.path) });
      }
      return { deleted: true };
    },

    // --- Public Folder Mini-Sites ---
    async listPublicFolderShares({ userId }) {
      const vaultId = await ensureVaultId(userId);
      const list = repo.listFolderPublicShares?.(vaultId) || [];
      return {
        shares: list.map((s) => ({
          shared: true,
          token: s.token,
          url: `/s/f/${s.token}`,
          folderPath: s.folderPath,
          title: s.title || s.folderPath.split('/').pop() || s.folderPath,
          allowCopy: Boolean(s.allowCopy),
          hasPassword: Boolean(s.hasPassword),
          lang: s.lang === 'en' ? 'en' : 'ru',
          customDomain: s.customDomain || null,
          expiresAt: s.expiresAt ? new Date(s.expiresAt).toISOString() : null,
        })),
      };
    },

    async createPublicFolderShare({
      userId,
      folderPath,
      title = '',
      password = null,
      expiresInDays = null,
      allowCopy = true,
      lang = 'ru',
      customDomain = null,
    }) {
      const now = readNow();
      const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
      if (!cleanFolder) throw new CloudError(400, 'invalid_path', 'Folder path is required');
      validatePortableFolderPath(cleanFolder);
      const vaultId = await ensureVaultId(userId);
      const normalizedDomain = normalizeCustomDomain(customDomain, reservedHostSet);
      if (normalizedDomain) {
        const occupied = repo.findFolderPublicShareByDomain?.(normalizedDomain);
        if (occupied && !(occupied.vaultId === vaultId && occupied.folderPath === cleanFolder)) {
          throw new CloudError(409, 'domain_in_use', 'This custom domain is already bound to another section');
        }
      }
      const token = generateId().replace(/-/g, '') + generateId().replace(/-/g, '').slice(0, 8);
      const expiresAt = Number.isFinite(expiresInDays) && expiresInDays > 0
        ? now + Math.round(expiresInDays * 24 * 60 * 60 * 1000)
        : null;
      const passwordHash = password ? createShareCredentials(password) : null;
      const cleanTitle = String(title || '').trim().slice(0, 120);
      const safeLang = lang === 'en' ? 'en' : 'ru';
      const saved = repo.upsertFolderPublicShare({
        token,
        vaultId,
        folderPath: cleanFolder,
        title: cleanTitle,
        allowCopy: Boolean(allowCopy),
        now,
        expiresAt,
        passwordHash,
        lang: safeLang,
        customDomain: normalizedDomain,
      });
      return {
        shared: true,
        token: saved.token,
        url: `/s/f/${saved.token}`,
        folderPath: saved.folderPath,
        title: saved.title || saved.folderPath.split('/').pop() || saved.folderPath,
        allowCopy: Boolean(saved.allowCopy),
        hasPassword: Boolean(saved.hasPassword),
        lang: saved.lang === 'en' ? 'en' : 'ru',
        customDomain: saved.customDomain || null,
        expiresAt: saved.expiresAt ? new Date(saved.expiresAt).toISOString() : null,
      };
    },

    async deletePublicFolderShare({ userId, folderPath }) {
      const cleanFolder = stripNotesPrefix(String(folderPath || '').trim()).replace(/\/+$/, '');
      if (!cleanFolder) throw new CloudError(400, 'invalid_path', 'Folder path is required');
      const vaultId = await ensureVaultId(userId);
      repo.deleteFolderPublicShareByPath?.({ vaultId, folderPath: cleanFolder });
      return { shared: false, folderPath: cleanFolder };
    },

    async duplicatePublicShare({ userId, kind, token, password = '', targetFolder = '' }) {
      const now = readNow();
      const cleanToken = String(token || '').trim();
      if (!cleanToken || cleanToken.length < 16) throw new CloudError(404, 'not_found', 'Shared link not found');
      const targetVaultId = await ensureVaultId(userId);
      const cleanTarget = stripNotesPrefix(String(targetFolder || '').trim()).replace(/\/+$/, '');
      if (cleanTarget) validatePortableFolderPath(cleanTarget);

      const copyReferencedAttachments = async ({ sourceVaultId, sourceNotePath, targetNotePath, content }) => {
        const refs = extractAttachmentRefs(content);
        if (refs.size === 0) return 0;
        const srcDir = sourceNotePath.includes('/') ? sourceNotePath.slice(0, sourceNotePath.lastIndexOf('/')) : '';
        const dstDir = targetNotePath.includes('/') ? targetNotePath.slice(0, targetNotePath.lastIndexOf('/')) : '';
        const allAtts = await repo.listAttachments({ vaultId: sourceVaultId });
        let count = 0;
        for (const name of refs) {
          const candidatePath = srcDir ? `${srcDir}/_attachments/${name}` : `_attachments/${name}`;
          const item = allAtts.find((a) => a.path === candidatePath) || allAtts.find((a) => a.name === name);
          if (!item) continue;
          const blob = await objects.getBlob({ vaultId: sourceVaultId, blobId: item.blobId });
          if (!blob) continue;
          await this.uploadAttachment({
            userId,
            folder: dstDir || '',
            name: item.name,
            data: blob,
            size: blob.length,
            sha256: createHash('sha256').update(blob).digest('hex'),
          });
          count += 1;
        }
        return count;
      };

      const createUniqueNote = async (desiredPath, content) => {
        const dir = desiredPath.includes('/') ? desiredPath.slice(0, desiredPath.lastIndexOf('/')) : '';
        const base = desiredPath.includes('/') ? desiredPath.slice(desiredPath.lastIndexOf('/') + 1) : desiredPath;
        const stem = base.replace(/\.md$/i, '');
        for (let i = 1; i <= 50; i += 1) {
          const nextBase = i === 1 ? `${stem}.md` : `${stem} (${i}).md`;
          const candidate = dir ? `${dir}/${nextBase}` : nextBase;
          try {
            return await this.createNote({ userId, path: candidate, content });
          } catch (err) {
            if (err instanceof CloudError && err.code === 'note_exists') continue;
            throw err;
          }
        }
        throw new CloudError(409, 'note_exists', 'Could not choose a unique path for the copied note');
      };

      if (kind === 'note') {
        const share = repo.findNoteShareByToken?.(cleanToken);
        if (!share || (share.expiresAt && share.expiresAt < now)) throw new CloudError(404, 'not_found', 'Shared note not found');
        if (share.passwordHash && !verifySharePassword(password, share.passwordHash)) {
          throw new CloudError(403, 'wrong_password', 'Password required to copy this note');
        }
        const src = await repo.findNote({ vaultId: share.vaultId, noteId: share.noteId });
        if (!src) throw new CloudError(404, 'not_found', 'Shared note not found');
        const raw = await readRawContent(share.vaultId, src);
        if (isLockedNote(raw)) throw lockedError();
        const fileName = path.posix.basename(src.path);
        const destFolder = cleanTarget || 'Shared Copies';
        await repo.createFolder?.({ vaultId: targetVaultId, path: destFolder });
        const created = await createUniqueNote(`${destFolder}/${fileName}`, raw);
        const importedAttachments = await copyReferencedAttachments({
          sourceVaultId: share.vaultId,
          sourceNotePath: src.path,
          targetNotePath: stripNotesPrefix(created.path),
          content: raw,
        });
        return { importedNotes: 1, importedAttachments, firstNoteId: created.id, targetFolder: destFolder };
      }

      if (kind === 'folder') {
        const share = repo.findFolderPublicShareByToken?.(cleanToken);
        if (!share || (share.expiresAt && share.expiresAt < now)) throw new CloudError(404, 'not_found', 'Shared section not found');
        if (!share.allowCopy) throw new CloudError(403, 'copy_disabled', 'Copying is disabled for this shared section');
        if (share.passwordHash && !verifySharePassword(password, share.passwordHash)) {
          throw new CloudError(403, 'wrong_password', 'Password required to copy this section');
        }
        const prefix = `${share.folderPath}/`;
        const records = (await repo.listAllNotes({ vaultId: share.vaultId }))
          .filter((r) => r.path.startsWith(prefix))
          .sort((a, b) => a.path.localeCompare(b.path));
        const baseName = path.posix.basename(share.folderPath) || 'Shared';
        const existingFolders = new Set(await repo.listFolders({ vaultId: targetVaultId }));
        let destFolder = cleanTarget || baseName;
        if (!cleanTarget) {
          let i = 1;
          while (existingFolders.has(destFolder) && i < 50) {
            i += 1;
            destFolder = `${baseName} (${i})`;
          }
        }
        await repo.createFolder?.({ vaultId: targetVaultId, path: destFolder });
        let importedNotes = 0;
        let importedAttachments = 0;
        let firstNoteId = null;
        for (const rec of records) {
          const raw = await readRawContent(share.vaultId, rec);
          if (isLockedNote(raw)) continue;
          const rel = rec.path.slice(prefix.length);
          const targetPath = `${destFolder}/${rel}`;
          const created = await createUniqueNote(targetPath, raw);
          if (!firstNoteId) firstNoteId = created.id;
          importedNotes += 1;
          importedAttachments += await copyReferencedAttachments({
            sourceVaultId: share.vaultId,
            sourceNotePath: rec.path,
            targetNotePath: stripNotesPrefix(created.path),
            content: raw,
          });
        }
        return { importedNotes, importedAttachments, firstNoteId, targetFolder: destFolder };
      }

      throw new CloudError(400, 'invalid_request', 'Share kind must be note or folder');
    },

    // --- OCR Status & Reindex ---
    async getOcrStatus({ userId }) {
      const vaultId = await ensureVaultId(userId);
      const available = await detectOcrAvailability();
      const stats = repo.listAttachmentTextStats?.(vaultId) || { indexedCount: 0 };
      const pendingCount = ocrQueue.filter((j) => j.vaultId === vaultId).length;
      return { available, indexedCount: stats.indexedCount, pendingCount };
    },

    async reindexOcr({ userId }) {
      const vaultId = await ensureVaultId(userId);
      const prefix = `${vaultId}:`;
      for (const k of [...ocrSeen]) {
        if (k.startsWith(prefix)) ocrSeen.delete(k);
      }
      const atts = await repo.listAttachments({ vaultId });
      let queued = 0;
      for (const att of atts) {
        if (!isOcrCandidate(att.name, att.mime)) continue;
        if (repo.getAttachmentText?.({ vaultId, blobId: att.blobId })) continue;
        if (enqueueOcr(vaultId, att)) queued += 1;
      }
      return { queued, pendingCount: ocrQueue.filter((j) => j.vaultId === vaultId).length };
    },

    stopBackgroundJobs() {
      stopped = true;
      ocrQueue.length = 0;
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
