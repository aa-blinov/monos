// Opening a path a note names.
//
// A note may point at a film, a folder, a report on the desktop — and a click should open it the way the
// system would, with the application that file belongs to or with the file manager for a folder. The page
// cannot do that itself: it asks the shell (`window.monosMenu.openPath`), which decides what the path is
// (electron/open-target.cjs) and answers `{ ok, kind }` or `{ ok: false, code }`.
//
// In a browser there is no shell. A file from the notes is then offered for download, which the raw
// address already does; a folder or a path of the person's own is out of reach, and the page says so.

import { rawAttachmentUrl, resolveMarkdownImagePath } from './attachments.js';
import { getVaultRuntime } from './vault/runtime.js';
import { capabilityRequired } from './vault/contract.js';

// Cloud has no local filesystem: the open-local-file action is absent from the
// UI there, and the wrapper refuses before touching the shell or the window.
// The read is non-throwing so the pre-vault Local contract (bare node tests,
// no runtime installed) keeps answering exactly as it always did; a configured
// runtime is always authoritative.
function cloudMode() {
  try {
    return getVaultRuntime().mode === 'cloud';
  } catch {
    return false;
  }
}

/**
 * The app path a path written in a note means: an absolute path, a home path and a `file://` address are
 * the person's own and stay as they are; `_attachments/Trip.mp4` is relative to the note that names it.
 *
 * @param {string} notePath the note the text is in, or '' for a path with no note
 * @param {string} raw the path as it was typed, a link's target or an attachment's name
 */
export function resolveLocalFilePath(notePath, raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (/^(~\/|file:\/\/|[A-Za-z]:[\\/])/i.test(value)) return value;
  return resolveMarkdownImagePath(notePath, value);
}

/**
 * Open `appPath` — an app path (`notes/…`) or a path of the person's own.
 *
 * @param {string} appPath
 * @param {{ shell?: { openPath?: (path: string) => Promise<object> }, win?: Window }} [deps] for tests
 * @returns {Promise<{ ok: boolean, kind?: string, code?: string }>}
 */
export async function openLocalPath(appPath, { shell = globalThis.window?.monosMenu, win = globalThis.window } = {}) {
  if (cloudMode()) throw capabilityRequired('localFiles');
  const path = String(appPath || '').trim();
  if (!path) return { ok: false, code: 'invalid' };
  if (!shell?.openPath) {
    // A file inside the notes can still be reached: the address hands it over as a download.
    if (!path.replace(/\\/g, '/').startsWith('notes/')) return { ok: false, code: 'unavailable' };
    const opened = win?.open?.(rawAttachmentUrl(path), '_blank', 'noopener');
    if (!opened) return { ok: false, code: 'unavailable' };
    return { ok: true, kind: 'download' };
  }
  try {
    return await shell.openPath(path);
  } catch {
    return { ok: false, code: 'failed' };
  }
}

/**
 * What to tell the person when the path did not open, or '' when it did. The words come from the
 * interface's strings, so both languages say the same three things.
 */
export function openFailureText(result, words) {
  if (!result || result.ok) return '';
  if (result.code === 'missing') return words?.missing || '';
  if (result.code === 'unavailable') return words?.unavailable || '';
  return words?.refused || '';
}
