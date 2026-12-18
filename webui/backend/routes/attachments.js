import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import { NOTES_DIR } from '../config.js';
import { relPath, httpError, readTextFile } from '../utils.js';
import {
  ATTACHMENTS_DIR,
  MAX_ATTACHMENT_BYTES,
  assertAnyAttachmentPath,
  attachmentMimeForPath,
  isRenderableAttachment,
  listAttachments as listAttachmentsService,
  listAttachmentTrash,
  renameAttachment as renameAttachmentService,
  restoreAttachments,
  trashAttachments,
  uploadAttachment as uploadAttachmentService,
} from '../attachment-service.js';
import { isLockedNote, readWithSession, sessionFor } from '../note-lock.js';
import { namedReferences, referencedPaths } from '../attachment-scan.js';
import { trashedNoteFiles } from '../trash-store.js';
import { sendError } from './helpers.js';
import { uploadError } from '../api-errors.js';

// A film runs to hundreds of megabytes and a request held in memory to copy it would be the largest
// thing this process ever did. The upload lands in a temporary file instead, and the service copies it
// next to its note. Any kind of file is taken: what the app keeps is the file, and the system opens it.
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, os.tmpdir()),
    filename: (_req, file, cb) => cb(null, `monos-upload-${crypto.randomBytes(8).toString('hex')}${path.extname(file.originalname || '')}`),
  }),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 },
});

export function registerAttachmentRoutes(app) {
  function uploadAttachment(req, res, next) {
    upload.single('file')(req, res, (error) => {
      if (error) {
        sendError(res, uploadError(error));
        return;
      }
      next();
    });
  }

  app.post('/api/attachments', uploadAttachment, (req, res) => {
    try {
      const { notePath } = req.query;
      if (!req.file) throw httpError(400, 'File required');

      res.json(uploadAttachmentService({
        notePath,
        name: req.body?.name || req.file.originalname,
        mime: req.file.mimetype,
        tempPath: req.file.path,
      }));
    } catch (error) {
      sendError(res, error);
    } finally {
      // The copy beside the note is the file now; the temporary one is this request's rubbish.
      if (req.file?.path) fs.rmSync(req.file.path, { force: true });
    }
  });

  app.get('/api/attachments/thumb', async (req, res) => {
    try {
      const fullPath = assertAnyAttachmentPath(req.query.path);
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) throw httpError(404, 'Attachment not found');
      const width = Math.min(THUMB_MAX, Math.max(THUMB_MIN, Number.parseInt(req.query.w, 10) || 480));
      const made = await thumbnailFor(fullPath, width);
      // The address carries the file's time (`v`), so a copy never goes stale and the browser keeps it.
      res.set('Cache-Control', req.query.v ? 'private, max-age=31536000, immutable' : 'private, max-age=60');
      if (!made) {
        // A PDF without a preview here has no picture to give; anything else is served as it is.
        if (/\.pdf$/i.test(fullPath)) throw httpError(404, 'No preview for this file');
        res.set('X-Thumbnail', 'original');
        res.redirect(307, `/api/attachments/raw?path=${encodeURIComponent(req.query.path)}`);
        return;
      }
      if (Math.random() < 0.02) setImmediate(purgeOldThumbnails);
      res.sendFile(made, { dotfiles: 'allow' });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/attachments/raw', (req, res) => {
    try {
      const fullPath = assertAnyAttachmentPath(req.query.path);
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        throw httpError(404, 'Attachment not found');
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.type(attachmentMimeForPath(fullPath));
      res.set('X-Content-Type-Options', 'nosniff');
      // A picture from an imported archive is not trusted: an SVG may carry script, so it runs in a sandbox. Only
      // an SVG: a sandbox policy on a PDF would stop the viewer from showing it.
      if (ext === '.svg') res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
      // Anything that is not a picture or a PDF is handed over as a down load and never drawn in the window: a
      // film, a recording and an archive have no business running in the app's own origin.
      if (!isRenderableAttachment(fullPath)) {
        res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(fullPath))}`);
      }
      res.sendFile(fullPath);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/attachments/rename', (req, res) => {
    try {
      const { notePath, path: itemPath, newName } = req.body || {};
      res.json(renameAttachmentService({ notePath, path: itemPath, newName }));
    } catch (error) {
      sendError(res, error);
    }
  });
}

/**
 * Attachment files that no note points at.
 *
 * Nothing in the interface could surface these: the tree hides `_attachments`,
 * and the board only lists notes. After the migration that moved pooled images
 * next to their notes, one orphan (`image-1.png`) was left behind with no way
 * to find it — the file just took up space in every ZIP export.
 */
function collectFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    // A link is neither a note nor an attachment: it may dangle or point out of the notes.
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

// The text a note is read from for its references. A locked note is unreadable until it is unlocked in
// this session: null tells the caller that the pictures it uses are unknown.
function referenceTextOf(notePath) {
  const text = readTextFile(notePath);
  if (!isLockedNote(text)) return text;
  const session = sessionFor(relPath(notePath));
  if (!session) return null;
  try {
    return readWithSession(text, session);
  } catch {
    return null;
  }
}

// What each note points at, remembered by the note's size and modification time: a list of the whole vault
// reads only the notes that changed since the last one. A locked note is never remembered (its text is only
// readable while it is unlocked in this session).
const referenceCache = new Map(); // absolute note path and base folder -> { signature, paths, names }
const REFERENCE_CACHE_LIMIT = 20000;

/** @returns {{ locked: true } | { locked: false, paths: Set<string>, names: Set<string> }} */
function noteReferences(notePath, baseDir = '') {
  let signature = '';
  try {
    const stats = fs.statSync(notePath);
    // ctimeMs joins the signature for the same reason as in attachment-service.js: in-app rewrites keep
    // the modification time, so size+mtime can be unchanged while the text is not.
    signature = `${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
  } catch {
    return { locked: false, paths: new Set(), names: new Set() };
  }
  const cacheKey = `${notePath}|${baseDir}`;
  const cached = referenceCache.get(cacheKey);
  if (cached && cached.signature === signature) return { locked: false, paths: cached.paths, names: cached.names };
  const stored = readTextFile(notePath);
  const sealed = isLockedNote(stored);
  const text = sealed ? referenceTextOf(notePath) : stored;
  if (text === null) return { locked: true };
  const result = { paths: referencedPaths(baseDir || path.dirname(notePath), text), names: namedReferences(text) };
  if (!sealed) {
    if (referenceCache.size >= REFERENCE_CACHE_LIMIT) referenceCache.clear();
    referenceCache.set(cacheKey, { signature, ...result });
  }
  return { locked: false, ...result };
}

// Small copies for the Attachments page. A page of 60 cards must not load 60 originals (photos run to megabytes),
// so each card asks for a copy about its own size. The copy is made by Electron's image library in the app
// (and by the system's preview for the first page of a PDF, where there is one), kept in `.monos/thumbs`, and
// keyed by the file's size and time, so a changed file gets a new copy. Without Electron (a plain Node run) the
// original is served: slower, never wrong.
const THUMB_MIN = 96;
const THUMB_MAX = 1200;
let electronImageModule;
async function electronImage() {
  if (electronImageModule !== undefined) return electronImageModule;
  try {
    const electron = process.versions?.electron ? await import('electron') : null;
    electronImageModule = electron?.nativeImage ? electron.nativeImage : null;
  } catch {
    electronImageModule = null;
  }
  return electronImageModule;
}

// Decoding a big picture takes a moment and the page asks for many at once: a few at a time.
const THUMB_PARALLEL = 3;
let thumbRunning = 0;
const thumbWaiting = [];
async function withThumbSlot(task) {
  if (thumbRunning >= THUMB_PARALLEL) await new Promise((resolve) => thumbWaiting.push(resolve));
  thumbRunning += 1;
  try {
    return await task();
  } finally {
    thumbRunning -= 1;
    thumbWaiting.shift()?.();
  }
}

const thumbsRoot = () => path.join(NOTES_DIR, '.monos', 'thumbs');
const thumbsInFlight = new Map();

/** The path of a ready copy of `fullPath` at `width`, or null when none can be made here. */
async function thumbnailFor(fullPath, width) {
  const nativeImage = await electronImage();
  if (!nativeImage) return null;
  const ext = path.extname(fullPath).toLowerCase();
  const isPdf = ext === '.pdf';
  if (!isPdf && !['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return null; // svg and gif are served as they are
  const stats = fs.statSync(fullPath);
  const key = crypto.createHash('sha1').update(`${fullPath}|${stats.size}|${stats.mtimeMs}|${width}`).digest('hex');
  const outExt = isPdf || ext === '.png' ? '.png' : '.jpg';
  const target = path.join(thumbsRoot(), `${key}${outExt}`);
  if (fs.existsSync(target)) return target;
  if (thumbsInFlight.has(target)) return thumbsInFlight.get(target);
  const job = withThumbSlot(async () => {
    let image;
    if (isPdf) {
      if (typeof nativeImage.createThumbnailFromPath !== 'function') return null;
      image = await nativeImage.createThumbnailFromPath(fullPath, { width, height: Math.round(width * 1.42) });
    } else {
      image = nativeImage.createFromPath(fullPath);
      const size = image.isEmpty() ? null : image.getSize();
      // Already as small as the card needs: the original is the copy.
      if (!size || size.width <= width) return null;
      image = image.resize({ width, quality: 'good' });
    }
    if (!image || image.isEmpty()) return null;
    fs.mkdirSync(thumbsRoot(), { recursive: true });
    const data = outExt === '.jpg' ? image.toJPEG(80) : image.toPNG();
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, data);
    fs.renameSync(temporary, target);
    return target;
  }).catch(() => null).finally(() => thumbsInFlight.delete(target));
  thumbsInFlight.set(target, job);
  return job;
}

/** Copies not touched for 30 days go; called now and then, never on the request's way. */
function purgeOldThumbnails() {
  const limit = Date.now() - 30 * 86400000;
  try {
    for (const name of fs.readdirSync(thumbsRoot())) {
      const full = path.join(thumbsRoot(), name);
      if (fs.statSync(full).atimeMs < limit && fs.statSync(full).mtimeMs < limit) fs.rmSync(full, { force: true });
    }
  } catch {
    // No copies yet.
  }
}

export function registerOrphanRoutes(app) {
  // Unused attached files go to a local trash (`.monos/attachments-trash`, kept 30 days), never straight to
  // nothing. A file any note still uses is refused, whatever the client says.
  app.post('/api/attachments/delete', (req, res) => {
    try {
      const requested = Array.isArray(req.body?.paths) ? req.body.paths : [];
      if (requested.length > 5000) throw httpError(413, 'Too many files at once');
      if (requested.length === 0) throw httpError(400, 'Nothing to delete');
      res.json(trashAttachments(requested));
    } catch (error) {
      sendError(res, error);
    }
  });

  // What is in the local trash, newest batch first, so a person can bring a file back after the notice is gone.
  app.get('/api/attachments/trash', (_req, res) => {
    try {
      res.json(listAttachmentTrash());
    } catch (error) {
      sendError(res, error);
    }
  });

  // Brings back a whole batch, or only `paths` from it. A name that is taken again is not overwritten: the
  // restored file gets "(restored)" in its name, and the answer says how many were renamed.
  app.post('/api/attachments/restore', (req, res) => {
    try {
      res.json(restoreAttachments({ batch: req.body?.batch, paths: req.body?.paths }));
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/attachments/all', (_req, res) => {
    try {
      res.json(listAttachmentsService());
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/attachments/orphans', (_req, res) => {
    try {
      const allFiles = collectFiles(NOTES_DIR);
      const notes = [
        ...allFiles.filter((file) => /\.(md|markdown|txt)$/i.test(file)).map((file) => ({ file, baseDir: '' })),
        // A note in the trash keeps its pictures in use: they are needed again when it is restored.
        ...trashedNoteFiles().map(({ file, originalDir }) => ({ file, baseDir: originalDir })),
      ];

      const referenced = new Set();
      const named = new Set();
      let lockedNotes = 0;
      for (const { file: note, baseDir } of notes) {
        const references = noteReferences(note, baseDir);
        if (references.locked) {
          lockedNotes += 1;
          continue;
        }
        for (const target of references.paths) referenced.add(target);
        for (const name of references.names) named.add(name);
      }

      // A closed locked note may show any picture and its text cannot be read, so until it is unlocked
      // nothing is listed as unused: a picture it still uses must not be reported as unused.
      if (lockedNotes > 0) {
        res.json({ orphans: [], totalSize: 0, lockedNotes });
        return;
      }

      const orphans = allFiles
        .filter((file) => !referenced.has(path.resolve(file)) && !named.has(path.basename(file)))
        // Only what lies in an `_attachments` folder: a note of any kind is not an attachment, and the
        // question this answers is which attached files nothing points at.
        .filter((file) => path.relative(path.resolve(NOTES_DIR), file).split(path.sep).includes(ATTACHMENTS_DIR))
        .map((file) => {
          const stats = fs.statSync(file);
          return {
            path: relPath(file),
            name: path.basename(file),
            folder: path.relative(path.resolve(NOTES_DIR), path.dirname(file)).split(path.sep).join('/'),
            size: stats.size,
            modified: stats.mtime.toISOString(),
          };
        })
        .sort((a, b) => b.size - a.size);

      res.json({ orphans, totalSize: orphans.reduce((sum, item) => sum + item.size, 0), lockedNotes: 0 });
    } catch (error) {
      sendError(res, error);
    }
  });
}
