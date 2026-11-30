// How a folder is shown to a person.
//
// The notes folder is a place on this computer, and the interface printed it as the operating system holds it:
// `/Users/name/Documents/Monos/notes`. That is precise and unreadable, and a path through `/var/folders/…` reads as
// "your notes are in a temporary folder" even when the folder is the person's own. So the line shows the last steps
// and lets the tooltip carry the rest.

const SEPARATOR = '/';

/**
 * `~/Documents/Monos/notes` instead of `/Users/name/Documents/Monos/notes`.
 *
 * @param {string} path
 * @param {string} [home] the home directory, when the caller knows it
 * @returns {string}
 */
export function shortenHomePath(path, home = '') {
  const value = String(path ?? '');
  if (!value) return '';
  const homeDir = String(home ?? '').replace(/\/+$/, '');
  if (homeDir && (value === homeDir || value.startsWith(`${homeDir}${SEPARATOR}`))) {
    return `~${value.slice(homeDir.length)}`;
  }
  return value;
}

/**
 * The last steps of a path, with the front cut by `…` when the whole thing is too long to read in one line.
 * Short paths come back untouched: cutting `~/Notes` would lose more than it saves.
 *
 * @param {string} path
 * @param {{ home?: string, maxLength?: number, keep?: number }} [options]
 * @returns {string}
 */
export function readablePath(path, { home = '', maxLength = 44, keep = 2 } = {}) {
  const value = shortenHomePath(path, home);
  if (!value) return '';
  if (value.length <= maxLength) return value;
  const parts = value.split(SEPARATOR).filter(Boolean);
  if (parts.length <= keep) return value;
  const tail = parts.slice(-keep).join(SEPARATOR);
  return `${value.startsWith('~') ? '~/…' : '…'}${SEPARATOR}${tail}`;
}

/**
 * The last steps of a path and nothing else: `Monos/notes` rather than `…/monos-e2e-ABU5ND/notes`.
 *
 * A strip of settings has a line, not a box: a path with its front cut by `…` reads there as a file that failed to
 * open, and the full path belongs in the section that can copy it.
 *
 * @param {string} path
 * @param {{ keep?: number }} [options]
 * @returns {string}
 */
export function pathTail(path, { keep = 2 } = {}) {
  const value = String(path ?? '');
  if (!value) return '';
  const parts = value.split(SEPARATOR).filter(Boolean);
  if (!parts.length) return value;
  return parts.slice(-keep).join(SEPARATOR);
}
