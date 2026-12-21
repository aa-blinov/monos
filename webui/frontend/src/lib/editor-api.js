import { get as readStore } from 'svelte/store';
import { replaceTabs, tabsToSpaces } from './tabs.js';
import { get, post, put, del } from './api/client.js';
import { getVaultRuntime } from './vault/runtime.js';
import { baseVersionRequired, capabilityRequired } from './vault/contract.js';

// The editor's transport wrappers. The configured vault runtime decides which
// store a call reaches, and the whole ref is the identity — the notes/… path in
// Local (id === path), the note UUID in Cloud (`path` is display-only there and
// never authorizes a request). The mode check is load-bearing: Cloud shares the
// notes.* capability names, so a capability check alone would let a Cloud
// runtime reach a Local URL. There is no unconfigured Local fallback: every
// transport reads the explicit runtime at call time and fails before fetch when
// it is absent.

/** The Local transport path of a ref: a string passes through, a ref gives its display path. */
function localPathOf(ref) {
  if (typeof ref === 'string') return ref;
  return String(ref?.path ?? ref?.id ?? '');
}

/** Local-only surfaces fail closed before any fetch: Local mode AND the capability. */
function requireLocalCapability(name) {
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'local' || !runtime.capabilities.includes(name)) {
    throw capabilityRequired(name);
  }
}

/** The Cloud update guard, mirrored from the adapter: null/undefined/empty fail before transport. */
function requireBaseVersion(baseVersion) {
  if (baseVersion === null || baseVersion === undefined || baseVersion === '') {
    throw baseVersionRequired();
  }
}

export const loadFileContent = (ref) => {
  const runtime = getVaultRuntime();
  if (runtime?.mode === 'cloud') {
    // One readNote answers content, version and info together.
    return runtime.adapter.readNote(ref).then((snapshot) => ({
      ...snapshot,
      version: snapshot?.version ?? snapshot?.ref?.version ?? null,
    }));
  }
  return get('/api/file', { path: localPathOf(ref) });
};

export const loadFileInfo = (ref) => {
  const runtime = getVaultRuntime();
  if (runtime?.mode === 'cloud') {
    return runtime.adapter.readNote(ref).then((snapshot) => snapshot?.info ?? null);
  }
  return get('/api/file-info', { path: localPathOf(ref) });
};

export const loadCategoriesRequest = async () => {
  requireLocalCapability('tags.list');
  return get('/api/categories');
};
export const loadBacklinksRequest = async (filePath) => {
  requireLocalCapability('links.resolve');
  return get('/api/notes/backlinks', { path: filePath });
};
export const loadUnlinkedMentionsRequest = async (filePath) => {
  requireLocalCapability('links.resolve');
  return get('/api/notes/unlinked-mentions', { path: filePath });
};
export const loadNeighborsRequest = async (filePath) => {
  requireLocalCapability('map');
  return get('/api/notes/neighbors', { path: filePath });
};
// Turns the first plain mention of `targetPath` inside `sourcePath` into a link to it.
export const linkMentionRequest = async (sourcePath, targetPath) => {
  requireLocalCapability('links.resolve');
  return post('/api/notes/link-mention', { target: targetPath }, { query: { path: sourcePath } });
};
export const loadBrokenLinksRequest = async () => {
  requireLocalCapability('links.resolve');
  return get('/api/notes/broken-links');
};
// Locking (opt-in): a note is sealed with a passphrase and opened for the session with the same one.
export const lockNoteRequest = async (ref, passphrase) => {
  requireLocalCapability('locks');
  return post('/api/file/lock', { passphrase }, { query: { path: localPathOf(ref) } });
};
export const unlockNoteRequest = async (ref, passphrase) => {
  requireLocalCapability('locks');
  return post('/api/file/unlock', { passphrase }, { query: { path: localPathOf(ref) } });
};
export const relockNoteRequest = async (ref) => {
  requireLocalCapability('locks');
  return post('/api/file/relock', null, { query: { path: localPathOf(ref) } });
};
export const unprotectNoteRequest = async (ref, passphrase) => {
  requireLocalCapability('locks');
  return post('/api/file/unprotect', { passphrase }, { query: { path: localPathOf(ref) } });
};
// Writes the notes as a static site into `<target>/monos-site`. Nothing leaves the computer.
export const publishSiteRequest = async (target, folder = '') => {
  requireLocalCapability('localPublish');
  return post('/api/publish', { target, folder });
};
export const loadLanAccessRequest = async () => {
  requireLocalCapability('lan');
  return get('/api/lan');
};
export const setLanAccessRequest = async (enabled) => {
  requireLocalCapability('lan');
  return put('/api/lan', { enabled });
};
export const regenerateLanTokenRequest = async () => {
  requireLocalCapability('lan');
  return post('/api/lan/token', null);
};
export const loadMcpRequest = async () => {
  requireLocalCapability('mcp');
  return get('/api/mcp');
};
export const setMcpEnabledRequest = async (enabled) => {
  requireLocalCapability('mcp');
  return put('/api/mcp', { enabled });
};
export const regenerateMcpTokenRequest = async () => {
  requireLocalCapability('mcp');
  return post('/api/mcp/token', null);
};
export const loadStorageRequest = async () => {
  requireLocalCapability('settings.sync');
  return get('/api/storage');
};
export const chooseNotesFolderRequest = async () => {
  requireLocalCapability('settings.sync');
  return post('/api/storage/folder', {});
};
export const forgetNotesFolderRequest = async () => {
  requireLocalCapability('settings.sync');
  return del('/api/storage/folder');
};
export const loadMaintenanceRequest = async () => {
  requireLocalCapability('settings.sync');
  return get('/api/notes/maintenance');
};
export const loadConflictCopyPreview = async (ref) => {
  requireLocalCapability('history');
  return get('/api/notes/conflict-copy', { path: localPathOf(ref) });
};
export const applyConflictCopyMerge = async (ref, content, originalVersion, copyVersion) => {
  requireLocalCapability('history');
  return post('/api/notes/conflict-copy/apply', {
    path: localPathOf(ref),
    content,
    original_version: originalVersion,
    copy_version: copyVersion,
  });
};
// Sets one custom property of the note, or removes it with { key, remove: true }. Answers with the new list.
export const setPropertyRequest = async (ref, body) => {
  requireLocalCapability('notes.properties');
  return put('/api/file/property', body, { query: { path: localPathOf(ref) } });
};
// The notes as property rows, filtered by the search syntax (`prop:status=done`) and sorted by a column.
export const loadPropertyTableRequest = async ({ query = '', sort = 'modified', dir = 'desc' } = {}) => {
  requireLocalCapability('notes.properties');
  return get('/api/notes/table', { query, sort, dir });
};
export const resolveWikiLink = async (name) => {
  requireLocalCapability('links.resolve');
  return get('/api/notes/resolve-link', { name });
};
export const loadTrashNotesRequest = async () => {
  requireLocalCapability('trash');
  return get('/api/notes/trash', { limit: 200 });
};

export const touchNoteRequest = async (ref) => {
  requireLocalCapability('trash');
  return post('/api/notes/touch', null, { query: { path: localPathOf(ref) } });
};
export const restoreNoteRequest = async (ref) => {
  requireLocalCapability('trash');
  return post('/api/notes/restore', null, { query: { path: localPathOf(ref) } });
};

/**
 * `baseVersion` is the version of the text the edit started from (from loading or the last save). The server
 * refuses the save with 409 and the text on disk when the file has changed since, so a sync's edit is never
 * written over. Without it the save is not checked. In Cloud every update carries it: an empty one fails
 * client-side with base_version_required before anything is sent.
 */
export const saveFileContent = async (ref, rawContent, baseVersion = '') => {
  // "Tabs to spaces" (Settings → Editor): the file is written with spaces, outside fenced code.
  const content = replaceTabs(rawContent, readStore(tabsToSpaces));
  const runtime = getVaultRuntime();
  if (runtime?.mode === 'cloud') {
    requireBaseVersion(baseVersion);
    return runtime.adapter.updateNote(ref, { content, baseVersion });
  }
  return post('/api/file', baseVersion ? { content, base_version: baseVersion } : { content }, { query: { path: localPathOf(ref) } });
};

// A keepalive request outlives the page that sent it, but the browser caps its body at 64 KiB.
export const LEAVING_SAVE_LIMIT = 60 * 1024;

/**
 * Hand the text to the browser for the moment the page goes away, when nothing that waits for an answer is of any
 * use. Answers whether it was sent: a text too long for a keepalive request is left to the "leave this page?"
 * question that the browser asks while the note is unsaved. In Cloud the leave-save is the same versioned
 * updateNote with keepalive, so an empty base version refuses before anything is sent.
 */
export function saveFileContentOnLeave(ref, rawContent, baseVersion = '') {
  const content = replaceTabs(rawContent, readStore(tabsToSpaces));
  const runtime = getVaultRuntime();
  if (runtime?.mode === 'cloud') {
    requireBaseVersion(baseVersion);
    const body = JSON.stringify({ content, baseVersion });
    // The keepalive quota is in bytes, not UTF-16 code units. Cyrillic text can be twice as large
    // as body.length suggests, so checking characters let an oversized request fail silently.
    const byteLength = new TextEncoder().encode(body).length;
    if (byteLength > LEAVING_SAVE_LIMIT || typeof fetch !== 'function') return false;
    runtime.adapter.updateNote(ref, { content, baseVersion, keepalive: true }).catch(() => {});
    return true;
  }
  const body = JSON.stringify(baseVersion ? { content, base_version: baseVersion } : { content });
  const byteLength = new TextEncoder().encode(body).length;
  if (byteLength > LEAVING_SAVE_LIMIT || typeof fetch !== 'function') return false;
  try {
    fetch(`/api/file?path=${encodeURIComponent(localPathOf(ref))}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export const saveFileMetadata = async (ref, payload) => {
  const runtime = getVaultRuntime();
  if (runtime?.mode === 'cloud') {
    // The Local payload's base_version is the Cloud baseVersion; the frontmatter
    // the metadata saver already upserted into content carries title/tags.
    const baseVersion = payload?.base_version;
    requireBaseVersion(baseVersion);
    return runtime.adapter.updateNote(ref, { content: payload?.content, baseVersion }).then((saved) => ({
      title: payload?.title,
      tags: payload?.tags,
      content: payload?.content,
      version: saved?.version ?? null,
      modified: saved?.modified ?? null,
    }));
  }
  return put('/api/file/metadata', payload, { query: { path: localPathOf(ref) } });
};

export const setItemColorRequest = async (ref, color) => {
  requireLocalCapability('notes.color');
  return post('/api/directory/icon', { color }, { query: { path: localPathOf(ref) } });
};

export const deleteFileRequest = async (ref) => {
  requireLocalCapability('trash');
  return del('/api/file', { query: { path: localPathOf(ref) } });
};
export const deleteFilePermanentlyRequest = async (ref) => {
  requireLocalCapability('trash');
  return del('/api/file', { query: { path: localPathOf(ref), permanent: 1 } });
};

export const uploadAttachment = async (noteRef, file, name = file?.name) => {
  requireLocalCapability('attachments');
  const form = new FormData();
  if (name) form.append('name', name);
  form.append('file', file, name || file.name);
  return post('/api/attachments', form, { query: { notePath: localPathOf(noteRef) } });
};

export const renameAttachment = async (noteRef, attachmentPath, newName) => {
  requireLocalCapability('attachments');
  return post('/api/attachments/rename', { notePath: localPathOf(noteRef), path: attachmentPath, newName });
};

export const saveSettingsRequest = async (payload) => {
  requireLocalCapability('settings.sync');
  return post('/api/settings', payload);
};

/**
 * Копия заметки рядом с оригиналом. `suffix` — слово в имени копии на языке интерфейса («copy» / «копия»):
 * без него сервер берёт нейтральное английское.
 */
export const duplicateNoteRequest = async (filePath, suffix = '') => {
  requireLocalCapability('notes.create');
  return post('/api/notes/duplicate', suffix ? { suffix } : null, { query: { path: filePath } });
};

/**
 * Массовое действие над тегами: добавить или снять тег у списка заметок.
 * Бэкенд переписывает только ключ `tags`, остальные строки шапки остаются.
 */
export const bulkTagRequest = async (paths, tag, remove = false) => {
  requireLocalCapability('tags.list');
  return post('/api/notes/bulk-tag', { paths, tag, remove });
};
