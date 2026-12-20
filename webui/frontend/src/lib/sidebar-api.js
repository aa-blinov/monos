import { get, post, del } from './api/client.js';
import { getVaultRuntime } from './vault/runtime.js';
import { capabilityRequired } from './vault/contract.js';

// Legacy Local wrappers. Every Local-only operation fails closed with
// capability_required BEFORE any fetch: the runtime must be Local AND grant
// the operation's capability. The mode check is load-bearing — Cloud shares
// the notes.list/read/create/update capability names, so a capability check
// alone would let a Cloud runtime reach a Local URL. The note-scoped slice
// operation (create) goes through the runtime adapter instead: Local keeps
// POST /api/notes/create, Cloud creates at /api/cloud/notes and answers a
// UUID-identified ref.
function requireLocalCapability(name) {
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'local' || !runtime.capabilities.includes(name)) {
    throw capabilityRequired(name);
  }
}

export const loadTreeData = () => {
  requireLocalCapability('tree.read');
  return get('/api/tree');
};

/** Children of one folder per page: about two sidebar screens. A 200-note page cost ~2400 DOM nodes per
    expanded folder, and every tree update reconciled against all of them; 50 keeps the first paint small
    while the load-more row still reaches the rest. */
export const TREE_CHILDREN_PAGE = 50;
export const loadTreeChildrenRequest = (parentPath, { limit = TREE_CHILDREN_PAGE, offset = 0, cursor } = {}) => {
  requireLocalCapability('tree.read');
  const query = { path: parentPath, limit };
  if (cursor === undefined || cursor === null) query.offset = offset;
  else {
    query.cursor = cursor;
    // Keep an explicitly requested nonzero offset visible so the backend can reject the ambiguous combination.
    if (offset !== 0) query.offset = offset;
  }
  return get('/api/tree/children', query);
};

export const loadRecentNotesRequest = () => {
  requireLocalCapability('notes.list');
  return get('/api/notes/recent', { limit: 5 });
};

export const loadTagsRequest = () => {
  requireLocalCapability('tags.list');
  return get('/api/tags');
};

export const loadDirectoriesRequest = () => {
  requireLocalCapability('tree.read');
  return get('/api/directories');
};

export const checkGitStatus = () => {
  requireLocalCapability('localGit');
  return get('/api/git/status');
};

export const createFolderRequest = (fullPath) => {
  requireLocalCapability('tree.read');
  return post('/api/directory/create', null, { query: { path: fullPath } });
};

export const createNoteRequest = (payload) => getVaultRuntime().adapter.createNote(payload);

export const syncRequest = () => {
  requireLocalCapability('localGit');
  return post('/api/git/sync');
};

export const renameItemRequest = (itemPath, newName) => {
  requireLocalCapability('notes.rename');
  return post('/api/file/rename', { new_name: newName }, { query: { path: itemPath } });
};

export const deleteItemRequest = (itemPath) => {
  requireLocalCapability('notes.delete');
  return del('/api/file', { query: { path: itemPath } });
};

export const moveItemRequest = (sourcePath, targetPath) => {
  requireLocalCapability('notes.move');
  return post('/api/file/move', null, { query: { source: sourcePath, target: targetPath } });
};

export const setItemIconRequest = (itemPath, body) => {
  requireLocalCapability('notes.color');
  return post('/api/directory/icon', body, { query: { path: itemPath } });
};
