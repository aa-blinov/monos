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

/** Check whether we are in Cloud mode with `name` granted; otherwise enforce Local mode + `name`. */
function cloudRuntimeFor(name) {
  const runtime = getVaultRuntime();
  if (runtime.mode === 'cloud') {
    runtime.adapter.requireCapability(name);
    return runtime;
  }
  if (runtime.mode !== 'local' || !runtime.capabilities.includes(name)) {
    throw capabilityRequired(name);
  }
  return null;
}

function registerCloudItems(adapter, items) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (item?.id && item?.path) adapter.registerNoteRef({ id: item.id, path: item.path });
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
    const id = typeof ref === 'string' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)
      ? runtime.adapter.requireResolvedId(ref)
      : ref;
    return runtime.adapter.readNote(id).then((snapshot) => snapshot?.info ?? null);
  }
  return get('/api/file-info', { path: localPathOf(ref) });
};

export const loadCategoriesRequest = async () => {
  const cloud = cloudRuntimeFor('tags.list');
  if (cloud) return cloud.adapter.cloudGet('/api/cloud/categories');
  return get('/api/categories');
};
export const loadBacklinksRequest = async (ref) => {
  const cloud = cloudRuntimeFor('links.resolve');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/backlinks`);
    registerCloudItems(cloud.adapter, data);
    return data;
  }
  return get('/api/notes/backlinks', { path: localPathOf(ref) });
};
export const loadUnlinkedMentionsRequest = async (ref) => {
  const cloud = cloudRuntimeFor('links.resolve');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/unlinked-mentions`);
    registerCloudItems(cloud.adapter, data);
    return data;
  }
  return get('/api/notes/unlinked-mentions', { path: localPathOf(ref) });
};
export const loadNeighborsRequest = async (ref) => {
  const cloud = cloudRuntimeFor('map');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/neighbors`);
    registerCloudItems(cloud.adapter, data?.nodes);
    registerCloudItems(cloud.adapter, data?.backlinks);
    registerCloudItems(cloud.adapter, data?.outgoing);
    registerCloudItems(cloud.adapter, data?.related);
    return data;
  }
  return get('/api/notes/neighbors', { path: localPathOf(ref) });
};
export const loadGraphRequest = async (includeOrphans = true) => {
  const cloud = cloudRuntimeFor('map');
  if (cloud) {
    const data = await cloud.adapter.cloudGet('/api/cloud/graph', { orphans: includeOrphans ? 1 : 0 });
    registerCloudItems(cloud.adapter, data?.nodes);
    return data;
  }
  return get('/api/graph', { orphans: includeOrphans ? 1 : 0 });
};
export const suggestNotesRequest = async (query = '', limit = 15, exclude = '') => {
  const cloud = cloudRuntimeFor('links.resolve');
  if (cloud) {
    const params = { q: query, limit };
    if (exclude) params.exclude = exclude;
    const data = await cloud.adapter.cloudGet('/api/cloud/notes/suggest', params);
    registerCloudItems(cloud.adapter, data);
    return data;
  }
  const params = { query, limit };
  if (exclude) params.exclude = exclude;
  return get('/api/notes/suggest', params);
};
// Turns the first plain mention of `targetRef` inside `sourceRef` into a link to it.
export const linkMentionRequest = async (sourceRef, targetRef) => {
  const cloud = cloudRuntimeFor('links.resolve');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(sourceRef);
    const targetId = cloud.adapter.resolveNoteId(targetRef);
    const target = typeof targetRef === 'string' ? targetRef : targetRef?.path;
    return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/link-mention`, {
      ...(targetId ? { targetId } : {}),
      target,
    });
  }
  return post('/api/notes/link-mention', { target: localPathOf(targetRef) }, { query: { path: localPathOf(sourceRef) } });
};
export const loadBrokenLinksRequest = async () => {
  const cloud = cloudRuntimeFor('links.resolve');
  if (cloud) {
    const data = await cloud.adapter.cloudGet('/api/cloud/notes/broken-links');
    registerCloudItems(cloud.adapter, data);
    return data;
  }
  return get('/api/notes/broken-links');
};
// Locking (opt-in): a note is sealed with a passphrase and opened for the session with the same one.
export const lockNoteRequest = async (ref, passphrase) => {
  const cloud = cloudRuntimeFor('locks');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/lock`, { passphrase });
  }
  return post('/api/file/lock', { passphrase }, { query: { path: localPathOf(ref) } });
};
export const unlockNoteRequest = async (ref, passphrase) => {
  const cloud = cloudRuntimeFor('locks');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/unlock`, { passphrase });
  }
  return post('/api/file/unlock', { passphrase }, { query: { path: localPathOf(ref) } });
};
export const relockNoteRequest = async (ref) => {
  const cloud = cloudRuntimeFor('locks');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/relock`, {});
  }
  return post('/api/file/relock', null, { query: { path: localPathOf(ref) } });
};
export const unprotectNoteRequest = async (ref, passphrase) => {
  const cloud = cloudRuntimeFor('locks');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/unprotect`, { passphrase });
  }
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
  const cloud = cloudRuntimeFor('notes.properties');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudPut(`/api/cloud/notes/${encodeURIComponent(id)}/property`, body);
  }
  return put('/api/file/property', body, { query: { path: localPathOf(ref) } });
};
// The notes as property rows, filtered by the search syntax (`prop:status=done`) and sorted by a column.
export const loadPropertyTableRequest = async ({ query = '', sort = 'modified', dir = 'desc', limit } = {}) => {
  const cloud = cloudRuntimeFor('notes.properties');
  if (cloud) {
    const params = { query, sort, dir };
    if (limit !== undefined) params.limit = limit;
    const data = await cloud.adapter.cloudGet('/api/cloud/notes/table', params);
    registerCloudItems(cloud.adapter, data?.rows ?? data);
    return data;
  }
  const params = { query, sort, dir };
  if (limit !== undefined) params.limit = limit;
  return get('/api/notes/table', params);
};
export const resolveWikiLink = async (name) => {
  const cloud = cloudRuntimeFor('links.resolve');
  if (cloud) {
    const data = await cloud.adapter.cloudGet('/api/cloud/notes/resolve-link', { name });
    if (data?.found && data?.id && data?.path) {
      cloud.adapter.registerNoteRef({ id: data.id, path: data.path });
    }
    return data;
  }
  return get('/api/notes/resolve-link', { name });
};
export const loadTrashNotesRequest = async () => {
  const cloud = cloudRuntimeFor('trash');
  if (cloud) {
    const data = await cloud.adapter.cloudGet('/api/cloud/trash', { limit: 200 });
    registerCloudItems(cloud.adapter, data);
    return data;
  }
  return get('/api/notes/trash', { limit: 200 });
};

export const touchNoteRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/touch`, {});
  }
  return post('/api/notes/touch', null, { query: { path: localPathOf(ref) } });
};
export const restoreNoteRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    const data = await cloud.adapter.cloudPost(`/api/cloud/trash/${encodeURIComponent(id)}/restore`, {});
    if (data?.id && data?.path) cloud.adapter.registerNoteRef({ id: data.id, path: data.path });
    return data;
  }
  return post('/api/notes/restore', null, { query: { path: localPathOf(ref) } });
};

/**
 * `baseVersion` is the version of the text the edit started from (from loading or the last save). The server
 * refuses the save with 409 and the text on disk when the file has changed since, so a sync's edit is never
 * written over. Without it the save is not checked. In Cloud every update carries it: an empty one fails
 * client-side with base_version_required before anything is sent.
 */
export const saveFileContent = async (ref, rawContent, baseVersion = '', options = {}) => {
  // "Tabs to spaces" (Settings → Editor): the file is written with spaces, outside fenced code.
  const content = replaceTabs(rawContent, readStore(tabsToSpaces));
  const runtime = getVaultRuntime();
  const useKeepalive = Boolean(options?.keepalive);
  if (runtime?.mode === 'cloud') {
    requireBaseVersion(baseVersion);
    let keepalive = false;
    if (useKeepalive) {
      const body = JSON.stringify({ content, baseVersion });
      keepalive = new TextEncoder().encode(body).length <= LEAVING_SAVE_LIMIT;
    }
    return runtime.adapter.updateNote(ref, { content, baseVersion, ...(keepalive ? { keepalive: true } : {}) });
  }
  const bodyObj = baseVersion ? { content, base_version: baseVersion } : { content };
  let keepalive = false;
  if (useKeepalive) {
    keepalive = new TextEncoder().encode(JSON.stringify(bodyObj)).length <= LEAVING_SAVE_LIMIT;
  }
  return post('/api/file', bodyObj, { query: { path: localPathOf(ref) }, ...(keepalive ? { keepalive: true } : {}) });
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
    if (payload?.content !== undefined) {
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
    runtime.adapter.requireCapability('notes.update');
    const id = runtime.adapter.requireResolvedId(ref);
    return runtime.adapter.cloudPut(`/api/cloud/notes/${encodeURIComponent(id)}/metadata`, payload);
  }
  return put('/api/file/metadata', payload, { query: { path: localPathOf(ref) } });
};

export const setItemColorRequest = async (ref, color) => {
  const cloud = cloudRuntimeFor('notes.color');
  if (cloud) {
    const id = cloud.adapter.resolveNoteId(ref);
    if (id) return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/color`, { color });
    return cloud.adapter.cloudPost('/api/cloud/folders/icon', { path: localPathOf(ref), color });
  }
  return post('/api/directory/icon', { color }, { query: { path: localPathOf(ref) } });
};

export const deleteFileRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudDel(`/api/cloud/notes/${encodeURIComponent(id)}`);
  }
  return del('/api/file', { query: { path: localPathOf(ref) } });
};
export const deleteFilePermanentlyRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(ref);
    return cloud.adapter.cloudDel(`/api/cloud/notes/${encodeURIComponent(id)}?permanent=1`);
  }
  return del('/api/file', { query: { path: localPathOf(ref), permanent: 1 } });
};

export const uploadAttachment = async (noteRef, file, name = file?.name) => {
  const cloud = cloudRuntimeFor('attachments');
  const form = new FormData();
  if (name) form.append('name', name);
  form.append('file', file, name || file.name);
  if (cloud) {
    const id = cloud.adapter.requireResolvedId(noteRef);
    const response = await cloud.adapter.cloudFetchRaw(`/api/cloud/attachments?noteId=${encodeURIComponent(id)}`, {
      method: 'POST',
      body: form,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
    return data;
  }
  return post('/api/attachments', form, { query: { notePath: localPathOf(noteRef) } });
};

export const renameAttachment = async (noteRef, attachmentPath, newName) => {
  const cloud = cloudRuntimeFor('attachments');
  if (cloud) {
    return cloud.adapter.cloudPost('/api/cloud/attachments/rename', { path: attachmentPath, newName });
  }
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
export const duplicateNoteRequest = async (ref, suffix = '') => {
  const cloud = cloudRuntimeFor('notes.create');
  if (cloud) {
    cloud.adapter.requireCapability('notes.read');
    const id = cloud.adapter.requireResolvedId(ref);
    const data = await cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/duplicate`, suffix ? { suffix } : {});
    if (data?.note?.id && data?.note?.path) cloud.adapter.registerNoteRef({ id: data.note.id, path: data.note.path });
    else if (data?.id && data?.path) cloud.adapter.registerNoteRef({ id: data.id, path: data.path });
    return data;
  }
  return post('/api/notes/duplicate', suffix ? { suffix } : null, { query: { path: localPathOf(ref) } });
};

/**
 * Массовое действие над тегами: добавить или снять тег у списка заметок.
 * Бэкенд переписывает только ключ `tags`, остальные строки шапки остаются.
 */
export const bulkTagRequest = async (refsOrPaths, tag, remove = false) => {
  const cloud = cloudRuntimeFor('tags.list');
  if (cloud) {
    const ids = [];
    const paths = [];
    for (const item of refsOrPaths || []) {
      const id = cloud.adapter.resolveNoteId(item);
      if (id) ids.push(id);
      else paths.push(localPathOf(item));
    }
    return cloud.adapter.cloudPost('/api/cloud/notes/bulk-tag', { ids, paths, tag, remove });
  }
  return post('/api/notes/bulk-tag', { paths: refsOrPaths, tag, remove });
};
