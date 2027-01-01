import { get as readStore } from 'svelte/store';
import { replaceTabs, tabsToSpaces } from './tabs.js';
import { cloudRuntimeFor, getVaultRuntime } from './vault/runtime.js';
import { baseVersionRequired } from './vault/contract.js';

// The editor's Cloud transport wrappers. Every call reads the explicit Cloud
// runtime at call time, enforces its capability before transport, and addresses
// notes by their Cloud UUID (`path` is display-only and never authorizes a call).

const pathOf = (refOrPath) => (typeof refOrPath === 'string' ? refOrPath : String(refOrPath?.path ?? refOrPath?.id ?? ''));

function registerCloudItems(adapter, items) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (item?.id && item?.path) adapter.registerNoteRef({ id: item.id, path: item.path });
  }
}

function requireBaseVersion(baseVersion, ref = null) {
  if (ref && typeof ref === 'object' && ref.offlineDraft === true) return;
  if (baseVersion === null || baseVersion === undefined || baseVersion === '') {
    throw baseVersionRequired();
  }
}

export const loadFileContent = (ref) => {
  const runtime = cloudRuntimeFor('notes.read');
  return runtime.adapter.readNote(ref).then((snapshot) => ({
    ...snapshot,
    version: snapshot?.version ?? snapshot?.ref?.version ?? null,
  }));
};

export const loadFileInfo = (ref) => {
  const runtime = cloudRuntimeFor('notes.read');
  const id = typeof ref === 'string' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)
    ? runtime.adapter.requireResolvedId(ref)
    : ref;
  return runtime.adapter.readNote(id).then((snapshot) => snapshot?.info ?? null);
};

export const loadCategoriesRequest = async () => {
  const cloud = cloudRuntimeFor('tags.list');
  return cloud.adapter.cloudGet('/api/cloud/categories');
};

export const loadBacklinksRequest = async (ref) => {
  const cloud = cloudRuntimeFor('links.resolve');
  const id = cloud.adapter.requireResolvedId(ref);
  const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/backlinks`);
  registerCloudItems(cloud.adapter, data);
  return data;
};

export const loadUnlinkedMentionsRequest = async (ref) => {
  const cloud = cloudRuntimeFor('links.resolve');
  const id = cloud.adapter.requireResolvedId(ref);
  const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/unlinked-mentions`);
  registerCloudItems(cloud.adapter, data);
  return data;
};

export const loadNeighborsRequest = async (ref) => {
  const cloud = cloudRuntimeFor('map');
  const id = cloud.adapter.requireResolvedId(ref);
  const data = await cloud.adapter.cloudGet(`/api/cloud/notes/${encodeURIComponent(id)}/neighbors`);
  registerCloudItems(cloud.adapter, data?.nodes);
  registerCloudItems(cloud.adapter, data?.backlinks);
  registerCloudItems(cloud.adapter, data?.outgoing);
  registerCloudItems(cloud.adapter, data?.related);
  return data;
};

export const loadGraphRequest = async (includeOrphans = true) => {
  const cloud = cloudRuntimeFor('map');
  const data = await cloud.adapter.cloudGet('/api/cloud/graph', { orphans: includeOrphans ? 1 : 0 });
  registerCloudItems(cloud.adapter, data?.nodes);
  return data;
};

export const suggestNotesRequest = async (query = '', limit = 15, exclude = '') => {
  const cloud = cloudRuntimeFor('links.resolve');
  const params = { q: query, limit };
  if (exclude) params.exclude = exclude;
  const data = await cloud.adapter.cloudGet('/api/cloud/notes/suggest', params);
  registerCloudItems(cloud.adapter, data);
  return data;
};

export const linkMentionRequest = async (sourceRef, targetRef) => {
  const cloud = cloudRuntimeFor('links.resolve');
  const id = cloud.adapter.requireResolvedId(sourceRef);
  const targetId = cloud.adapter.resolveNoteId(targetRef);
  const target = typeof targetRef === 'string' ? targetRef : targetRef?.path;
  return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/link-mention`, {
    ...(targetId ? { targetId } : {}),
    target,
  });
};

export const loadBrokenLinksRequest = async () => {
  const cloud = cloudRuntimeFor('links.resolve');
  const data = await cloud.adapter.cloudGet('/api/cloud/notes/broken-links');
  registerCloudItems(cloud.adapter, data);
  return data;
};

export const lockNoteRequest = async (ref, passphrase) => {
  const cloud = cloudRuntimeFor('locks');
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/lock`, { passphrase });
};

export const unlockNoteRequest = async (ref, passphrase) => {
  const cloud = cloudRuntimeFor('locks');
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/unlock`, { passphrase });
};

export const relockNoteRequest = async (ref) => {
  const cloud = cloudRuntimeFor('locks');
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/relock`, {});
};

export const unprotectNoteRequest = async (ref, passphrase) => {
  const cloud = cloudRuntimeFor('locks');
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/unprotect`, { passphrase });
};

export const loadMaintenanceRequest = async () => {
  const cloud = cloudRuntimeFor('notes.list');
  return cloud.adapter.cloudGet('/api/cloud/notes/maintenance');
};

export const setPropertyRequest = async (ref, body) => {
  const cloud = cloudRuntimeFor('notes.properties');
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudPut(`/api/cloud/notes/${encodeURIComponent(id)}/property`, body);
};

export const loadPropertyTableRequest = async ({ query = '', sort = 'modified', dir = 'desc', limit } = {}) => {
  const cloud = cloudRuntimeFor('notes.properties');
  const params = { query, sort, dir };
  if (limit !== undefined) params.limit = limit;
  const data = await cloud.adapter.cloudGet('/api/cloud/notes/table', params);
  registerCloudItems(cloud.adapter, data?.rows ?? data);
  return data;
};

export const resolveWikiLink = async (name) => {
  const cloud = cloudRuntimeFor('links.resolve');
  const data = await cloud.adapter.cloudGet('/api/cloud/notes/resolve-link', { name });
  if (data?.found && data?.id && data?.path) {
    cloud.adapter.registerNoteRef({ id: data.id, path: data.path });
  }
  return data;
};

export const loadTrashNotesRequest = async () => {
  const cloud = cloudRuntimeFor('trash');
  const data = await cloud.adapter.cloudGet('/api/cloud/trash', { limit: 200 });
  registerCloudItems(cloud.adapter, data);
  return data;
};

export const touchNoteRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/touch`, {});
};

export const restoreNoteRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  const id = cloud.adapter.requireResolvedId(ref);
  const data = await cloud.adapter.cloudPost(`/api/cloud/trash/${encodeURIComponent(id)}/restore`, {});
  if (data?.id && data?.path) cloud.adapter.registerNoteRef({ id: data.id, path: data.path });
  return data;
};

export const LEAVING_SAVE_LIMIT = 60 * 1024;

export const saveFileContent = async (ref, rawContent, baseVersion = '', options = {}) => {
  const content = replaceTabs(rawContent, readStore(tabsToSpaces));
  const runtime = getVaultRuntime();
  requireBaseVersion(baseVersion, ref);
  const useKeepalive = Boolean(options?.keepalive);
  let keepalive = false;
  if (useKeepalive) {
    const body = JSON.stringify({ content, baseVersion });
    keepalive = new TextEncoder().encode(body).length <= LEAVING_SAVE_LIMIT;
  }
  return runtime.adapter.updateNote(ref, { content, baseVersion, ...(keepalive ? { keepalive: true } : {}) });
};

export function saveFileContentOnLeave(ref, rawContent, baseVersion = '') {
  const content = replaceTabs(rawContent, readStore(tabsToSpaces));
  const runtime = getVaultRuntime();
  requireBaseVersion(baseVersion, ref);
  const body = JSON.stringify({ content, baseVersion });
  const byteLength = new TextEncoder().encode(body).length;
  if (byteLength > LEAVING_SAVE_LIMIT || typeof fetch !== 'function') return false;
  runtime.adapter.updateNote(ref, { content, baseVersion, keepalive: true }).catch(() => {});
  return true;
}

export const saveFileMetadata = async (ref, payload) => {
  const runtime = getVaultRuntime();
  if (payload?.content !== undefined) {
    const baseVersion = payload?.base_version;
    requireBaseVersion(baseVersion, ref);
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
};

export const setItemColorRequest = async (ref, color) => {
  const cloud = cloudRuntimeFor('notes.color');
  const id = cloud.adapter.resolveNoteId(ref);
  if (id) return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/color`, { color });
  return cloud.adapter.cloudPost('/api/cloud/folders/icon', { path: pathOf(ref), color });
};

export const deleteFileRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  if (typeof cloud.adapter.deleteNote === 'function') {
    return cloud.adapter.deleteNote(ref, { permanent: false });
  }
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudDel(`/api/cloud/notes/${encodeURIComponent(id)}`);
};

export const deleteFilePermanentlyRequest = async (ref) => {
  const cloud = cloudRuntimeFor('trash');
  if (typeof cloud.adapter.deleteNote === 'function') {
    return cloud.adapter.deleteNote(ref, { permanent: true });
  }
  const id = cloud.adapter.requireResolvedId(ref);
  return cloud.adapter.cloudDel(`/api/cloud/notes/${encodeURIComponent(id)}?permanent=1`);
};

export const uploadAttachment = async (noteRef, file, name = file?.name) => {
  const cloud = cloudRuntimeFor('attachments');
  if (typeof cloud.adapter.uploadNoteAttachment === 'function') {
    return cloud.adapter.uploadNoteAttachment(noteRef, file, name);
  }
  const form = new FormData();
  if (name) form.append('name', name);
  form.append('file', file, name || file.name);
  const id = cloud.adapter.requireResolvedId(noteRef);
  const response = await cloud.adapter.cloudFetchRaw(`/api/cloud/attachments?noteId=${encodeURIComponent(id)}`, {
    method: 'POST',
    body: form,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
  return data;
};

export const renameAttachment = async (_noteRef, attachmentPath, newName) => {
  const cloud = cloudRuntimeFor('attachments');
  return cloud.adapter.cloudPost('/api/cloud/attachments/rename', { path: attachmentPath, newName });
};

export const saveSettingsRequest = async (payload) => {
  const cloud = cloudRuntimeFor('notes.list');
  return cloud.adapter.cloudPut('/api/cloud/preferences', payload);
};

export const duplicateNoteRequest = async (ref, suffix = '') => {
  const cloud = cloudRuntimeFor('notes.create');
  cloud.adapter.requireCapability('notes.read');
  const id = cloud.adapter.requireResolvedId(ref);
  const data = await cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/duplicate`, suffix ? { suffix } : {});
  if (data?.note?.id && data?.note?.path) cloud.adapter.registerNoteRef({ id: data.note.id, path: data.note.path });
  else if (data?.id && data?.path) cloud.adapter.registerNoteRef({ id: data.id, path: data.path });
  return data;
};

export const bulkTagRequest = async (refsOrPaths, tag, remove = false) => {
  const cloud = cloudRuntimeFor('tags.list');
  const ids = [];
  const paths = [];
  for (const item of refsOrPaths || []) {
    const id = cloud.adapter.resolveNoteId(item);
    if (id) ids.push(id);
    else paths.push(pathOf(item));
  }
  return cloud.adapter.cloudPost('/api/cloud/notes/bulk-tag', { ids, paths, tag, remove });
};

export const bulkNoteActionRequest = async (ids, payload = {}) => {
  const cloud = cloudRuntimeFor('notes.read');
  return cloud.adapter.cloudPost('/api/cloud/notes/bulk-action', {
    ids: Array.isArray(ids) ? ids : [],
    ...payload,
  });
};
