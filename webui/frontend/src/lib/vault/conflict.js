// The Cloud stale-write boundary, as pure helpers. A 409 note_changed is never
// merged silently: the editor suspends saving and asks the person. A save-as-copy
// walks deterministic candidate names next to the original. Nothing here touches
// transport, the runtime or a store — the editor owns the sequencing.

/**
 * The candidate portable paths a conflict copy can take, in the order they are
 * tried: `Name (conflict copy).md`, then `Name (conflict copy 2).md` through the
 * limit. The folder and the extension are preserved, so the copy sits next to
 * the original it was made from.
 *
 * @param {string} portablePath the original's portable path (`Folder/Name.md`)
 * @param {number} [limit] how many candidates to produce (default 100)
 * @returns {string[]}
 */
export function copyPathCandidates(portablePath, limit = 100) {
  const path = String(portablePath ?? '');
  const slash = path.lastIndexOf('/');
  const folder = slash >= 0 ? path.slice(0, slash + 1) : '';
  const fileName = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = fileName.lastIndexOf('.');
  // A leading dot is a dotfile, not an extension: `.note` keeps its whole name.
  const hasExtension = dot > 0;
  const base = hasExtension ? fileName.slice(0, dot) : fileName;
  const extension = hasExtension ? fileName.slice(dot) : '';
  const count = Math.max(0, Math.floor(Number(limit) || 0));
  const candidates = [];
  for (let index = 1; index <= count; index += 1) {
    const suffix = index === 1 ? ' (conflict copy)' : ` (conflict copy ${index})`;
    candidates.push(`${folder}${base}${suffix}${extension}`);
  }
  return candidates;
}

/** The Cloud stale-write answer: 409 with code note_changed (and the currentVersion). */
export function isNoteChangedError(error) {
  return Boolean(error) && error.status === 409 && error.body?.code === 'note_changed';
}

/** The Cloud create answer when the candidate path is already taken: 409 note_exists. */
export function isNoteExistsError(error) {
  return Boolean(error) && error.status === 409 && error.body?.code === 'note_exists';
}

/** True when a rename or move collides with a note currently sitting in the Trash (409 code: trashed). */
export function isTrashedNameClash(error) {
  return error?.status === 409 && error?.body?.code === 'trashed';
}

/** The path a trashed note occupied (the rename destination in the same folder). */
export function clashPath(path, newName) {
  const parts = String(path || '').split('/');
  parts[parts.length - 1] = newName;
  return parts.join('/');
}
