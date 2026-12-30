import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PDF_EXTS = new Set(['.pdf']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tiff', '.tif', '.gif']);
const MAX_EXTRACTED_CHARS = 250_000;
const OCR_TIMEOUT_MS = 25_000;

let cachedAvailability = null;

async function commandExists(cmd) {
  try {
    await execFileAsync(cmd, ['--version'], { timeout: 5000 });
    return true;
  } catch (err) {
    // pdftotext -v exits 0 or 99 depending on version; ENOENT means binary absent.
    return err?.code !== 'ENOENT';
  }
}

export async function detectOcrAvailability({ force = false } = {}) {
  if (cachedAvailability && !force) return cachedAvailability;
  const [pdf, image] = await Promise.all([
    commandExists('pdftotext'),
    commandExists('tesseract'),
  ]);
  cachedAvailability = { pdf, image };
  return cachedAvailability;
}

export function isOcrCandidate(name, mime = '') {
  const ext = path.extname(String(name || '')).toLowerCase();
  const m = String(mime || '').toLowerCase();
  return PDF_EXTS.has(ext) || IMAGE_EXTS.has(ext) || m === 'application/pdf' || (m.startsWith('image/') && !m.includes('svg'));
}

function normalizeExtractedText(raw) {
  return String(raw || '')
    .replace(/\u0000/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARS);
}

/**
 * Extracts searchable text from a PDF (`pdftotext`) or raster image (`tesseract`).
 * Gracefully returns `{ text: '', status: 'unavailable' }` when system binaries
 * are not installed.
 */
export async function extractAttachmentText({ filePath = '', buffer = null, name = '', mime = '', availability = null } = {}) {
  if (!isOcrCandidate(name, mime)) return { text: '', status: 'skipped' };
  const avail = availability || await detectOcrAvailability();
  const ext = path.extname(String(name || '')).toLowerCase() || (mime === 'application/pdf' ? '.pdf' : '.png');
  const isPdf = PDF_EXTS.has(ext) || String(mime || '').toLowerCase() === 'application/pdf';

  if (isPdf && !avail.pdf) return { text: '', status: 'unavailable' };
  if (!isPdf && !avail.image) return { text: '', status: 'unavailable' };

  let targetPath = filePath;
  let tempDir = '';
  try {
    if (!targetPath) {
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { text: '', status: 'empty' };
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monos-ocr-'));
      targetPath = path.join(tempDir, `input${ext}`);
      await fs.writeFile(targetPath, buffer);
    }

    if (isPdf) {
      const { stdout } = await execFileAsync('pdftotext', ['-enc', 'UTF-8', targetPath, '-'], {
        timeout: OCR_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      });
      const text = normalizeExtractedText(stdout);
      return { text, status: text ? 'ok' : 'empty' };
    }

    try {
      const { stdout } = await execFileAsync('tesseract', [targetPath, 'stdout', '-l', 'rus+eng', '--psm', '3'], {
        timeout: OCR_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      });
      const text = normalizeExtractedText(stdout);
      return { text, status: text ? 'ok' : 'empty' };
    } catch (err) {
      if (err?.code === 'ENOENT') return { text: '', status: 'unavailable' };
      // Fallback to English-only if Russian tessdata is absent.
      const { stdout } = await execFileAsync('tesseract', [targetPath, 'stdout', '-l', 'eng', '--psm', '3'], {
        timeout: OCR_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      });
      const text = normalizeExtractedText(stdout);
      return { text, status: text ? 'ok' : 'empty' };
    }
  } catch {
    return { text: '', status: 'error' };
  } finally {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
