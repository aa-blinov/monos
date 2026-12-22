import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadFileContent,
  loadFileInfo,
  loadCategoriesRequest,
  loadBacklinksRequest,
  loadUnlinkedMentionsRequest,
  loadNeighborsRequest,
  loadGraphRequest,
  suggestNotesRequest,
  linkMentionRequest,
  loadBrokenLinksRequest,
  resolveWikiLink,
  loadTrashNotesRequest,
  touchNoteRequest,
  restoreNoteRequest,
  saveFileContent,
  saveFileContentOnLeave,
  saveFileMetadata,
  setItemColorRequest,
  loadLanAccessRequest,
  setLanAccessRequest,
  regenerateLanTokenRequest,
  loadMcpRequest,
  setMcpEnabledRequest,
  regenerateMcpTokenRequest,
  loadStorageRequest,
  chooseNotesFolderRequest,
  forgetNotesFolderRequest,
  loadMaintenanceRequest,
  saveSettingsRequest,
  duplicateNoteRequest,
  bulkTagRequest,
  loadConflictCopyPreview,
  applyConflictCopyMerge,
  uploadAttachment,
  renameAttachment,
  lockNoteRequest,
  deleteFileRequest,
  setPropertyRequest,
} from './editor-api.js';
import { configureVaultRuntime, createCloudRuntime, createLocalRuntime } from './vault/runtime.js';
import { cloudNoteRef, localNoteRef } from './vault/contract.js';

// The wrappers read the explicit vault runtime at call time — there is no
// silent Local default, so every test installs the runtime it means to exercise.

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

function cloudRef(overrides = {}) {
  return cloudNoteRef({
    id: UUID,
    path: 'Work/Alpha.md',
    name: 'Alpha',
    version: 'v1',
    updatedAt: '2026-12-19T10:00:00.000Z',
    ...overrides,
  });
}

function installCloudRuntime() {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
}

let lastCall = null;
let callCount = 0;
const originalFetch = globalThis.fetch;

function mockFetch(url, init) {
  callCount += 1;
  lastCall = { url: String(url), method: init?.method || 'GET', body: init?.body, headers: init?.headers, init };
  return Promise.resolve({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => '{}',
  });
}

test.before(() => { globalThis.fetch = mockFetch; });
test.beforeEach(() => {
  // The Local runtime, explicit — the same install main.js performs.
  configureVaultRuntime(createLocalRuntime());
  globalThis.fetch = mockFetch;
  lastCall = null;
  callCount = 0;
});
test.after(() => {
  globalThis.fetch = originalFetch;
  configureVaultRuntime(null);
});

test('loadFileContent: GET /api/file?path=...', async () => {
  await loadFileContent('notes/foo.md');
  assert.equal(lastCall.method, 'GET');
  assert.equal(lastCall.url, '/api/file?path=notes%2Ffoo.md');
});

test('loadFileContent принимает ref целиком: Local читает его display path', async () => {
  await loadFileContent(localNoteRef('notes/foo.md'));
  assert.equal(lastCall.url, '/api/file?path=notes%2Ffoo.md');
});

test('loadFileInfo: GET /api/file-info?path=...', async () => {
  await loadFileInfo('notes/bar.md');
  assert.equal(lastCall.url, '/api/file-info?path=notes%2Fbar.md');
});

test('loadBacklinksRequest: GET /api/notes/backlinks?path=...', async () => {
  await loadBacklinksRequest('notes/baz.md');
  assert.equal(lastCall.url, '/api/notes/backlinks?path=notes%2Fbaz.md');
});

test('resolveWikiLink: GET /api/notes/resolve-link?name=...', async () => {
  await resolveWikiLink('My Note');
  assert.equal(lastCall.url, '/api/notes/resolve-link?name=My%20Note');
});

test('loadTrashNotesRequest: GET /api/notes/trash?limit=200', async () => {
  await loadTrashNotesRequest();
  assert.equal(lastCall.url, '/api/notes/trash?limit=200');
});

test('touchNoteRequest: POST /api/notes/touch?path=...', async () => {
  await touchNoteRequest('notes/x.md');
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/notes/touch?path=notes%2Fx.md');
});

test('restoreNoteRequest: POST /api/notes/restore?path=...', async () => {
  await restoreNoteRequest('notes/x.md');
  assert.equal(lastCall.url, '/api/notes/restore?path=notes%2Fx.md');
});

test('saveFileContent: POST /api/file с body', async () => {
  await saveFileContent('notes/y.md', '# hi');
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/file?path=notes%2Fy.md');
  assert.match(lastCall.body, /# hi/);
});

test('saveFileContent Local: ref, base_version и normalize табов сохранены', async () => {
  const { tabsToSpaces } = await import('./tabs.js');
  tabsToSpaces.set('2');
  try {
    await saveFileContent(localNoteRef('notes/y.md'), 'a\tb', 'v7');
    assert.equal(lastCall.method, 'POST');
    assert.equal(lastCall.url, '/api/file?path=notes%2Fy.md');
    const body = JSON.parse(lastCall.body);
    assert.equal(body.base_version, 'v7');
    assert.equal(body.content.includes('\t'), false, 'tab normalisation runs before the Local save');
  } finally {
    tabsToSpaces.set('off');
  }
});

test('loadConflictCopyPreview: GET preview с путём копии', async () => {
  await loadConflictCopyPreview('notes/Plan (conflicted copy 2026-10-15 MacBook).md');
  assert.equal(lastCall.method, 'GET');
  assert.equal(lastCall.url, '/api/notes/conflict-copy?path=notes%2FPlan%20(conflicted%20copy%202026-10-15%20MacBook).md');
});

test('applyConflictCopyMerge: POST отправляет текст и обе версии', async () => {
  await applyConflictCopyMerge('notes/Plan (conflicted copy 2026-10-15 MacBook).md', '# merged', 'original-v', 'copy-v');
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/notes/conflict-copy/apply');
  assert.deepEqual(JSON.parse(lastCall.body), {
    path: 'notes/Plan (conflicted copy 2026-10-15 MacBook).md',
    content: '# merged',
    original_version: 'original-v',
    copy_version: 'copy-v',
  });
});

test('setItemColorRequest: POST /api/directory/icon?path=...', async () => {
  await setItemColorRequest('notes/z.md', '#ff0000');
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/directory/icon?path=notes%2Fz.md');
  assert.match(lastCall.body, /#ff0000/);
});

test('MCP settings use their own local endpoints', async () => {
  await loadMcpRequest();
  assert.equal(lastCall.method, 'GET');
  assert.equal(lastCall.url, '/api/mcp');

  await setMcpEnabledRequest(true);
  assert.equal(lastCall.method, 'PUT');
  assert.equal(lastCall.url, '/api/mcp');
  assert.deepEqual(JSON.parse(lastCall.body), { enabled: true });

  await regenerateMcpTokenRequest();
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/mcp/token');
});

test('saveFileContentOnLeave отправляет текст keepalive-запросом с базовой версией', async () => {
  const calls = [];
  globalThis.fetch = (url, init) => { calls.push({ url, init }); return Promise.resolve({ ok: true }); };
  try {
    assert.equal(saveFileContentOnLeave('notes/C# notes.md', 'text', 'v1'), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/file?path=notes%2FC%23%20notes.md');
    assert.equal(calls[0].init.keepalive, true);
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'text', base_version: 'v1' });
  } finally {
    globalThis.fetch = mockFetch;
  }
});

test('saveFileContentOnLeave не шлёт то, что не поместится в keepalive (64 КиБ)', async () => {
  let sent = 0;
  globalThis.fetch = () => { sent += 1; return Promise.resolve({ ok: true }); };
  try {
    assert.equal(saveFileContentOnLeave('notes/a.md', 'x'.repeat(70 * 1024)), false);
    assert.equal(saveFileContentOnLeave('notes/a.md', 'я'.repeat(40 * 1024)), false);
    assert.equal(sent, 0);
  } finally {
    globalThis.fetch = mockFetch;
  }
});

test('duplicateNoteRequest отправляет слово для имени копии, если оно есть', async () => {
  const { duplicateNoteRequest } = await import('./editor-api.js');
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ path: 'notes/a copy.md' }) }; };
  try {
    await duplicateNoteRequest('notes/a.md', 'копия');
    assert.deepEqual(JSON.parse(calls[0].init.body), { suffix: 'копия' });
    await duplicateNoteRequest('notes/a.md');
    assert.equal(calls[1].init.body, undefined);
  } finally {
    globalThis.fetch = mockFetch;
  }
});

// --- Cloud: the whole ref is the identity, every update carries baseVersion ---

test('Cloud loadFileContent: один readNote по UUID, same-origin, снимок с content/version/info', async () => {
  installCloudRuntime();
  const note = { id: UUID, path: 'Work/Alpha.md', name: 'Alpha', version: 'v9', content: '# Alpha', updatedAt: '2026-12-19T10:00:00.000Z' };
  globalThis.fetch = (url, init) => {
    callCount += 1;
    lastCall = { url: String(url), method: init?.method || 'GET', init };
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ note }),
      text: async () => JSON.stringify({ note }),
    });
  };
  try {
    const snapshot = await loadFileContent(cloudRef());
    assert.equal(callCount, 1, 'one readNote, no second request');
    assert.equal(lastCall.url, `/api/cloud/notes/${UUID}`);
    assert.equal(lastCall.init.credentials, 'same-origin');
    assert.equal(snapshot.content, '# Alpha');
    assert.equal(snapshot.version, 'v9');
    assert.ok(snapshot.info, 'the snapshot carries the info together with the content');
    assert.equal(snapshot.ref.id, UUID);
  } finally {
    globalThis.fetch = mockFetch;
  }
});

test('Cloud loadFileContent: path-only ref отклоняется note_ref_required до запроса', async () => {
  installCloudRuntime();
  await assert.rejects(loadFileContent({ path: 'notes/Work/Alpha.md' }), { code: 'note_ref_required' });
  assert.equal(callCount, 0, 'a path never authorizes a Cloud request');
});

test('Cloud saveFileContent: PUT по UUID с baseVersion и same-origin', async () => {
  installCloudRuntime();
  await saveFileContent(cloudRef(), '# hi', 'v1');
  assert.equal(lastCall.method, 'PUT');
  assert.equal(lastCall.url, `/api/cloud/notes/${UUID}`);
  assert.equal(lastCall.init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(lastCall.body), { content: '# hi', baseVersion: 'v1' });
});

test('Cloud saveFileContent: пустая base version падает base_version_required до fetch', async () => {
  installCloudRuntime();
  for (const empty of ['', null, undefined]) {
    callCount = 0;
    await assert.rejects(saveFileContent(cloudRef(), 'text', empty), { code: 'base_version_required' });
    assert.equal(callCount, 0, `baseVersion ${String(empty)} sends nothing`);
  }
});

test('Cloud saveFileContent: whitespace-only и truthy non-string не переписываются клиентом', async () => {
  installCloudRuntime();
  await saveFileContent(cloudRef(), 'text', '   ');
  assert.equal(JSON.parse(lastCall.body).baseVersion, '   ', 'whitespace-only goes to the server validation as-is');
  await saveFileContent(cloudRef(), 'text', 42);
  assert.equal(JSON.parse(lastCall.body).baseVersion, 42, 'a truthy non-string is not silently coerced');
});

test('Cloud saveFileMetadata: base_version маппится в baseVersion, контент уходит через updateNote', async () => {
  installCloudRuntime();
  const result = await saveFileMetadata(cloudRef(), { title: 'Alpha', tags: ['x'], content: '# Alpha', base_version: 'v3' });
  assert.equal(lastCall.method, 'PUT');
  assert.equal(lastCall.url, `/api/cloud/notes/${UUID}`);
  assert.deepEqual(JSON.parse(lastCall.body), { content: '# Alpha', baseVersion: 'v3' });
  assert.ok(result && 'version' in result, 'the metadata saver reads the new version back');
});

test('Cloud saveFileMetadata: пустая base_version падает base_version_required до fetch', async () => {
  installCloudRuntime();
  callCount = 0;
  await assert.rejects(saveFileMetadata(cloudRef(), { title: 'A', content: 'x', base_version: '' }), { code: 'base_version_required' });
  assert.equal(callCount, 0);
});

test('Cloud saveFileContentOnLeave: keepalive PUT по UUID с baseVersion', async () => {
  installCloudRuntime();
  const calls = [];
  globalThis.fetch = (url, init) => {
    calls.push({ url: String(url), init });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' });
  };
  try {
    assert.equal(saveFileContentOnLeave(cloudRef(), 'text', 'v1'), true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `/api/cloud/notes/${UUID}`);
    assert.equal(calls[0].init.method, 'PUT');
    assert.equal(calls[0].init.keepalive, true);
    assert.equal(calls[0].init.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'text', baseVersion: 'v1' });
  } finally {
    globalThis.fetch = mockFetch;
  }
});

test('Cloud saveFileContentOnLeave: пустая base version бросает base_version_required и не шлёт', async () => {
  installCloudRuntime();
  callCount = 0;
  assert.throws(() => saveFileContentOnLeave(cloudRef(), 'text', ''), { code: 'base_version_required' });
  assert.throws(() => saveFileContentOnLeave(cloudRef(), 'text', null), { code: 'base_version_required' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(callCount, 0);
});

test('Cloud saveFileContentOnLeave: лимит 60 КиБ сохранён', async () => {
  installCloudRuntime();
  callCount = 0;
  assert.equal(saveFileContentOnLeave(cloudRef(), 'x'.repeat(70 * 1024), 'v1'), false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(callCount, 0);
});

// --- Capability fail-closed: without the capability the wrapper rejects before fetch ---

test('Cloud: обёртки Local-поверхностей отклоняются capability_required до fetch', async () => {
  installCloudRuntime();
  const rejections = [
    () => uploadAttachment(cloudRef(), { name: 'a.png', type: 'image/png' }),
    () => renameAttachment(cloudRef(), 'notes/a.png', 'b.png'),
    () => resolveWikiLink('Alpha'),
    () => loadTrashNotesRequest(),
    () => touchNoteRequest(cloudRef()),
    () => restoreNoteRequest(cloudRef()),
    () => setItemColorRequest(cloudRef(), '#fff'),
    () => lockNoteRequest(cloudRef(), 'pw'),
    () => deleteFileRequest(cloudRef()),
    () => setPropertyRequest(cloudRef(), { key: 'k', value: 'v' }),
    () => loadConflictCopyPreview(cloudRef()),
    () => applyConflictCopyMerge(cloudRef(), 'x', 'v1', 'v2'),
  ];
  for (const run of rejections) {
    callCount = 0;
    await assert.rejects(run(), { code: 'capability_required' });
    assert.equal(callCount, 0, 'the wrapper fails closed before any transport');
  }
});

test('Local: те же обёртки работают, capability есть', async () => {
  // beforeEach installed the Local runtime, which carries these capabilities.
  await deleteFileRequest(localNoteRef('notes/x.md'));
  assert.equal(lastCall.method, 'DELETE');
  await lockNoteRequest(localNoteRef('notes/x.md'), 'pw');
  assert.equal(lastCall.url, '/api/file/lock?path=notes%2Fx.md');
  await setPropertyRequest(localNoteRef('notes/x.md'), { key: 'k', value: 'v' });
  assert.equal(lastCall.method, 'PUT');
});

const rawEditorWrappers = [
  ['tags.list', () => loadCategoriesRequest()],
  ['links.resolve', () => loadBacklinksRequest('notes/a.md')],
  ['links.resolve', () => loadUnlinkedMentionsRequest('notes/a.md')],
  ['links.resolve', () => linkMentionRequest('notes/a.md', 'notes/b.md')],
  ['links.resolve', () => loadBrokenLinksRequest()],
  ['map', () => loadNeighborsRequest('notes/a.md')],
];

test('unconfigured runtime: reads refuse Local-looking and Cloud refs before fetch', () => {
  configureVaultRuntime(null);
  callCount = 0;
  for (const ref of ['notes/foo.md', cloudRef()]) {
    assert.throws(() => loadFileContent(ref), { code: 'vault_runtime_missing' });
    assert.throws(() => loadFileInfo(ref), { code: 'vault_runtime_missing' });
  }
  assert.equal(callCount, 0, 'no read falls back to the Local transport');
});

test('unconfigured runtime: writes refuse Local-looking and Cloud refs before fetch', async () => {
  configureVaultRuntime(null);
  callCount = 0;
  for (const ref of ['notes/foo.md', cloudRef()]) {
    await assert.rejects(saveFileContent(ref, 'text', 'v1'), { code: 'vault_runtime_missing' });
    await assert.rejects(saveFileMetadata(ref, { content: 'text', base_version: 'v1' }), { code: 'vault_runtime_missing' });
    assert.throws(() => saveFileContentOnLeave(ref, 'text', 'v1'), { code: 'vault_runtime_missing' });
  }
  assert.equal(callCount, 0, 'no write falls back to the Local transport');
});

test('unconfigured runtime: raw editor wrappers refuse before fetch', async () => {
  configureVaultRuntime(null);
  for (const [, run] of rawEditorWrappers) {
    callCount = 0;
    await assert.rejects(run(), { code: 'vault_runtime_missing' });
    assert.equal(callCount, 0);
  }
});

test('Cloud: raw editor wrappers require their Local capabilities before fetch', async () => {
  installCloudRuntime();
  for (const [capability, run] of rawEditorWrappers) {
    callCount = 0;
    await assert.rejects(run(), (error) => {
      assert.equal(error.code, 'capability_required');
      assert.equal(error.message, `The vault runtime lacks the capability: ${capability}`);
      return true;
    });
    assert.equal(callCount, 0, `${capability} refuses before transport`);
  }
});

test('Local: raw editor wrappers refuse when their capability is absent', async () => {
  const local = createLocalRuntime();
  configureVaultRuntime({ ...local, capabilities: [] });
  for (const [capability, run] of rawEditorWrappers) {
    callCount = 0;
    await assert.rejects(run(), (error) => {
      assert.equal(error.code, 'capability_required');
      assert.equal(error.message, `The vault runtime lacks the capability: ${capability}`);
      return true;
    });
    assert.equal(callCount, 0, `${capability} is checked in Local mode too`);
  }
});

test('Local: raw editor wrappers keep their request shapes with explicit capabilities', async () => {
  await loadCategoriesRequest();
  assert.equal(lastCall.url, '/api/categories');
  await loadBacklinksRequest('notes/a.md');
  assert.equal(lastCall.url, '/api/notes/backlinks?path=notes%2Fa.md');
  await loadUnlinkedMentionsRequest('notes/a.md');
  assert.equal(lastCall.url, '/api/notes/unlinked-mentions?path=notes%2Fa.md');
  await linkMentionRequest('notes/a.md', 'notes/b.md');
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/notes/link-mention?path=notes%2Fa.md');
  assert.deepEqual(JSON.parse(lastCall.body), { target: 'notes/b.md' });
  await loadBrokenLinksRequest();
  assert.equal(lastCall.url, '/api/notes/broken-links');
  await loadNeighborsRequest('notes/a.md');
  assert.equal(lastCall.url, '/api/notes/neighbors?path=notes%2Fa.md');
});

const localOnlyAdminWrappers = [
  ['lan', () => loadLanAccessRequest()],
  ['lan', () => setLanAccessRequest(true)],
  ['lan', () => regenerateLanTokenRequest()],
  ['mcp', () => loadMcpRequest()],
  ['mcp', () => setMcpEnabledRequest(true)],
  ['mcp', () => regenerateMcpTokenRequest()],
  ['settings.sync', () => loadStorageRequest()],
  ['settings.sync', () => chooseNotesFolderRequest()],
  ['settings.sync', () => forgetNotesFolderRequest()],
  ['settings.sync', () => loadMaintenanceRequest()],
  ['settings.sync', () => saveSettingsRequest({ theme: 'gruvbox' })],
  ['tags.list', () => bulkTagRequest(['notes/a.md'], 'work')],
];

test('Cloud: duplicateNoteRequest posts to /api/cloud/notes/:id/duplicate with UUID ref', async () => {
  installCloudRuntime();
  callCount = 0;
  const ref = cloudRef();
  await duplicateNoteRequest(ref, 'copy');
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/duplicate`);
  assert.deepEqual(JSON.parse(lastCall.body), { suffix: 'copy' });
});

test('Cloud full parity: editor wrappers route to /api/cloud/* with UUIDs and never Local /api/*', async () => {
  const { CLOUD_PARITY_CAPABILITIES } = await import('./vault/contract.js');
  configureVaultRuntime(createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: CLOUD_PARITY_CAPABILITIES }));
  const ref = cloudRef();
  await loadCategoriesRequest();
  assert.equal(lastCall.url, '/api/cloud/categories');
  await loadBacklinksRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/backlinks`);
  await loadUnlinkedMentionsRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/unlinked-mentions`);
  await loadNeighborsRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/neighbors`);
  await loadBrokenLinksRequest();
  assert.equal(lastCall.url, '/api/cloud/notes/broken-links');
  await loadGraphRequest(true);
  assert.equal(lastCall.url, '/api/cloud/graph?orphans=1');
  await suggestNotesRequest('alp', 10);
  assert.equal(lastCall.url, '/api/cloud/notes/suggest?q=alp&limit=10');
  await lockNoteRequest(ref, 'pw');
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/lock`);
  await setPropertyRequest(ref, { key: 'status', value: 'done' });
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/property`);
  await loadTrashNotesRequest();
  assert.equal(lastCall.url, '/api/cloud/trash?limit=200');
  await deleteFileRequest(ref);
  assert.equal(lastCall.method, 'DELETE');
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}`);
  await restoreNoteRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/trash/${ref.id}/restore`);
  await bulkTagRequest([ref], 'work', false);
  assert.equal(lastCall.url, '/api/cloud/notes/bulk-tag');
  assert.deepEqual(JSON.parse(lastCall.body), { ids: [ref.id], paths: [], tag: 'work', remove: false });
});

test('unconfigured runtime: remaining Local-only wrappers refuse before fetch', async () => {
  configureVaultRuntime(null);
  for (const [, run] of localOnlyAdminWrappers) {
    callCount = 0;
    await assert.rejects(run(), { code: 'vault_runtime_missing' });
    assert.equal(callCount, 0);
  }
});

test('Cloud: remaining Local-only wrappers require their Local capabilities before fetch', async () => {
  installCloudRuntime();
  for (const [capability, run] of localOnlyAdminWrappers) {
    callCount = 0;
    await assert.rejects(run(), (error) => {
      assert.equal(error.code, 'capability_required');
      assert.equal(error.message, `The vault runtime lacks the capability: ${capability}`);
      return true;
    });
    assert.equal(callCount, 0, `${capability} refuses before transport`);
  }
});

test('Local: remaining Local-only wrappers keep their request shapes with explicit capabilities', async () => {
  await loadLanAccessRequest();
  assert.equal(lastCall.url, '/api/lan');
  await setLanAccessRequest(true);
  assert.equal(lastCall.method, 'PUT');
  assert.equal(lastCall.url, '/api/lan');
  await regenerateLanTokenRequest();
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/lan/token');
  await loadStorageRequest();
  assert.equal(lastCall.url, '/api/storage');
  await chooseNotesFolderRequest();
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/storage/folder');
  await forgetNotesFolderRequest();
  assert.equal(lastCall.method, 'DELETE');
  assert.equal(lastCall.url, '/api/storage/folder');
  await loadMaintenanceRequest();
  assert.equal(lastCall.url, '/api/notes/maintenance');
  await saveSettingsRequest({ theme: 'gruvbox' });
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/settings');
  await bulkTagRequest(['notes/a.md'], 'work');
  assert.equal(lastCall.method, 'POST');
  assert.equal(lastCall.url, '/api/notes/bulk-tag');
});
