import { CloudError } from '../errors.js';

// Portable note paths are relative, "/"-separated paths that name the same
// note on every supported OS. The per-segment rules port the Local file-name
// rules (webui/backend/utils.js fileNameProblem) without importing that
// module, which loads process-global Local config; Local and Cloud stay
// independent. Every failure throws one fixed, leak-free CloudError and the
// input is never echoed.
const FORBIDDEN_NAME_CHARS = /[<>:"/\\|?*]/;
const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const MAX_SEGMENT_BYTES = 200;
const MAX_PATH_BYTES = 1024;

function invalidPath() {
  return new CloudError(400, 'invalid_path', 'Invalid note path');
}

// The Local rules forbid the Windows-reserved punctuation above plus the C0
// control range and DEL; code points are checked directly so no escape
// sequences are needed here.
function hasForbiddenChar(segment) {
  if (FORBIDDEN_NAME_CHARS.test(segment)) return true;
  for (const char of segment) {
    const code = char.codePointAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

// True when one segment breaks the ported Local file-name rules or the
// path-level segment rules (empty, dot, traversal, hidden).
function segmentIsInvalid(segment) {
  if (segment === '' || segment.trim() === '') return true;
  if (segment === '.' || segment === '..') return true;
  if (segment.startsWith('.')) return true;
  if (hasForbiddenChar(segment)) return true;
  if (/[. ]$/.test(segment)) return true;
  if (RESERVED_WINDOWS_NAME.test(segment.replace(/\.[^.]*$/, ''))) return true;
  if (Buffer.byteLength(segment, 'utf8') > MAX_SEGMENT_BYTES) return true;
  return false;
}

// Returns the original valid string unchanged, or throws CloudError 400 with
// code 'invalid_path' and detail 'Invalid note path' without echoing the input.
export function validatePortableNotePath(input) {
  if (typeof input !== 'string' || input === '') throw invalidPath();
  if (Buffer.byteLength(input, 'utf8') > MAX_PATH_BYTES) throw invalidPath();
  // Absolute spellings and backslashes are not portable. Drive letters and
  // UNC paths also fail here: the drive colon is a forbidden character and a
  // UNC path starts with backslashes.
  if (input.startsWith('/') || input.includes('\\')) throw invalidPath();
  for (const segment of input.split('/')) {
    if (segmentIsInvalid(segment)) throw invalidPath();
  }
  // Notes are Markdown files; the lowercase suffix is the one canonical spelling.
  if (!input.endsWith('.md')) throw invalidPath();
  return input;
}

// Portable folder path: same segment rules as notes, without requiring '.md'.
export function validatePortableFolderPath(input) {
  if (typeof input !== 'string' || input === '') throw invalidPath();
  if (Buffer.byteLength(input, 'utf8') > MAX_PATH_BYTES) throw invalidPath();
  if (input.startsWith('/') || input.endsWith('/') || input.includes('\\')) throw invalidPath();
  for (const segment of input.split('/')) {
    if (segmentIsInvalid(segment)) throw invalidPath();
  }
  return input;
}

// Single attachment filename (no slashes, no hidden prefix, same Windows/control rules).
export function validateAttachmentName(input) {
  if (typeof input !== 'string' || input === '') throw new CloudError(400, 'invalid_path', 'Invalid attachment name');
  if (input.includes('/') || input.includes('\\') || segmentIsInvalid(input)) {
    throw new CloudError(400, 'invalid_path', 'Invalid attachment name');
  }
  return input;
}

// Portable attachment path: optional folder segments followed by `_attachments/<name>`.
export function validateAttachmentPath(input) {
  if (typeof input !== 'string' || input === '') throw new CloudError(400, 'invalid_path', 'Invalid attachment path');
  if (Buffer.byteLength(input, 'utf8') > MAX_PATH_BYTES) throw new CloudError(400, 'invalid_path', 'Invalid attachment path');
  if (input.startsWith('/') || input.includes('\\')) throw new CloudError(400, 'invalid_path', 'Invalid attachment path');
  const segments = input.split('/');
  if (segments.length < 2) throw new CloudError(400, 'invalid_path', 'Invalid attachment path');
  const fileName = segments[segments.length - 1];
  const dirSegment = segments[segments.length - 2];
  if (dirSegment !== '_attachments') throw new CloudError(400, 'invalid_path', 'Invalid attachment path');
  for (let i = 0; i < segments.length - 2; i += 1) {
    if (segmentIsInvalid(segments[i])) throw new CloudError(400, 'invalid_path', 'Invalid attachment path');
  }
  if (segmentIsInvalid(fileName)) throw new CloudError(400, 'invalid_path', 'Invalid attachment path');
  return input;
}

// Strip optional leading `notes/` UI prefix before validating a portable path.
export function stripNotesPrefix(value) {
  return String(value ?? '').replace(/^\/+/, '').replace(/^notes\/?/, '').replace(/\/+$/, '');
}

export function displayPathOf(portablePath) {
  const clean = stripNotesPrefix(portablePath);
  return clean ? `notes/${clean}` : 'notes';
}
