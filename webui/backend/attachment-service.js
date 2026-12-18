import fs from 'fs';
import path from 'path';
import { NOTES_DIR } from './config.js';
import { assertRealPathInsideNotes, httpError, relPath, resolveNotesPath, safePathName } from './utils.js';
import { isLockedNote, readWithSession, sessionFor } from './note-lock.js';
import { namedReferences, referencedPaths } from './attachment-scan.js';
import { trashedNoteFiles } from './trash-store.js';
import { rewriteAttachmentReferences } from './attachment-refs.js';
import { announceMutation, prepareAgentWrite } from './agent-write.js';

export const ATTACHMENTS_DIR = '_attachments';
// A note may point at a recording or a film, not only at a picture: the limit is the size of a file a
// person would attach, not the size of a photograph. A build that must keep a small disk small can
// lower it (MONOS_MAX_ATTACHMENT_BYTES), and so can a test that must not write half a gigabyte.
export const MAX_ATTACHMENT_BYTES = Number(process.env.MONOS_MAX_ATTACHMENT_BYTES) > 0
  ? Number(process.env.MONOS_MAX_ATTACHMENT_BYTES)
  : 512 * 1024 * 1024;
const TRASH_DAYS = 30;

// Only a picture and a PDF are ever handed to the browser to draw; the type is needed for them to be
// drawn at all. Everything else is nobody's business here: the system opens it, not the window.
const RENDERABLE_MIMES = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.svg', 'image/svg+xml'],
  ['.pdf', 'application/pdf'],
]);
// What a file is, for the list of attachments and for the card in a note: the earliest set of folders
// that holds these kinds.
const KIND_BY_EXTENSION = new Map([
  ...[...RENDERABLE_MIMES.keys()].filter((ext) => ext !== '.pdf').map((ext) => [ext, 'image']),
  ['.pdf', 'pdf'],
  ['.mp4', 'video'], ['.mov', 'video'], ['.webm', 'video'], ['.m4v', 'video'], ['.mkv', 'video'], ['.avi', 'video'],
  ['.mp3', 'audio'], ['.m4a', 'audio'], ['.wav', 'audio'], ['.ogg', 'audio'], ['.flac', 'audio'], ['.aac', 'audio'], ['.opus', 'audio'],
]);
const UPLOAD_EXTENSION = /^\.[a-z0-9]{1,12}$/;
const FALLBACK_EXTENSION = new Map([
  ['image/jpeg', '.jpg'], ['image/png', '.png'], ['image/gif', '.gif'], ['image/webp', '.webp'],
  ['image/svg+xml', '.svg'], ['application/pdf', '.pdf'], ['video/mp4', '.mp4'], ['audio/mpeg', '.mp3'],
]);

const normalizePosixPath = (value) => String(value || '').replace(/\\/g, '/');
const trashRoot = () => path.join(NOTES_DIR, '.monos', 'attachments-trash');

function attachmentDirForNote(notePath) {
  const noteFullPath = resolveNotesPath(notePath);
  if (fs.existsSync(noteFullPath) && fs.statSync(noteFullPath).isDirectory()) {
    throw httpError(400, 'Path is a directory');
  }
  return path.join(path.dirname(noteFullPath), ATTACHMENTS_DIR);
}

function attachmentRelativePath(notePath, attachmentPath) {
  const noteDir = path.dirname(resolveNotesPath(notePath));
  return normalizePosixPath(path.relative(noteDir, attachmentPath));
}

/**
 * The name a file keeps in the note's `_attachments` folder: what it was called, cleaned of the
 * characters a file name cannot hold. The extension is not rewritten — a `.mp4` stays a `.mp4`, or the
 * system would not know what to open — only cut down to something a file name can carry.
 */
function cleanAttachmentName(name, fallbackExt = '') {
  const requested = safePathName(String(name || '').trim() || `file-${Date.now()}${fallbackExt}`);
  const originalExt = path.extname(requested);
  const ext = UPLOAD_EXTENSION.test(originalExt.toLowerCase()) ? originalExt.toLowerCase() : fallbackExt || '';
  const base = path.basename(requested, originalExt).replace(/[^\p{L}\p{N}._ -]+/gu, '-').trim() || 'file';
  return `${base}${ext}`;
}

/** What kind of file this is, for the list and the card: image, pdf, video, audio, or just a file. */
export function attachmentKind(name) {
  return KIND_BY_EXTENSION.get(path.extname(String(name || '')).toLowerCase()) || 'file';
}

/**
 * The uploaded file becomes the attachment. A move when both are on the same disk — which they are on every
 * ordinary install, since the temporary folder is on the system disk — so a 500 MB film is not written twice.
 * A temporary folder on another volume (a vault on an external disk) falls back to a copy.
 */
function moveIntoPlace(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    fs.copyFileSync(from, to);
  }
}

function uniquePath(dir, fileName) {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  let candidate = path.join(dir, fileName);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}-${index}${ext}`);
    index += 1;
  }
  return candidate;
}

export function assertAttachmentPathForNote(notePath, itemPath) {
  const attachmentDir = path.resolve(attachmentDirForNote(notePath));
  const fullPath = path.resolve(resolveNotesPath(itemPath));
  const relative = path.relative(attachmentDir, fullPath);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw httpError(403, 'Attachment path must be inside note attachments');
  }
  return fullPath;
}

export function assertAnyAttachmentPath(itemPath) {
  const fullPath = resolveNotesPath(itemPath);
  const folders = relPath(fullPath).split('/').slice(0, -1);
  if (!folders.includes(ATTACHMENTS_DIR)) throw httpError(403, 'Attachment path required', 'not_an_attachment');
  return fullPath;
}

function mimeForPath(fullPath) {
  return RENDERABLE_MIMES.get(path.extname(fullPath).toLowerCase()) || 'application/octet-stream';
}

export function attachmentMimeForPath(fullPath) {
  return mimeForPath(fullPath);
}

/**
 * Can the window draw this file itself? A picture and a PDF it can. Anything else — a film, a
 * recording, an archive, a page of HTML — is opened by the system, and the raw address hands it over
 * as a download, so a file from someone else's vault never runs inside the app's own origin.
 */
export function isRenderableAttachment(fullPath) {
  return RENDERABLE_MIMES.has(path.extname(fullPath).toLowerCase());
}

/**
 * Puts one file next to its note and answers where it landed. Any file: a picture, a PDF, a film, a
 * recording, an archive — the app keeps it and the system opens it, so the kind of file is not a
 * reason to refuse it. `data` is the bytes, or `tempPath` a file already written elsewhere (a film is
 * not held in memory on its way in).
 */
export function uploadAttachment({ notePath, name, mime, data, tempPath, agent = false, requireNote = false, maxBytes = MAX_ATTACHMENT_BYTES }) {
  if (!Buffer.isBuffer(data) && !tempPath) throw httpError(400, 'File content must be bytes', 'invalid_attachment');
  const size = Buffer.isBuffer(data) ? data.length : fs.statSync(tempPath).size;
  if (size > maxBytes) throw httpError(413, 'Attachment is too large', 'too_large');
  const noteFullPath = resolveNotesPath(notePath);
  if (requireNote && (!fs.existsSync(noteFullPath) || !fs.statSync(noteFullPath).isFile())) {
    throw httpError(404, 'Note not found', 'not_found');
  }
  const dir = attachmentDirForNote(notePath);
  const fileName = cleanAttachmentName(name, FALLBACK_EXTENSION.get(mime) || '');
  const fullPath = uniquePath(dir, fileName);
  prepareAgentWrite(agent);
  // The `_attachments` folder itself may be a link: created by hand or by a sync from another device, it
  // can point out of the vault or into a hidden folder, and mkdir/write would follow it there. A symlinked
  // attachments folder is not a place to put a person's files, and a real one must really land inside.
  let dirStat = null;
  try { dirStat = fs.lstatSync(dir); } catch { /* created below */ }
  if (dirStat?.isSymbolicLink()) throw httpError(403, 'Attachments folder is not available', 'hidden_path');
  assertRealPathInsideNotes(dir, { allowRoot: false });
  fs.mkdirSync(dir, { recursive: true });
  assertRealPathInsideNotes(dir, { allowRoot: false });
  if (Buffer.isBuffer(data)) fs.writeFileSync(fullPath, data);
  else moveIntoPlace(tempPath, fullPath);
  const relative = relPath(fullPath);
  announceMutation([relative], { agent });
  return {
    path: relative,
    relativePath: attachmentRelativePath(notePath, fullPath),
    name: path.basename(fullPath),
    mime: mimeForPath(fullPath),
    kind: attachmentKind(fullPath),
    size,
  };
}

// Reading an attachment hands its bytes back base64-encoded, so the file is held at the MCP upload size:
// a film a person attached (up to MAX_ATTACHMENT_BYTES) must not become a ~4/3 larger JSON string that
// takes the process down with it. The raw download route streams files of any size; this cap is only here.
export const MAX_READ_ATTACHMENT_BYTES = Number(process.env.MONOS_MAX_READ_ATTACHMENT_BYTES) > 0
  ? Number(process.env.MONOS_MAX_READ_ATTACHMENT_BYTES)
  : 10 * 1024 * 1024;

export function readAttachment(itemPath) {
  const fullPath = assertAnyAttachmentPath(itemPath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) throw httpError(404, 'Attachment not found', 'not_found');
  if (fs.statSync(fullPath).size > MAX_READ_ATTACHMENT_BYTES) {
    throw httpError(413, 'Attachment is too large to read back', 'too_large');
  }
  const data = fs.readFileSync(fullPath);
  return {
    path: relPath(fullPath),
    name: path.basename(fullPath),
    mime: mimeForPath(fullPath),
    kind: attachmentKind(fullPath),
    size: data.length,
    contentBase64: data.toString('base64'),
  };
}

export function renameAttachment({ notePath, path: itemPath, newName, agent = false }) {
  const oldFullPath = assertAttachmentPathForNote(notePath, itemPath);
  if (!fs.existsSync(oldFullPath) || !fs.statSync(oldFullPath).isFile()) throw httpError(404, 'Attachment not found', 'not_found');
  const ext = path.extname(oldFullPath).toLowerCase();
  const nextName = cleanAttachmentName(newName, ext);
  const nextFullPath = path.join(path.dirname(oldFullPath), nextName);
  if (fs.existsSync(nextFullPath) && path.resolve(nextFullPath) !== path.resolve(oldFullPath)) {
    throw httpError(409, 'Attachment already exists', 'exists');
  }
  prepareAgentWrite(agent);
  fs.renameSync(oldFullPath, nextFullPath);
  const references = rewriteAttachmentReferences({ oldFullPath, newFullPath: nextFullPath });
  const oldRelative = relPath(oldFullPath);
  const nextRelative = relPath(nextFullPath);
  announceMutation([oldRelative, nextRelative, ...(references.updatedPaths || [])], { agent });
  return {
    path: nextRelative,
    relativePath: attachmentRelativePath(notePath, nextFullPath),
    name: path.basename(nextFullPath),
    oldPath: oldRelative,
    oldRelativePath: attachmentRelativePath(notePath, oldFullPath),
    ...references,
  };
}

function collectFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

// Raw note texts by path, keyed by size+mtime+ctime: listing attachments scans every note, and re-reading
// the whole vault from disk on each call froze the main process for seconds on a large vault. Only the
// raw bytes are cached — a locked note is still decrypted per call through its session, never stored.
const referenceCache = new Map();
function referenceTextOf(notePath, allowUnlockedSession) {
  let text;
  try {
    const stats = fs.statSync(notePath);
    // ctimeMs joins the key: an in-app rewrite keeps the modification time on purpose (link-rename.js),
    // so size+mtime alone can serve a stale text after a same-length edit and call a used file unused.
    const key = `${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
    const cached = referenceCache.get(notePath);
    if (cached && cached.key === key) {
      text = cached.raw;
    } else {
      text = fs.readFileSync(notePath, 'utf8');
      if (referenceCache.size > 5000) referenceCache.clear();
      referenceCache.set(notePath, { key, raw: text });
    }
  } catch {
    referenceCache.delete(notePath);
    text = fs.readFileSync(notePath, 'utf8');
  }
  if (!isLockedNote(text)) return text;
  if (!allowUnlockedSession) return null;
  const session = sessionFor(relPath(notePath));
  if (!session) return null;
  try { return readWithSession(text, session); } catch { return null; }
}

function noteReferences(notePath, baseDir, allowUnlockedSession) {
  const text = referenceTextOf(notePath, allowUnlockedSession);
  if (text === null) return { locked: true };
  return { locked: false, paths: referencedPaths(baseDir || path.dirname(notePath), text), names: namedReferences(text) };
}

function folderOfAttachment(file) {
  const parts = path.relative(path.resolve(NOTES_DIR), file).split(path.sep);
  const at = parts.indexOf(ATTACHMENTS_DIR);
  return parts.slice(0, at < 0 ? -1 : at).join('/');
}

export function listAttachments({ limit = 0, offset = 0, folder = '', allowUnlockedSession = true } = {}) {
  if (!Number.isInteger(limit) || limit < 0 || limit > 200) throw httpError(400, 'limit must be an integer from 0 to 200', 'invalid_limit');
  if (!Number.isInteger(offset) || offset < 0) throw httpError(400, 'offset must be a non-negative integer', 'invalid_offset');
  const allFiles = collectFiles(NOTES_DIR);
  const notes = [
    ...allFiles.filter((file) => /\.(md|markdown|txt)$/i.test(file)).map((file) => ({ file, baseDir: '' })),
    ...trashedNoteFiles().map(({ file, originalDir, originalApp }) => ({ file, baseDir: originalDir, originalApp })),
  ];
  const byPath = new Map();
  const byName = new Map();
  let lockedNotes = 0;
  for (const { file: note, baseDir, originalApp } of notes) {
    const references = noteReferences(note, baseDir, allowUnlockedSession);
    if (references.locked) { lockedNotes += 1; continue; }
    const entry = { path: originalApp || relPath(note), title: path.basename(note).replace(/\.(md|markdown|txt)$/i, '') };
    const kind = baseDir ? { trashed: true } : {};
    for (const target of references.paths) {
      if (!byPath.has(target)) byPath.set(target, new Map());
      byPath.get(target).set(entry.path, { ...entry, via: 'link', ...kind });
    }
    for (const name of references.names) {
      if (!byName.has(name)) byName.set(name, new Map());
      byName.get(name).set(entry.path, { ...entry, via: 'name', ...kind });
    }
  }
  const cleanFolder = normalizePosixPath(folder).replace(/^notes\/?/, '').replace(/\/+$/, '');
  const filtered = allFiles
    .filter((file) => path.relative(path.resolve(NOTES_DIR), file).split(path.sep).includes(ATTACHMENTS_DIR))
    .filter((file) => !cleanFolder || folderOfAttachment(file) === cleanFolder)
    .map((file) => {
      let stats;
      try { stats = fs.statSync(file); } catch { return null; }
      const users = new Map([...(byName.get(path.basename(file)) || []), ...(byPath.get(path.resolve(file)) || [])]);
      return {
        path: relPath(file), name: path.basename(file), kind: attachmentKind(file),
        folder: folderOfAttachment(file), size: stats.size, modified: stats.mtime.toISOString(), usedBy: [...users.values()],
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.modified.localeCompare(a.modified));
  const total = filtered.length;
  const items = limit > 0 ? filtered.slice(offset, offset + limit) : filtered.slice(offset);
  return { items, total, hasMore: limit > 0 && offset + items.length < total, limit, offset, lockedNotes };
}

function walkFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function purgeOldBatches() {
  const limit = Date.now() - TRASH_DAYS * 86400000;
  let batches = [];
  try { batches = fs.readdirSync(trashRoot()); } catch { return; }
  for (const batch of batches) {
    const stamp = Number(batch.split('-')[0]);
    if (Number.isFinite(stamp) && stamp < limit) fs.rmSync(path.join(trashRoot(), batch), { recursive: true, force: true });
  }
}

export function trashAttachments(paths, { agent = false, allowUnlockedSession = true } = {}) {
  const requested = Array.isArray(paths) ? paths : [];
  if (requested.length > 5000) throw httpError(413, 'Too many files at once', 'too_large');
  if (!requested.length) throw httpError(400, 'Nothing to delete', 'nothing_to_delete');
  const { items, lockedNotes } = listAttachments({ allowUnlockedSession });
  if (lockedNotes > 0) throw httpError(409, 'A locked note is closed, so its files cannot be told from unused ones', 'locked_notes');
  const byPath = new Map(items.map((item) => [item.path, item]));
  const batch = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let deleted = 0;
  let bytes = 0;
  const trashed = [];
  const skipped = { used: 0, missing: 0 };
  prepareAgentWrite(agent);
  for (const itemPath of requested) {
    const item = byPath.get(itemPath);
    if (!item) { skipped.missing += 1; continue; }
    if (item.usedBy.length > 0) { skipped.used += 1; continue; }
    const full = assertAnyAttachmentPath(item.path);
    const target = path.join(trashRoot(), batch, path.relative(path.resolve(NOTES_DIR), full));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(full, target);
    deleted += 1;
    bytes += item.size;
    trashed.push(item.path);
  }
  purgeOldBatches();
  announceMutation(trashed, { agent });
  return { batch: deleted ? batch : null, deleted, bytes, skipped, trashed };
}

export function listAttachmentTrash() {
  let batches = [];
  try { batches = fs.readdirSync(trashRoot()); } catch { /* none */ }
  const out = batches.filter((batch) => /^\d+-[a-z0-9]+$/.test(batch)).map((batch) => {
    const dir = path.join(trashRoot(), batch);
    const files = walkFiles(dir).map((file) => ({
      path: path.relative(dir, file).split(path.sep).join('/'), name: path.basename(file), size: fs.statSync(file).size,
    }));
    return { batch, at: new Date(Number(batch.split('-')[0])).toISOString(), files };
  }).filter((entry) => entry.files.length > 0).sort((a, b) => b.at.localeCompare(a.at));
  return { batches: out, days: TRASH_DAYS };
}

export function restoreAttachments({ batch, paths = null, agent = false }) {
  if (!/^\d+-[a-z0-9]+$/.test(String(batch || ''))) throw httpError(400, 'Invalid batch', 'invalid_batch');
  const dir = path.join(trashRoot(), batch);
  if (!fs.existsSync(dir)) throw httpError(404, 'Nothing to restore', 'not_found');
  const only = Array.isArray(paths) ? new Set(paths.map((value) => String(value))) : null;
  const notesRootAbs = path.resolve(NOTES_DIR);
  const restoredPaths = [];
  let restored = 0;
  let renamed = 0;
  prepareAgentWrite(agent);
  for (const file of walkFiles(dir)) {
    const relative = path.relative(dir, file).split(path.sep).join('/');
    if (only && !only.has(relative) && !only.has(`notes/${relative}`)) continue;
    let target = path.join(notesRootAbs, relative);
    if (!path.resolve(target).startsWith(notesRootAbs + path.sep)) continue;
    if (fs.existsSync(target)) {
      const ext = path.extname(target);
      let index = 1;
      do {
        target = path.join(path.dirname(target), `${path.basename(target, ext).replace(/ \(restored(?: \d+)?\)$/, '')} (restored${index > 1 ? ` ${index}` : ''})${ext}`);
        index += 1;
      } while (fs.existsSync(target));
      renamed += 1;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(file, target);
    restoredPaths.push(relPath(target));
    restored += 1;
  }
  if (walkFiles(dir).length === 0) fs.rmSync(dir, { recursive: true, force: true });
  announceMutation(restoredPaths, { agent });
  return { restored, renamed, paths: restoredPaths };
}
