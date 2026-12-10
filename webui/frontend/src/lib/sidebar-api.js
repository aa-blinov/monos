import { get, post, del } from './api/client.js';

export const loadTreeData = () => get('/api/tree');
/** Children of one folder per page: about two sidebar screens. A 200-note page cost ~2400 DOM nodes per
    expanded folder, and every tree update reconciled against all of them; 50 keeps the first paint small
    while the load-more row still reaches the rest. */
export const TREE_CHILDREN_PAGE = 50;
export const loadTreeChildrenRequest = (parentPath, { limit = TREE_CHILDREN_PAGE, offset = 0 } = {}) =>
  get('/api/tree/children', { path: parentPath, limit, offset });
export const loadRecentNotesRequest = () => get('/api/notes/recent', { limit: 5 });
export const loadTagsRequest = () => get('/api/tags');
export const loadDirectoriesRequest = () => get('/api/directories');
export const checkGitStatus = () => get('/api/git/status');

export const createFolderRequest = (fullPath) => post('/api/directory/create', null, { query: { path: fullPath } });
export const createNoteRequest = (payload) => post('/api/notes/create', payload);
export const syncRequest = () => post('/api/git/sync');

export const renameItemRequest = (itemPath, newName) =>
  post('/api/file/rename', { new_name: newName }, { query: { path: itemPath } });

export const deleteItemRequest = (itemPath) => del('/api/file', { query: { path: itemPath } });

export const moveItemRequest = (sourcePath, targetPath) =>
  post('/api/file/move', null, { query: { source: sourcePath, target: targetPath } });

export const setItemIconRequest = (itemPath, body) =>
  post('/api/directory/icon', body, { query: { path: itemPath } });
