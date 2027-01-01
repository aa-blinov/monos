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
  loadMaintenanceRequest,
  saveSettingsRequest,
  duplicateNoteRequest,
  bulkTagRequest,
  uploadAttachment,
  renameAttachment,
  lockNoteRequest,
  unlockNoteRequest,
  relockNoteRequest,
  unprotectNoteRequest,
  deleteFileRequest,
  deleteFilePermanentlyRequest,
  setPropertyRequest,
  loadPropertyTableRequest,
} from './editor-api.js';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';
import { CLOUD_PARITY_CAPABILITIES, cloudNoteRef } from './vault/contract.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const MIN_CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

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

function installCloudRuntime(capabilities = MIN_CLOUD_CAPABILITIES) {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities }));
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
  installCloudRuntime();
  globalThis.fetch = mockFetch;
  lastCall = null;
  callCount = 0;
});
test.after(() => {
  globalThis.fetch = originalFetch;
  configureVaultRuntime(null);
});

test('Cloud loadFileContent: один readNote по UUID, same-origin, снимок с content/version/info', async () => {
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
    assert.equal(callCount, 1);
    assert.equal(lastCall.url, `/api/cloud/notes/${UUID}`);
    assert.equal(lastCall.init.credentials, 'same-origin');
    assert.equal(snapshot.content, '# Alpha');
    assert.equal(snapshot.version, 'v9');
    assert.ok(snapshot.info);
    assert.equal(snapshot.ref.id, UUID);
  } finally {
    globalThis.fetch = mockFetch;
  }
});

test('Cloud loadFileContent: path-only ref отклоняется note_ref_required до запроса', async () => {
  await assert.rejects(loadFileContent({ path: 'notes/Work/Alpha.md' }), { code: 'note_ref_required' });
  assert.equal(callCount, 0);
});

test('Cloud saveFileContent: PUT по UUID с baseVersion и same-origin', async () => {
  await saveFileContent(cloudRef(), '# hi', 'v1');
  assert.equal(lastCall.method, 'PUT');
  assert.equal(lastCall.url, `/api/cloud/notes/${UUID}`);
  assert.equal(lastCall.init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(lastCall.body), { content: '# hi', baseVersion: 'v1' });
});

test('Cloud saveFileContent: пустая base version падает base_version_required до fetch', async () => {
  for (const empty of ['', null, undefined]) {
    callCount = 0;
    await assert.rejects(saveFileContent(cloudRef(), 'text', empty), { code: 'base_version_required' });
    assert.equal(callCount, 0);
  }
});

test('Cloud saveFileMetadata: base_version маппится в baseVersion, контент уходит через updateNote', async () => {
  const result = await saveFileMetadata(cloudRef(), { title: 'Alpha', tags: ['x'], content: '# Alpha', base_version: 'v3' });
  assert.equal(lastCall.method, 'PUT');
  assert.equal(lastCall.url, `/api/cloud/notes/${UUID}`);
  assert.deepEqual(JSON.parse(lastCall.body), { content: '# Alpha', baseVersion: 'v3' });
  assert.ok(result && 'version' in result);
});

test('Cloud saveFileContentOnLeave: keepalive PUT по UUID с baseVersion и лимитом 60 КиБ', async () => {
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
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'text', baseVersion: 'v1' });
    assert.equal(saveFileContentOnLeave(cloudRef(), 'x'.repeat(70 * 1024), 'v1'), false);
    assert.throws(() => saveFileContentOnLeave(cloudRef(), 'text', ''), { code: 'base_version_required' });
  } finally {
    globalThis.fetch = mockFetch;
  }
});

test('Cloud: обёртки без нужного capability отклоняются capability_required до fetch', async () => {
  const rejections = [
    () => uploadAttachment(cloudRef(), { name: 'a.png', type: 'image/png' }),
    () => renameAttachment(cloudRef(), 'notes/a.png', 'b.png'),
    () => resolveWikiLink('Alpha'),
    () => loadTrashNotesRequest(),
    () => touchNoteRequest(cloudRef()),
    () => restoreNoteRequest(cloudRef()),
    () => setItemColorRequest(cloudRef(), '#fff'),
    () => lockNoteRequest(cloudRef(), 'pw'),
    () => unlockNoteRequest(cloudRef(), 'pw'),
    () => relockNoteRequest(cloudRef()),
    () => unprotectNoteRequest(cloudRef(), 'pw'),
    () => deleteFileRequest(cloudRef()),
    () => deleteFilePermanentlyRequest(cloudRef()),
    () => setPropertyRequest(cloudRef(), { key: 'k', value: 'v' }),
    () => loadPropertyTableRequest(),
    () => loadCategoriesRequest(),
    () => loadBacklinksRequest(cloudRef()),
    () => loadUnlinkedMentionsRequest(cloudRef()),
    () => linkMentionRequest(cloudRef(), 'notes/b.md'),
    () => loadBrokenLinksRequest(),
    () => loadNeighborsRequest(cloudRef()),
    () => loadGraphRequest(true),
    () => suggestNotesRequest('a'),
    () => bulkTagRequest([cloudRef()], 'work'),
  ];
  for (const run of rejections) {
    callCount = 0;
    await assert.rejects(run(), { code: 'capability_required' });
    assert.equal(callCount, 0);
  }
});

test('unconfigured runtime: все вызовы отклоняются vault_runtime_missing до fetch', async () => {
  configureVaultRuntime(null);
  callCount = 0;
  assert.throws(() => loadFileContent(cloudRef()), { code: 'vault_runtime_missing' });
  assert.throws(() => loadFileInfo(cloudRef()), { code: 'vault_runtime_missing' });
  await assert.rejects(saveFileContent(cloudRef(), 'text', 'v1'), { code: 'vault_runtime_missing' });
  assert.throws(() => saveFileContentOnLeave(cloudRef(), 'text', 'v1'), { code: 'vault_runtime_missing' });
  await assert.rejects(loadCategoriesRequest(), { code: 'vault_runtime_missing' });
  await assert.rejects(loadMaintenanceRequest(), { code: 'vault_runtime_missing' });
  assert.equal(callCount, 0);
});

test('Cloud full parity: все editor-обёртки обращаются к /api/cloud/*', async () => {
  installCloudRuntime(CLOUD_PARITY_CAPABILITIES);
  const ref = cloudRef();
  await duplicateNoteRequest(ref, 'copy');
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/duplicate`);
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
  await unlockNoteRequest(ref, 'pw');
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/unlock`);
  await relockNoteRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/relock`);
  await unprotectNoteRequest(ref, 'pw');
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/unprotect`);
  await setPropertyRequest(ref, { key: 'status', value: 'done' });
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/property`);
  await loadPropertyTableRequest({ query: 'tag:x' });
  assert.match(lastCall.url, /^\/api\/cloud\/notes\/table\?/);
  await loadTrashNotesRequest();
  assert.equal(lastCall.url, '/api/cloud/trash?limit=200');
  await touchNoteRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}/touch`);
  await deleteFileRequest(ref);
  assert.equal(lastCall.method, 'DELETE');
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}`);
  await deleteFilePermanentlyRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/notes/${ref.id}?permanent=1`);
  await restoreNoteRequest(ref);
  assert.equal(lastCall.url, `/api/cloud/trash/${ref.id}/restore`);
  await loadMaintenanceRequest();
  assert.equal(lastCall.url, '/api/cloud/notes/maintenance');
  await saveSettingsRequest({ theme: 'washi' });
  assert.equal(lastCall.url, '/api/cloud/preferences');
  await bulkTagRequest([ref], 'work', false);
  assert.equal(lastCall.url, '/api/cloud/notes/bulk-tag');
  assert.deepEqual(JSON.parse(lastCall.body), { ids: [ref.id], paths: [], tag: 'work', remove: false });
});

test('Cloud saveFileContent: offlineDraft ref skips client requireBaseVersion and delegates to adapter', async () => {
  let received = null;
  configureVaultRuntime({
    mode: 'cloud',
    user: { id: 'u1' },
    vaultId: 'v1',
    capabilities: CLOUD_PARITY_CAPABILITIES,
    adapter: {
      requireCapability() {},
      updateNote: async (ref, opts) => {
        received = { ref, opts };
        return { ref, version: '', offlineQueued: true };
      },
    },
  });
  const res = await saveFileContent({ ...cloudRef(), offlineDraft: true }, 'draft text', '');
  assert.equal(res.offlineQueued, true);
  assert.equal(received.opts.baseVersion, '');
});

test('Cloud deleteFile/uploadAttachment fall back cleanly on legacy adapters without offline helper methods', async () => {
  const legacyCalls = [];
  configureVaultRuntime({
    mode: 'cloud',
    user: { id: 'u1' },
    vaultId: 'v1',
    capabilities: CLOUD_PARITY_CAPABILITIES,
    adapter: {
      requireCapability() {},
      requireResolvedId: () => UUID,
      cloudDel: async (url) => { legacyCalls.push({ method: 'DELETE', url }); return { ok: true }; },
      cloudFetchRaw: async (url) => {
        legacyCalls.push({ method: 'POST', url });
        return { ok: true, status: 201, json: async () => ({ id: 'a1' }) };
      },
    },
  });
  await deleteFileRequest(cloudRef());
  await deleteFilePermanentlyRequest(cloudRef());
  const att = await uploadAttachment(cloudRef(), new File(['x'], 'f.txt', { type: 'text/plain' }));
  assert.equal(att.id, 'a1');
  assert.equal(legacyCalls.length, 3);
});

test('Cloud saveFileMetadata (without content), linkMentionRequest, renameAttachment, setItemColorRequest', async () => {
  const seen = [];
  configureVaultRuntime({
    mode: 'cloud',
    user: { id: 'u1' },
    vaultId: 'v1',
    capabilities: CLOUD_PARITY_CAPABILITIES,
    adapter: {
      requireCapability() {},
      requireResolvedId: () => UUID,
      resolveNoteId: (x) => (x && x.id ? x.id : null),
      cloudPut: async (url) => { seen.push(url); return { ok: true }; },
      cloudPost: async (url) => { seen.push(url); return { ok: true }; },
      updateNote: async () => ({ version: 'v2', modified: '2026-01-01' }),
    },
  });
  await saveFileMetadata(cloudRef(), { title: 'OnlyMeta' });
  await saveFileMetadata(cloudRef(), { title: 'WithContent', content: 'body', base_version: 'v1' });
  await linkMentionRequest(cloudRef(), { id: UUID, path: 'notes/Target.md' });
  await linkMentionRequest(cloudRef(), 'notes/Target.md');
  await renameAttachment(cloudRef(), 'notes/_attachments/a.png', 'b.png');
  await setItemColorRequest(cloudRef(), 'red');
  await setItemColorRequest('notes/Folder', 'blue');
  assert.ok(seen.length >= 6);
});
