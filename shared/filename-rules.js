import path from 'node:path';

export const FORBIDDEN_NAME_CHARS = /[<>:"/\\|?*]/;
export const FORBIDDEN_NAME_CHARACTERS = '< > : " / \\ | ? *';
export const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
export const MAX_NAME_BYTES = 200;

export function hasForbiddenChar(value) {
  if (FORBIDDEN_NAME_CHARS.test(value)) return true;
  for (const char of String(value)) {
    const code = char.codePointAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function fileNameProblem(name) {
  if (typeof name !== 'string' || name.trim() === '') return 'empty';
  if (hasForbiddenChar(name)) return 'forbidden-characters';
  if (/[. ]$/.test(name)) return 'edge-dot-or-space';
  if (name.startsWith('.')) return 'hidden';
  if (RESERVED_WINDOWS_NAME.test(name.replace(/\.[^.]*$/, ''))) return 'reserved';
  if (Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES) return 'too-long';
  return null;
}

export function truncateUtf8(str, maxBytes) {
  let out = '';
  let bytes = 0;
  for (const ch of String(str ?? '')) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (bytes + b > maxBytes) break;
    out += ch;
    bytes += b;
  }
  return out;
}

export function sanitizeSegment(raw, fallback = 'untitled', maxBytes = 180) {
  let cleaned = String(raw ?? '')
    .replace(/[\\/?%*:|"<>\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  if (RESERVED_WINDOWS_NAME.test(cleaned.replace(/\.[^.]*$/, ''))) cleaned = `_${cleaned}`;
  cleaned = truncateUtf8(cleaned, maxBytes).replace(/[. ]+$/, '').trim();
  return cleaned || fallback;
}

export function sanitizeAttachmentFilename(raw, fallbackExt = '', fallbackStem = 'attachment') {
  const base = path.posix.basename(String(raw ?? '').replace(/\\/g, '/'));
  const cleanFallback = String(fallbackExt || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  const normFallback = cleanFallback ? (cleanFallback.startsWith('.') ? cleanFallback : `.${cleanFallback}`) : '';
  const origExt = path.posix.extname(base);
  const rawExt = origExt.replace(/[^\w.]/g, '').toLowerCase();
  const ext = (rawExt && rawExt !== '.' && rawExt.length <= 16) ? rawExt : normFallback;
  const stem = origExt ? base.slice(0, base.length - origExt.length) : base;
  const maxStemBytes = Math.max(16, 175 - Buffer.byteLength(ext, 'utf8'));
  const safeStem = sanitizeSegment(stem, fallbackStem, maxStemBytes).replace(/\s+/g, '-').replace(/[. ]+$/, '');
  return `${safeStem || fallbackStem}${ext}`;
}

export function encodeMarkdownAttPath(name) {
  const enc = encodeURIComponent(String(name ?? '')).replace(/\(/g, '%28').replace(/\)/g, '%29');
  return `_attachments/${enc}`;
}
