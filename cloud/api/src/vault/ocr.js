import { execFile, spawn } from 'node:child_process';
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

async function commandExists(cmd, args = ['--version']) {
  try {
    await execFileAsync(cmd, args, { timeout: 5000 });
    return { ok: true, transient: false };
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'EACCES') return { ok: false, transient: false };
    if (err?.killed || err?.code === 'ETIMEDOUT') return { ok: false, transient: true };
    // Poppler pdftotext -v writes version to stderr and exits 0 or 99 depending on distro.
    return { ok: true, transient: false };
  }
}

export async function detectOcrAvailability({ force = false } = {}) {
  if (cachedAvailability && !force) return cachedAvailability;
  const [pdf, image] = await Promise.all([
    commandExists('pdftotext', ['-v']),
    commandExists('tesseract', ['--version']),
  ]);
  const result = { pdf: pdf.ok, image: image.ok };
  if (!pdf.transient && !image.transient) {
    cachedAvailability = result;
  }
  return result;
}

function runPdfToTextBounded(targetPath) {
  return new Promise((resolve, reject) => {
    const child = spawn('pdftotext', ['-enc', 'UTF-8', targetPath, '-'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(reject, new Error('pdftotext_timeout'));
    }, OCR_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.length >= MAX_EXTRACTED_CHARS * 2) {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        finish(resolve, out.slice(0, MAX_EXTRACTED_CHARS * 2));
      }
    });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code) => {
      if (code === 0 || out.length > 0) finish(resolve, out);
      else finish(reject, new Error(`pdftotext_exit_${code}`));
    });
  });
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
      const stdout = await runPdfToTextBounded(targetPath);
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
      const stderr = String(err?.stderr || '');
      const missingRus = !err?.killed && /Error opening data file.*rus|Failed loading language 'rus'/i.test(stderr);
      if (!missingRus) return { text: '', status: 'error' };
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
