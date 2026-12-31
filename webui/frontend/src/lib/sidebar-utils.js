/** True if `itemPath` equals `parentPath` or is nested below it. */
export function isSameOrDescendant(itemPath, parentPath) {
  return itemPath === parentPath || itemPath.startsWith(`${parentPath}/`);
}

/** Last segment of a `/`-separated path. */
export function basename(itemPath) {
  return itemPath.split('/').filter(Boolean).at(-1) || itemPath;
}

/** All segments except the last. Empty string for top-level. */
export function parentPath(itemPath) {
  const parts = String(itemPath || '').split('/').filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(0, -1).join('/');
}

/** Strip the `.md` extension from a note name string or `{ name, path }` object. */
export function displayNoteName(noteOrName = '') {
  const raw = typeof noteOrName === 'string'
    ? noteOrName
    : String(noteOrName?.name || noteOrName?.path?.split('/').pop() || '');
  return raw.replace(/\.md$/i, '');
}

/** Folder label for a recent note item, without `notes/` prefix or file name. */
export function recentPathLabel(note, fallback = '') {
  return String(note?.path || '')
    .replace(/^notes\/?/, '')
    .replace(/\/?[^/]*\.md$/i, '')
    .replace(/\/$/, '') || fallback;
}

/** Decide whether a quick note should be renamed before opening. */
export function resolveQuickNoteRename(currentName, newName, extension = '.md') {
  const ext = String(extension || '').toLowerCase();
  const stripExt = (s) => String(s ?? '').trim().replace(new RegExp(`${ext.replace('.', '\\.')}$`, 'i'), '').trim();
  const cur = stripExt(currentName);
  const next = stripExt(newName);
  if (!cur || !next || cur.toLowerCase() === next.toLowerCase()) return null;
  return `${next}${ext}`;
}

/** Strip `.md` from a file name (directories pass through unchanged). */
export function renameInputName(name = '', isDir = false) {
  return isDir ? name : displayNoteName(name);
}

/** Last `.xxx` segment, or '' if no extension. */
export function fileExtension(name = '') {
  const match = String(name || '').match(/(\.[^.]*)$/);
  return match ? match[1] : '';
}

/** Re-prefix `itemPath` from `oldPrefix` to `newPrefix`. */
export function replacePathPrefix(itemPath, oldPrefix, newPrefix) {
  if (itemPath === oldPrefix) return newPrefix;
  if (itemPath.startsWith(`${oldPrefix}/`)) {
    return `${newPrefix}${itemPath.slice(oldPrefix.length)}`;
  }
  return itemPath;
}
