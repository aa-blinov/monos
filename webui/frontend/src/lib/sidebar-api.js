import { get, post, del } from './api/client.js';
import { getVaultRuntime } from './vault/runtime.js';
import { capabilityRequired } from './vault/contract.js';

// Cloud-aware sidebar transport wrappers. Every call checks the explicit
// runtime: in Cloud mode the required capability must be granted before any
// fetch (failing closed with capability_required otherwise) and every request
// goes to /api/cloud/*; Local-only surfaces (localGit) strictly refuse Cloud.
function requireLocalCapability(name) {
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'local' || !runtime.capabilities.includes(name)) {
    throw capabilityRequired(name);
  }
}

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

function localPathOf(refOrPath) {
  if (typeof refOrPath === 'string') return refOrPath;
  return String(refOrPath?.path ?? refOrPath?.id ?? '');
}

function registerTreeRefs(node, adapter) {
  if (!node || typeof node !== 'object') return;
  if (!node.is_dir && node.id && node.path) {
    adapter.registerNoteRef({ id: node.id, path: node.path });
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) registerTreeRefs(child, adapter);
  }
  if (Array.isArray(node.items)) {
    for (const item of node.items) registerTreeRefs(item, adapter);
  }
  if (Array.isArray(node.pinned)) {
    for (const item of node.pinned) registerTreeRefs(item, adapter);
  }
}

export const loadTreeData = async () => {
  const cloud = cloudRuntimeFor('tree.read');
  if (cloud) {
    const data = await cloud.adapter.cloudGet('/api/cloud/tree');
    registerTreeRefs(data, cloud.adapter);
    return data;
  }
  return get('/api/tree');
};

/** Children of one folder per page: about two sidebar screens. A 200-note page cost ~2400 DOM nodes per
    expanded folder, and every tree update reconciled against all of them; 50 keeps the first paint small
    while the load-more row still reaches the rest. */
export const TREE_CHILDREN_PAGE = 50;
export const loadTreeChildrenRequest = async (parentPath, { limit = TREE_CHILDREN_PAGE, offset = 0, cursor } = {}) => {
  const cloud = cloudRuntimeFor('tree.read');
  const query = { path: parentPath, limit };
  if (cursor === undefined || cursor === null) query.offset = offset;
  else {
    query.cursor = cursor;
    // Keep an explicitly requested nonzero offset visible so the backend can reject the ambiguous combination.
    if (offset !== 0) query.offset = offset;
  }
  if (cloud) {
    const data = await cloud.adapter.cloudGet('/api/cloud/tree/children', query);
    registerTreeRefs(data, cloud.adapter);
    return data;
  }
  return get('/api/tree/children', query);
};

export const loadRecentNotesRequest = async () => {
  const cloud = cloudRuntimeFor('notes.list');
  if (cloud) {
    // Full-parity Cloud recent notes require tree.read alongside notes.list so
    // the minimal 4-capability slice fails closed cleanly.
    cloud.adapter.requireCapability('tree.read');
    const data = await cloud.adapter.cloudGet('/api/cloud/notes', { limit: 5, sort: 'opened' });
    const list = Array.isArray(data?.notes) ? data.notes : [];
    return list.map((note) => {
      const ref = {
        id: note.id,
        path: String(note.path || '').startsWith('notes/') ? note.path : `notes/${note.path}`,
        name: note.name,
        excerpt: note.excerpt ?? '',
        category: note.category ?? '',
        tags: Array.isArray(note.tags) ? note.tags : [],
        pinned: Boolean(note.pinned),
        favorite: Boolean(note.favorite),
        color: note.color ?? null,
        modified: note.updatedAt ?? note.modified ?? null,
        lastOpened: note.lastOpened ?? null,
        locked: Boolean(note.locked),
      };
      cloud.adapter.registerNoteRef(ref);
      return ref;
    });
  }
  return get('/api/notes/recent', { limit: 5 });
};

export const loadTagsRequest = () => {
  const cloud = cloudRuntimeFor('tags.list');
  if (cloud) return cloud.adapter.cloudGet('/api/cloud/tags');
  return get('/api/tags');
};

export const loadDirectoriesRequest = async () => {
  const cloud = cloudRuntimeFor('tree.read');
  if (cloud) {
    const dirs = await cloud.adapter.cloudGet('/api/cloud/directories');
    const normalized = (Array.isArray(dirs) ? dirs : [])
      .map((d) => String(d ?? '').replace(/^notes\/?/, '').replace(/\/+$/, ''))
      .filter(Boolean);
    return ['', ...Array.from(new Set(normalized))];
  }
  return get('/api/directories');
};

export const checkGitStatus = () => {
  requireLocalCapability('localGit');
  return get('/api/git/status');
};

export const createFolderRequest = (fullPath) => {
  const cloud = cloudRuntimeFor('tree.read');
  if (cloud) return cloud.adapter.cloudPost('/api/cloud/folders', { path: fullPath });
  return post('/api/directory/create', null, { query: { path: fullPath } });
};

export const createNoteRequest = (payload) => getVaultRuntime().adapter.createNote(payload);

export const syncRequest = () => {
  requireLocalCapability('localGit');
  return post('/api/git/sync');
};

export const renameItemRequest = async (itemRefOrPath, newName) => {
  const cloud = cloudRuntimeFor('notes.rename');
  if (cloud) {
    const id = cloud.adapter.resolveNoteId(itemRefOrPath);
    if (id) {
      const oldPath = localPathOf(itemRefOrPath);
      const res = await cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/rename`, { newName });
      const nextPath = res?.note?.path ? `notes/${res.note.path}` : oldPath;
      if (res?.note?.id && res?.note?.path) {
        cloud.adapter.evictNoteRef?.(oldPath);
        cloud.adapter.registerNoteRef({ id: res.note.id, path: res.note.path });
      }
      return {
        ...res,
        id: res?.note?.id ?? id,
        path: nextPath,
        oldPath,
        newPath: nextPath,
        updated_links: res?.updatedLinks ?? 0,
      };
    }
    return cloud.adapter.cloudPost('/api/cloud/folders/rename', { path: localPathOf(itemRefOrPath), newName });
  }
  return post('/api/file/rename', { new_name: newName }, { query: { path: localPathOf(itemRefOrPath) } });
};

export const deleteItemRequest = async (itemRefOrPath) => {
  const cloud = cloudRuntimeFor('notes.delete');
  if (cloud) {
    const id = cloud.adapter.resolveNoteId(itemRefOrPath);
    if (id) {
      const res = await cloud.adapter.cloudDel(`/api/cloud/notes/${encodeURIComponent(id)}`);
      cloud.adapter.evictNoteRef?.(id);
      return res;
    }
    return cloud.adapter.cloudDel(`/api/cloud/folders?path=${encodeURIComponent(localPathOf(itemRefOrPath))}`);
  }
  return del('/api/file', { query: { path: localPathOf(itemRefOrPath) } });
};

export const moveItemRequest = async (sourceRefOrPath, targetPath) => {
  const cloud = cloudRuntimeFor('notes.move');
  if (cloud) {
    const id = cloud.adapter.resolveNoteId(sourceRefOrPath);
    if (id) {
      const oldPath = localPathOf(sourceRefOrPath);
      const res = await cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/move`, { target: targetPath });
      const nextPath = res?.note?.path ? `notes/${res.note.path}` : oldPath;
      if (res?.note?.id && res?.note?.path) {
        cloud.adapter.evictNoteRef?.(oldPath);
        cloud.adapter.registerNoteRef({ id: res.note.id, path: res.note.path });
      }
      return {
        ...res,
        id: res?.note?.id ?? id,
        path: nextPath,
        oldPath,
        newPath: nextPath,
        updated_links: res?.updatedLinks ?? 0,
      };
    }
    return cloud.adapter.cloudPost('/api/cloud/folders/move', { source: localPathOf(sourceRefOrPath), target: targetPath });
  }
  return post('/api/file/move', null, { query: { source: localPathOf(sourceRefOrPath), target: targetPath } });
};

export const setItemIconRequest = (itemRefOrPath, body) => {
  const cloud = cloudRuntimeFor('notes.color');
  if (cloud) {
    const id = cloud.adapter.resolveNoteId(itemRefOrPath);
    if (id) return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/color`, { color: body?.color ?? null });
    return cloud.adapter.cloudPost('/api/cloud/folders/icon', { path: localPathOf(itemRefOrPath), ...(body || {}) });
  }
  return post('/api/directory/icon', body, { query: { path: localPathOf(itemRefOrPath) } });
};
