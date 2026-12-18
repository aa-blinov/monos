// A path a note names: the system opens a file with the app it belongs to, and shows a folder in Finder.
//
// The page cannot open anything by itself, and the shell must not open everything it is handed: this module
// decides what a path is before the shell touches it. It answers in kinds rather than in paths, so the page
// can say the truth — "not found" is not "refused".

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

// What a double click *runs* rather than opens. A note from someone else's vault may name one of these, and
// a click in the text would be the click that starts it: those are shown in Finder, never opened.
const RUNNABLE_EXTENSIONS = new Set([
  '.command', '.sh', '.bash', '.zsh', '.fish', '.csh', '.ksh', '.tool', '.terminal', '.workflow', '.scpt',
  '.app', '.exe', '.bat', '.cmd', '.com', '.ps1', '.jar', '.appimage', '.desktop', '.lnk', '.vbs', '.scr',
  '.pkg', '.mpkg', '.dmg', '.msi', '.msp', '.hta', '.jse', '.jsf', '.wsf', '.wsh', '.cpl', '.inf', '.reg',
  '.url', '.gadget', '.deb', '.rpm', '.apk', '.bin', '.run', '.out', '.elf',
]);

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** The extension the shell will act on: from the name as written, with Windows' trailing dots/spaces and
 * NTFS alternate-stream suffixes (`evil.exe.`, `file.bat:hidden`) taken off before judging it. */
function extensionOf(target) {
  let base = path.basename(target);
  if (process.platform === 'win32') base = base.replace(/:.*$/, '').replace(/[. ]+$/, '');
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/** `file:///Users/me/a%20b.pdf` is the same file as `/Users/me/a b.pdf`. */
function fromFileUrl(value) {
  if (!/^file:\/\//i.test(value)) return value;
  try {
    // fileURLToPath, not URL.pathname: on Windows the pathname keeps a leading slash
    // ("/C:/…") that no stat can find, so every file:// path in a note read as missing there.
    return fileURLToPath(value);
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
    // path written as `notes/…` means a file in the notes. The same by real path: a link inside the folder
    // that leads out is not a note's file either, whatever its name looks like.
    if (!isInside(path.resolve(notesDir), path.resolve(value))) return { ok: false, code: 'invalid' };
    try {
      if (!isInside(fs.realpathSync(notesDir), fs.realpathSync(value))) return { ok: false, code: 'invalid' };
    } catch {
      // Does not exist yet: the lexical verdict above stands, and the stat below answers missing.
    }
  }

  let stats;
  try {
    stats = fs.statSync(value);
  } catch {
    return { ok: false, code: 'missing' };
  }
  const full = path.resolve(value);
  // Judged by what the path really is, not by the name the note wrote: a link named `notes/run.md` whose
  // target is a shell script is a script, and a bundle directory (`Evil.app`) is one too — the runnable
  // check therefore comes before the directory one, and the extension comes from the real target.
  let realFull = full;
  try {
    realFull = fs.realpathSync(full);
  } catch {
    // Raced with a deletion between stat and realpath; the name as written is all that is left.
  }
  if (RUNNABLE_EXTENSIONS.has(extensionOf(realFull)) || RUNNABLE_EXTENSIONS.has(extensionOf(full))) {
    return { ok: true, kind: 'script', path: full };
  }
  if (stats.isDirectory()) return { ok: true, kind: 'folder', path: full };
  // No extension to judge: on POSIX an executable bit (or a shebang) is what the shell would run, and
  // `xdg-open` runs extensionless binaries — a click in a note must not be the click that starts one.
  if (process.platform !== 'win32' && !extensionOf(realFull) && !extensionOf(full)) {
    let runnable = Boolean(stats.mode & 0o111);
    if (!runnable) {
      try {
        const fd = fs.openSync(realFull, 'r');
        try {
          const head = Buffer.alloc(2);
          runnable = fs.readSync(fd, head, 0, 2, 0) === 2 && head[0] === 0x23 && head[1] === 0x21; // '#!'
        } finally {
          fs.closeSync(fd);
        }
      } catch { /* unreadable: judged a plain file below */ }
    }
    if (runnable) return { ok: true, kind: 'script', path: full };
  }
  return { ok: true, kind: 'file', path: full };
}

module.exports = { resolveOpenTarget, RUNNABLE_EXTENSIONS };
