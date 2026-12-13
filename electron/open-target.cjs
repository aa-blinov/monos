// A path a note names: the system opens a file with the app it belongs to, and shows a folder in Finder.
//
// The page cannot open anything by itself, and the shell must not open everything it is handed: this module
// decides what a path is before the shell touches it. It answers in kinds rather than in paths, so the page
// can say the truth — "not found" is not "refused".

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// What a double click *runs* rather than opens. A note from someone else's vault may name one of these, and
// a click in the text would be the click that starts it: those are shown in Finder, never opened.
const RUNNABLE_EXTENSIONS = new Set([
  '.command', '.sh', '.bash', '.zsh', '.fish', '.csh', '.ksh', '.tool', '.terminal', '.workflow', '.scpt',
  '.app', '.exe', '.bat', '.cmd', '.com', '.ps1', '.jar', '.appimage', '.desktop', '.lnk', '.vbs', '.scr',
]);

/** `file:///Users/me/a%20b.pdf` is the same file as `/Users/me/a b.pdf`. */
function fromFileUrl(value) {
  if (!/^file:\/\//i.test(value)) return value;
  try {
    return decodeURIComponent(new URL(value).pathname);
  } catch {
    return '';
  }
}

/**
 * What the path names, and how the shell should open it.
 *
 * - `folder` — Finder.
 * - `file` — the system's application for that kind of file.
 * - `script` — Finder too: showing it is honest, running it on a click is not.
 *
 * A path that does not exist is `missing`; one that is neither absolute nor an app path (`notes/…`) is
 * `invalid`. Both are answers the page can show, not exceptions.
 *
 * @param {string} notesDir the notes folder, for paths written as `notes/Foo.md`
 * @param {string} raw the path as the note holds it
 * @returns {{ ok: true, kind: 'file'|'folder'|'script', path: string } | { ok: false, code: 'missing'|'invalid' }}
 */
function resolveOpenTarget(notesDir, raw) {
  let value = String(raw ?? '').trim();
  if (!value || value.includes('\0')) return { ok: false, code: 'invalid' };
  value = fromFileUrl(value);
  if (!value) return { ok: false, code: 'invalid' };
  if (value === '~') value = os.homedir();
  else if (value.startsWith('~/')) value = path.join(os.homedir(), value.slice(2));

  if (!path.isAbsolute(value)) {
    const appPath = value.replace(/\\/g, '/').replace(/\/+$/, '');
    if (appPath !== 'notes' && !appPath.startsWith('notes/')) return { ok: false, code: 'invalid' };
    if (!notesDir) return { ok: false, code: 'invalid' };
    value = appPath === 'notes' ? notesDir : path.resolve(notesDir, appPath.slice('notes/'.length));
    // `notes/../../etc/passwd` is not an app path with a detour: it is a path that left the folder, and a
    // path written as `notes/…` means a file in the notes.
    const inside = path.relative(path.resolve(notesDir), path.resolve(value));
    if (inside.startsWith('..') || path.isAbsolute(inside)) return { ok: false, code: 'invalid' };
  }

  let stats;
  try {
    stats = fs.statSync(value);
  } catch {
    return { ok: false, code: 'missing' };
  }
  const full = path.resolve(value);
  if (stats.isDirectory()) return { ok: true, kind: 'folder', path: full };
  if (RUNNABLE_EXTENSIONS.has(path.extname(full).toLowerCase())) return { ok: true, kind: 'script', path: full };
  return { ok: true, kind: 'file', path: full };
}

module.exports = { resolveOpenTarget, RUNNABLE_EXTENSIONS };
