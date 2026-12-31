import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

export const THUMB_MIN = 64;
export const THUMB_MAX = 1600;
const PDF_TIMEOUT_MS = 10_000;
const THUMB_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.tiff', '.tif', '.bmp']);
const thumbsInFlight = new Map();

let pdftoppmAvailable = null;

async function hasPdftoppm() {
  if (pdftoppmAvailable !== null) return pdftoppmAvailable;
  try {
    await execFileAsync('pdftoppm', ['-v'], { timeout: 2000 });
    pdftoppmAvailable = true;
  } catch (err) {
    // `pdftoppm -v` prints version on stderr and exits 0 on Debian poppler-utils;
    // ENOENT means binary is missing.
    pdftoppmAvailable = err?.code !== 'ENOENT';
  }
  return pdftoppmAvailable;
}

export function clampThumbWidth(rawWidth) {
  const parsed = Number.parseInt(String(rawWidth ?? ''), 10);
  if (!Number.isFinite(parsed)) return 480;
  return Math.min(THUMB_MAX, Math.max(THUMB_MIN, parsed));
}

export function buildThumbCacheKey({ blobId, modified = 0, width }) {
  return `${safeCacheSegment(blobId)}-${Number(modified || 0)}-${clampThumbWidth(width)}`;
}

function safeCacheSegment(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
}

function writeAtomic(filePath, buffer) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

async function renderPdfFirstPage(sourceBufferOrPath, width) {
  if (!(await hasPdftoppm())) return null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-pdf-thumb-'));
  try {
    const inputPdf = typeof sourceBufferOrPath === 'string'
      ? sourceBufferOrPath
      : path.join(tmpDir, 'input.pdf');
    if (Buffer.isBuffer(sourceBufferOrPath)) {
      fs.writeFileSync(inputPdf, sourceBufferOrPath);
    }
    const outPrefix = path.join(tmpDir, 'page');
    await execFileAsync(
      'pdftoppm',
      ['-png', '-f', '1', '-l', '1', '-scale-to', String(width), '-singlefile', inputPdf, outPrefix],
      { timeout: PDF_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
    );
    const pngPath = `${outPrefix}.png`;
    if (!fs.existsSync(pngPath)) return null;
    return await sharp(pngPath).webp({ quality: 80 }).toBuffer();
  } catch {
    return null;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Renders a WebP thumbnail buffer without touching any local cache directory.
 * Used directly by the dedicated background worker and by `getAttachmentThumbnail`.
 */
export async function generateAttachmentThumbnail({
  blobPath = null,
  readBuffer,
  name,
  width: rawWidth,
}) {
  const ext = path.extname(String(name ?? '')).toLowerCase();
  if (ext === '.svg') return { kind: 'original' };
  const isPdf = ext === '.pdf';
  if (!isPdf && !RASTER_EXTS.has(ext)) return { kind: 'original' };

  const width = clampThumbWidth(rawWidth);
  try {
    let outBuffer = null;
    if (isPdf) {
      const input = blobPath && fs.existsSync(blobPath)
        ? blobPath
        : (typeof readBuffer === 'function' ? await readBuffer() : null);
      if (!input) return { kind: 'none' };
      outBuffer = await renderPdfFirstPage(input, width);
      if (!outBuffer) return { kind: 'none' };
    } else {
      const input = blobPath && fs.existsSync(blobPath)
        ? blobPath
        : (typeof readBuffer === 'function' ? await readBuffer() : null);
      if (!input) return { kind: 'original' };
      const image = sharp(input, { failOn: 'none' }).rotate();
      const meta = await image.metadata().catch(() => null);
      if (!meta?.width) return { kind: 'original' };
      outBuffer = await image
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: width > 800 ? 82 : 80 })
        .toBuffer();
    }
    return { kind: 'resized', data: outBuffer, mime: 'image/webp', width };
  } catch {
    return isPdf ? { kind: 'none' } : { kind: 'original' };
  }
}

/**
 * Generates or returns a cached WebP thumbnail for raster images and PDFs.
 * Returns:
 *   - `{ kind: 'resized', data: Buffer, mime: 'image/webp' }` on resize/render
 *   - `{ kind: 'original' }` for SVG or non-previewable non-PDF files
 *   - `{ kind: 'none' }` when a PDF preview could not be rendered
 */
export async function getAttachmentThumbnail({
  blobPath = null,
  readBuffer,
  name,
  width: rawWidth,
  cacheDir = '',
  cacheKey = '',
}) {
  const ext = path.extname(String(name ?? '')).toLowerCase();
  if (ext === '.svg') return { kind: 'original' };
  const isPdf = ext === '.pdf';
  if (!isPdf && !RASTER_EXTS.has(ext)) return { kind: 'original' };

  const width = clampThumbWidth(rawWidth);
  const safeKey = cacheKey ? `${safeCacheSegment(cacheKey)}-${width}.webp` : '';
  const targetPath = cacheDir && safeKey ? path.join(cacheDir, safeKey) : '';

  if (targetPath && fs.existsSync(targetPath)) {
    try {
      return { kind: 'resized', data: fs.readFileSync(targetPath), mime: 'image/webp', width };
    } catch {
      // fall through and regenerate
    }
  }

  const flightKey = targetPath || `${cacheKey || name}:${width}`;
  const existingJob = thumbsInFlight.get(flightKey);
  if (existingJob) return existingJob;

  const job = generateAttachmentThumbnail({ blobPath, readBuffer, name, width })
    .then((res) => {
      if (res.kind === 'resized' && targetPath && res.data) {
        try {
          writeAtomic(targetPath, res.data);
        } catch {
          // non-fatal cache write failure
        }
      }
      return res;
    })
    .finally(() => { thumbsInFlight.delete(flightKey); });

  thumbsInFlight.set(flightKey, job);
  return job;
}

export function purgeOldThumbnails(cacheDir, maxAgeMs = THUMB_MAX_AGE_MS) {
  if (!cacheDir || !fs.existsSync(cacheDir)) return 0;
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  try {
    for (const name of fs.readdirSync(cacheDir)) {
      const full = path.join(cacheDir, name);
      try {
        const stat = fs.statSync(full);
        if (stat.isFile() && stat.mtimeMs < cutoff && stat.atimeMs < cutoff) {
          fs.unlinkSync(full);
          removed += 1;
        }
      } catch {
        // ignore per-file race
      }
    }
  } catch {
    // ignore missing dir
  }
  return removed;
}
