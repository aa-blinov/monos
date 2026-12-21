import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadTreeData,
  loadTreeChildrenRequest,
  loadRecentNotesRequest,
  loadTagsRequest,
  loadDirectoriesRequest,
  checkGitStatus,
  createFolderRequest,
  createNoteRequest,
  syncRequest,
  renameItemRequest,
  deleteItemRequest,
  moveItemRequest,
  setItemIconRequest,
} from './sidebar-api.js';
import { configureVaultRuntime, createLocalRuntime, createCloudRuntime } from './vault/runtime.js';

// The wrappers read the vault runtime, so every test installs the runtime it
// means before asserting anything. Local keeps the exact request shapes;
// Cloud must fail closed before any transport.

const CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];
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
  configureVaultRuntime(createLocalRuntime());
  installMock();
});

test.after(() => {
  globalThis.fetch = originalFetch;
});

test('loadTreeData: GET /api/tree', async () => {
  await loadTreeData();
  assert.equal(lastCall().method, 'GET');
  assert.equal(lastCall().url, '/api/tree');
});

test('loadTreeChildrenRequest: GET /api/tree/children with path and page', async () => {
  await loadTreeChildrenRequest('notes/Work', { limit: 100, offset: 200 });
  assert.equal(lastCall().method, 'GET');
  assert.equal(lastCall().url, '/api/tree/children?path=notes%2FWork&limit=100&offset=200');
});

test('loadTreeChildrenRequest: a cursor page omits the default offset', async () => {
  await loadTreeChildrenRequest('notes/Work', { limit: 50, cursor: 'eyJ2IjoxfQ' });
  assert.equal(lastCall().method, 'GET');
  assert.equal(lastCall().url, '/api/tree/children?path=notes%2FWork&limit=50&cursor=eyJ2IjoxfQ');
});

test('loadRecentNotesRequest: GET /api/notes/recent?limit=5', async () => {
  await loadRecentNotesRequest();
  assert.equal(lastCall().url, '/api/notes/recent?limit=5');
});

test('loadTagsRequest: GET /api/tags', async () => {
  await loadTagsRequest();
  assert.equal(lastCall().url, '/api/tags');
});

test('loadDirectoriesRequest: GET /api/directories', async () => {
  await loadDirectoriesRequest();
  assert.equal(lastCall().url, '/api/directories');
});

test('checkGitStatus: GET /api/git/status', async () => {
  await checkGitStatus();
  assert.equal(lastCall().url, '/api/git/status');
});

test('createFolderRequest: POST /api/directory/create?path=...', async () => {
  await createFolderRequest('notes/NewFolder');
  assert.equal(lastCall().method, 'POST');
  assert.equal(lastCall().url, '/api/directory/create?path=notes%2FNewFolder');
});

test('createNoteRequest: POST /api/notes/create с body (Local через runtime-адаптер)', async () => {
  await createNoteRequest({ title: 'T', category: 'C' });
  assert.equal(lastCall().method, 'POST');
  assert.equal(lastCall().url, '/api/notes/create');
  assert.match(lastCall().body, /"title":"T"/);
});

test('syncRequest: POST /api/git/sync', async () => {
  await syncRequest();
  assert.equal(lastCall().url, '/api/git/sync');
  assert.equal(lastCall().method, 'POST');
});

test('renameItemRequest: POST /api/file/rename?path=...', async () => {
  await renameItemRequest('notes/old.md', 'new.md');
  assert.equal(lastCall().url, '/api/file/rename?path=notes%2Fold.md');
  assert.match(lastCall().body, /"new_name":"new\.md"/);
});

test('deleteItemRequest: DELETE /api/file?path=...', async () => {
  await deleteItemRequest('notes/x.md');
  assert.equal(lastCall().method, 'DELETE');
  assert.equal(lastCall().url, '/api/file?path=notes%2Fx.md');
});

test('moveItemRequest: POST /api/file/move?source=...&target=...', async () => {
  await moveItemRequest('notes/src.md', 'notes/dst.md');
  assert.equal(lastCall().url, '/api/file/move?source=notes%2Fsrc.md&target=notes%2Fdst.md');
});

test('setItemIconRequest: POST /api/directory/icon?path=... с body', async () => {
  await setItemIconRequest('notes/Folder', { icon: 'folder', color: '#ff0000' });
  assert.equal(lastCall().url, '/api/directory/icon?path=notes%2FFolder');
  assert.match(lastCall().body, /"icon":"folder"/);
  assert.match(lastCall().body, /"color":"#ff0000"/);
});

// --- Cloud guards: a Local-only wrapper rejects before any transport ---------

const LOCAL_ONLY_WRAPPERS = [
  ['loadTreeData', () => loadTreeData()],
  ['loadTreeChildrenRequest', () => loadTreeChildrenRequest('notes/Work')],
  ['loadRecentNotesRequest', () => loadRecentNotesRequest()],
  ['loadTagsRequest', () => loadTagsRequest()],
  ['loadDirectoriesRequest', () => loadDirectoriesRequest()],
  ['checkGitStatus', () => checkGitStatus()],
  ['createFolderRequest', () => createFolderRequest('notes/NewFolder')],
  ['syncRequest', () => syncRequest()],
  ['renameItemRequest', () => renameItemRequest('notes/old.md', 'new.md')],
  ['deleteItemRequest', () => deleteItemRequest('notes/x.md')],
  ['moveItemRequest', () => moveItemRequest('notes/a.md', 'notes/b.md')],
  ['setItemIconRequest', () => setItemIconRequest('notes/Folder', { color: '#ff0000' })],
];

for (const [name, invoke] of LOCAL_ONLY_WRAPPERS) {
  test(`Cloud: ${name} отклоняется с capability_required до единого запроса`, async () => {
    configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
    installMock();

    await assert.rejects(async () => invoke(), (err) => err?.code === 'capability_required');
    assert.equal(calls.length, 0, 'no transport call happens without the capability');
  });
}

test('Cloud: createNoteRequest идёт через runtime-адаптер в /api/cloud/notes и возвращает UUID-ref', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || 'GET', body: init?.body, init });
    // No text(): the API client falls back to json(), which carries the note.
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

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/cloud/notes');
  assert.equal(calls[0].method, 'POST');
  const body = JSON.parse(calls[0].body);
  assert.equal(body.path, 'Work/T.md', 'the Cloud create names the portable path');
  // The Cloud adapter builds the frontmatter with upsertFrontmatter, which quotes values.
  assert.match(body.content, /title: "T"/, 'the create writes frontmatter carrying the title');
  assert.equal(ref.id, UUID_1, 'the created ref carries the UUID identity');
  assert.equal(ref.path, 'notes/Work/T.md', 'path is display-only');
  assert.equal(calls.some((call) => call.url.startsWith('/api/notes/create')), false, 'no Local create URL');
});
