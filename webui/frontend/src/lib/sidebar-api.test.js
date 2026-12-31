import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadTreeData,
  loadTreeChildrenRequest,
  loadRecentNotesRequest,
  loadTagsRequest,
  loadDirectoriesRequest,
  createFolderRequest,
  createNoteRequest,
  renameItemRequest,
  deleteItemRequest,
  moveItemRequest,
  setItemIconRequest,
} from './sidebar-api.js';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';
import { CLOUD_PARITY_CAPABILITIES } from './vault/contract.js';

const MIN_CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];
const UUID_1 = '123e4567-e89b-42d3-a456-426614174001';

let calls = [];
const originalFetch = globalThis.fetch;

function installMock() {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || 'GET', body: init?.body, init });
    return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
  };
}

function lastCall() {
  return calls[calls.length - 1];
}

test.beforeEach(() => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_PARITY_CAPABILITIES }));
  installMock();
});

test.after(() => {
  globalThis.fetch = originalFetch;
  configureVaultRuntime(null);
});

test('Cloud sidebar wrappers hit /api/cloud/* endpoints', async () => {
  await loadTreeData();
  assert.equal(lastCall().url, '/api/cloud/tree');

  await loadTreeChildrenRequest('notes/Work', { limit: 50, cursor: 'eyJ2IjoxfQ' });
  assert.equal(lastCall().url, '/api/cloud/tree/children?path=notes%2FWork&limit=50&cursor=eyJ2IjoxfQ');

  await loadRecentNotesRequest();
  assert.equal(lastCall().url, '/api/cloud/notes?limit=5&sort=opened');

  await loadTagsRequest();
  assert.equal(lastCall().url, '/api/cloud/tags');

  await loadDirectoriesRequest();
  assert.equal(lastCall().url, '/api/cloud/directories');

  await createFolderRequest('notes/NewFolder');
  assert.equal(lastCall().method, 'POST');
  assert.equal(lastCall().url, '/api/cloud/folders');

  await renameItemRequest({ id: UUID_1, path: 'notes/old.md' }, 'new.md');
  assert.equal(lastCall().url, `/api/cloud/notes/${UUID_1}/rename`);

  await renameItemRequest('notes/Folder', 'Renamed');
  assert.equal(lastCall().url, '/api/cloud/folders/rename');

  await deleteItemRequest({ id: UUID_1, path: 'notes/x.md' });
  assert.equal(lastCall().method, 'DELETE');
  assert.equal(lastCall().url, `/api/cloud/notes/${UUID_1}`);

  await deleteItemRequest('notes/Folder');
  assert.equal(lastCall().url, '/api/cloud/folders?path=notes%2FFolder');

  await moveItemRequest({ id: UUID_1, path: 'notes/src.md' }, 'notes/dst');
  assert.equal(lastCall().url, `/api/cloud/notes/${UUID_1}/move`);

  await moveItemRequest('notes/Folder', 'notes/Parent');
  assert.equal(lastCall().url, '/api/cloud/folders/move');

  await setItemIconRequest({ id: UUID_1, path: 'notes/a.md' }, { color: '#ff0000' });
  assert.equal(lastCall().url, `/api/cloud/notes/${UUID_1}/color`);

  await setItemIconRequest('notes/Folder', { icon: 'folder', color: '#ff0000' });
  assert.equal(lastCall().url, '/api/cloud/folders/icon');
});

const GUARDED_WRAPPERS = [
  ['loadTreeData', () => loadTreeData()],
  ['loadTreeChildrenRequest', () => loadTreeChildrenRequest('notes/Work')],
  ['loadRecentNotesRequest', () => loadRecentNotesRequest()],
  ['loadTagsRequest', () => loadTagsRequest()],
  ['loadDirectoriesRequest', () => loadDirectoriesRequest()],
  ['createFolderRequest', () => createFolderRequest('notes/NewFolder')],
  ['renameItemRequest', () => renameItemRequest('notes/old.md', 'new.md')],
  ['deleteItemRequest', () => deleteItemRequest('notes/x.md')],
  ['moveItemRequest', () => moveItemRequest('notes/a.md', 'notes/b.md')],
  ['setItemIconRequest', () => setItemIconRequest('notes/Folder', { color: '#ff0000' })],
];

for (const [name, invoke] of GUARDED_WRAPPERS) {
  test(`Cloud: ${name} отклоняется capability_required без нужных прав`, async () => {
    configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: MIN_CLOUD_CAPABILITIES }));
    installMock();
    await assert.rejects(async () => invoke(), (err) => err?.code === 'capability_required');
    assert.equal(calls.length, 0);
  });
}

test('Cloud: createNoteRequest идёт через runtime-адаптер в /api/cloud/notes и возвращает UUID-ref', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: MIN_CLOUD_CAPABILITIES }));
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || 'GET', body: init?.body, init });
    return {
      ok: true,
      status: 201,
      json: async () => ({
        note: {
          id: UUID_1,
          path: 'Work/T.md',
          name: 'T',
          excerpt: '',
          category: 'Work',
          tags: [],
          pinned: false,
          version: 'v1',
          createdAt: '2026-12-19T10:00:00.000Z',
          updatedAt: '2026-12-19T10:00:00.000Z',
          content: '---\ntitle: T\n---\n',
        },
      }),
    };
  };

  const ref = await createNoteRequest({ title: 'T', category: 'Work', tags: [], content: '' });
  assert.equal(calls[0].url, '/api/cloud/notes');
  assert.equal(ref.id, UUID_1);
  assert.equal(ref.path, 'notes/Work/T.md');
});
