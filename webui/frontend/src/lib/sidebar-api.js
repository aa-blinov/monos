import { cloudRuntimeFor, getVaultRuntime } from './vault/runtime.js';

// Cloud-only sidebar transport wrappers. Every call checks the explicit Cloud
// runtime and required capability before transport.

const pathOf = (refOrPath) => (typeof refOrPath === 'string' ? refOrPath : String(refOrPath?.path ?? refOrPath?.id ?? ''));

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
  const data = await cloud.adapter.cloudGet('/api/cloud/tree');
  registerTreeRefs(data, cloud.adapter);
  return data;
};

export const TREE_CHILDREN_PAGE = 50;
export const loadTreeChildrenRequest = async (parentPath, { limit = TREE_CHILDREN_PAGE, offset = 0, cursor } = {}) => {
  const cloud = cloudRuntimeFor('tree.read');
  const query = { path: parentPath, limit };
  if (cursor === undefined || cursor === null) query.offset = offset;
  else {
    query.cursor = cursor;
    if (offset !== 0) query.offset = offset;
  }
  const data = await cloud.adapter.cloudGet('/api/cloud/tree/children', query);
  registerTreeRefs(data, cloud.adapter);
  return data;
};

export const loadRecentNotesRequest = async () => {
  const cloud = cloudRuntimeFor('notes.list');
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
};

export const loadTagsRequest = () => {
  const cloud = cloudRuntimeFor('tags.list');
  return cloud.adapter.cloudGet('/api/cloud/tags');
};

export const loadDirectoriesRequest = async () => {
  const cloud = cloudRuntimeFor('tree.read');
  const dirs = await cloud.adapter.cloudGet('/api/cloud/directories');
  const normalized = (Array.isArray(dirs) ? dirs : [])
    .map((d) => String(d ?? '').replace(/^notes\/?/, '').replace(/\/+$/, ''))
    .filter(Boolean);
  return ['', ...Array.from(new Set(normalized))];
};

export const createFolderRequest = (fullPath) => {
  const cloud = cloudRuntimeFor('tree.read');
  return cloud.adapter.cloudPost('/api/cloud/folders', { path: fullPath });
};

export const createNoteRequest = (payload) => getVaultRuntime().adapter.createNote(payload);

export const renameItemRequest = async (itemRefOrPath, newName) => {
  const cloud = cloudRuntimeFor('notes.rename');
  const id = cloud.adapter.resolveNoteId(itemRefOrPath);
  if (id) {
    if (typeof cloud.adapter.renameNote === 'function') {
      return cloud.adapter.renameNote(itemRefOrPath, newName);
    }
    const oldPath = pathOf(itemRefOrPath);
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
  return cloud.adapter.cloudPost('/api/cloud/folders/rename', { path: pathOf(itemRefOrPath), newName });
};

export const deleteItemRequest = async (itemRefOrPath) => {
  const cloud = cloudRuntimeFor('notes.delete');
  const id = cloud.adapter.resolveNoteId(itemRefOrPath);
  if (id) {
    if (typeof cloud.adapter.deleteNote === 'function') {
      return cloud.adapter.deleteNote(itemRefOrPath);
    }
    const res = await cloud.adapter.cloudDel(`/api/cloud/notes/${encodeURIComponent(id)}`);
    cloud.adapter.evictNoteRef?.(id);
    return res;
  }
  return cloud.adapter.cloudDel(`/api/cloud/folders?path=${encodeURIComponent(pathOf(itemRefOrPath))}`);
};

export const moveItemRequest = async (sourceRefOrPath, targetPath) => {
  const cloud = cloudRuntimeFor('notes.move');
  const id = cloud.adapter.resolveNoteId(sourceRefOrPath);
  if (id) {
    if (typeof cloud.adapter.moveNote === 'function') {
      return cloud.adapter.moveNote(sourceRefOrPath, targetPath);
    }
    const oldPath = pathOf(sourceRefOrPath);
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
  return cloud.adapter.cloudPost('/api/cloud/folders/move', { source: pathOf(sourceRefOrPath), target: targetPath });
};

export const setItemIconRequest = (itemRefOrPath, body) => {
  const cloud = cloudRuntimeFor('notes.color');
  const id = cloud.adapter.resolveNoteId(itemRefOrPath);
  if (id) return cloud.adapter.cloudPost(`/api/cloud/notes/${encodeURIComponent(id)}/color`, { color: body?.color ?? null });
  return cloud.adapter.cloudPost('/api/cloud/folders/icon', { path: pathOf(itemRefOrPath), ...(body || {}) });
};
