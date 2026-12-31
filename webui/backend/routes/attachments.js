import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import { NOTES_DIR } from '../config.js';
import { httpError } from '../utils.js';
import {
  MAX_ATTACHMENT_BYTES,
  assertAnyAttachmentPath,
  attachmentMimeForPath,
  isRenderableAttachment,
  listAttachments as listAttachmentsService,
  listAttachmentTrash,
  listOrphanAttachments,
  renameAttachment as renameAttachmentService,
  restoreAttachments,
  trashAttachments,
  uploadAttachment as uploadAttachmentService,
} from '../attachment-service.js';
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
        next(uploadError(error));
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
    } finally {
      // The copy beside the note is the file now; the temporary one is this request's rubbish.
      if (req.file?.path) fs.rmSync(req.file.path, { force: true });
    }
  });

  app.get('/api/attachments/thumb', async (req, res) => {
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
  });

  app.get('/api/attachments/raw', (req, res) => {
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
    // Anything that is not a picture or a PDF is handed over as a download and never drawn in the window.
    if (!isRenderableAttachment(fullPath)) {
      res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(fullPath))}`);
    }
    res.sendFile(fullPath);
  });

  app.post('/api/attachments/rename', (req, res) => {
    const { notePath, path: itemPath, newName } = req.body || {};
    res.json(renameAttachmentService({ notePath, path: itemPath, newName }));
  });
}

// Small copies for the Attachments page. A page of 60 cards must not load 60 originals (photos run to megabytes),
// so each card asks for a copy about its own size.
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

async function thumbnailFor(fullPath, width) {
  const nativeImage = await electronImage();
  if (!nativeImage) return null;
  const ext = path.extname(fullPath).toLowerCase();
  const isPdf = ext === '.pdf';
  if (!isPdf && !['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return null;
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
  app.post('/api/attachments/delete', (req, res) => {
    const requested = Array.isArray(req.body?.paths) ? req.body.paths : [];
    if (requested.length > 5000) throw httpError(413, 'Too many files at once');
    if (requested.length === 0) throw httpError(400, 'Nothing to delete');
    res.json(trashAttachments(requested));
  });

  app.get('/api/attachments/trash', (_req, res) => {
    res.json(listAttachmentTrash());
  });

  app.post('/api/attachments/restore', (req, res) => {
    res.json(restoreAttachments({ batch: req.body?.batch, paths: req.body?.paths }));
  });

  app.get('/api/attachments/all', (_req, res) => {
    res.json(listAttachmentsService());
  });

  app.get('/api/attachments/orphans', (_req, res) => {
    res.json(listOrphanAttachments());
  });
}
