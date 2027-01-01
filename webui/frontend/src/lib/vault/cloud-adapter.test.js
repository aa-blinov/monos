import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudAdapter } from './cloud-adapter.js';
import { ApiError } from '../api/client.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const ALL_CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'cloud.session'];

const SUMMARY = {
  id: UUID,
  path: 'Folder/A.md',
  name: 'A',
  excerpt: 'ex',
  category: 'Work',
  tags: ['x'],
  pinned: true,
  version: 'v1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-19T10:00:00.000Z',
};

const CONTENT = '---\ntitle: "A"\ncategory: "Work"\ntags: ["x"]\npinned: true\n---\n\nBody';
const DETAIL = { ...SUMMARY, content: CONTENT };

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function installFetch(router) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const record = { url: String(url), method: init.method || 'GET', init };
    calls.push(record);
    const answer = router(record);
    if (!answer) throw new Error(`unexpected request: ${record.method} ${record.url}`);
    return jsonResponse(answer.status ?? 200, answer.body);
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

test('listNotes requests only limit and offset with same-origin credentials and maps the DTO', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/cloud/notes')) {
      return { body: { notes: [SUMMARY], total: 7, limit: 36, offset: 0, hasMore: true } };
    }
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const page = await adapter.listNotes({ limit: 36, offset: 0 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, '/api/cloud/notes?limit=36&offset=0');
    assert.equal(calls[0].url.includes('sort'), false, 'no persisted Local sort leaks into a Cloud request');
    assert.equal(calls[0].url.includes('tag'), false, 'no persisted Local tag leaks into a Cloud request');
    assert.equal(calls[0].init.credentials, 'same-origin');

    assert.equal(page.total, 7);
    assert.equal(page.hasMore, true);
    const ref = page.notes[0];
    assert.equal(ref.id, UUID, 'Cloud identity is the UUID');
    assert.equal(ref.path, 'notes/Folder/A.md', 'the display path carries the notes/ prefix');
    assert.equal(ref.portablePath, 'Folder/A.md');
    assert.equal(ref.name, 'A');
    assert.equal(ref.isDir, false);
    assert.equal(ref.version, 'v1');
    assert.equal(ref.modified, '2026-12-19T10:00:00.000Z');
    assert.equal(ref.excerpt, 'ex');
    assert.equal(ref.category, 'Work');
    assert.deepEqual(ref.tags, ['x']);
    assert.equal(ref.pinned, true);
  } finally {
    restore();
  }
});

test('readNote builds the whole snapshot from one GET whose URL carries the UUID, not the path', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/cloud/notes/')) return { body: { note: DETAIL } };
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const snapshot = await adapter.readNote({ id: UUID, path: 'notes/Folder/A.md', portablePath: 'Folder/A.md' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, `/api/cloud/notes/${UUID}`);
    assert.equal(calls[0].url.includes('Folder'), false, 'the portable path never authorizes a Cloud request');
    assert.equal(calls[0].url.includes('A.md'), false);
    assert.equal(calls[0].init.credentials, 'same-origin');

    assert.equal(snapshot.content, CONTENT);
    assert.equal(snapshot.ref.id, UUID);
    assert.equal(snapshot.ref.path, 'notes/Folder/A.md');
    assert.equal(snapshot.ref.version, 'v1');
    assert.equal(snapshot.info.path, 'notes/Folder/A.md');
    assert.equal(snapshot.info.name, 'A');
    assert.equal(snapshot.info.color, null, 'unsupported in Cloud: null, not fetched');
    assert.equal(snapshot.info.modified, '2026-12-19T10:00:00.000Z');
    assert.equal(snapshot.info.created, '2026-12-01T00:00:00.000Z');
    assert.deepEqual(snapshot.info.metadata, { title: 'A', date: null, category: 'Work', tags: ['x'], pinned: true, favorite: false });
    assert.deepEqual(snapshot.info.properties, [], 'unsupported in Cloud: empty, not fetched');
    assert.equal(snapshot.info.locked, false);
    assert.equal(snapshot.info.unlocked, false);
  } finally {
    restore();
  }
});

test('readNote refuses a path-only ref with note_ref_required before any transport', async () => {
  const { calls, restore } = installFetch(() => null);
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    for (const ref of [
      { id: 'notes/Folder/A.md', path: 'notes/Folder/A.md', portablePath: 'Folder/A.md' },
      { path: 'notes/Folder/A.md', portablePath: 'Folder/A.md' },
      'notes/Folder/A.md',
      {},
    ]) {
      await assert.rejects(adapter.readNote(ref), (err) => err.code === 'note_ref_required');
    }
    assert.equal(calls.length, 0, 'a path-only ref never reaches the transport');
  } finally {
    restore();
  }
});

test('openRoute answers ref + snapshot from one GET for a UUID and refuses a path route key', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/cloud/notes/')) return { body: { note: DETAIL } };
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const result = await adapter.openRoute(UUID);
    assert.equal(calls.length, 1, 'exactly one GET builds both the ref and the snapshot');
    assert.equal(calls[0].url, `/api/cloud/notes/${UUID}`);
    assert.equal(result.ref.id, UUID);
    assert.ok(result.snapshot, 'the snapshot comes with the ref');
    assert.equal(result.snapshot.content, CONTENT);
    assert.equal(result.snapshot.ref.id, UUID);

    calls.length = 0;
    await assert.rejects(adapter.openRoute('Folder/A.md'), (err) => err.code === 'note_ref_required');
    assert.equal(calls.length, 0, 'a path route key never reaches the transport');
  } finally {
    restore();
  }
});

test('createNote applies the frontend upsertFrontmatter before creating at the derived path', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url === '/api/cloud/notes' && record.method === 'POST') {
      return { status: 201, body: { note: DETAIL } };
    }
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const ref = await adapter.createNote({ title: 'A', category: 'Work', tags: ['x'], content: 'Body' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/cloud/notes');
    assert.equal(calls[0].init.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      path: 'Work/A.md',
      content: '---\ntitle: "A"\ncategory: "Work"\ntags: ["x"]\n---\n\nBody',
    });
    assert.equal(ref.id, UUID);
    assert.equal(ref.path, 'notes/Folder/A.md');

    await adapter.createNote({ title: 'Loose', category: '', tags: [], content: '' });
    assert.deepEqual(JSON.parse(calls[1].init.body), {
      path: 'Loose.md',
      content: '---\ntitle: "Loose"\ntags: []\n---\n\n',
    });
  } finally {
    restore();
  }
});

test('createNoteAt posts the portable path and content for conflict copies', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url === '/api/cloud/notes' && record.method === 'POST') {
      return { status: 201, body: { note: { ...DETAIL, id: '223e4567-e89b-42d3-a456-426614174000', path: 'Folder/Copy.md' } } };
    }
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const ref = await adapter.createNoteAt({ portablePath: 'Folder/Copy.md', content: 'copy body' });
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(calls[0].init.body), { path: 'Folder/Copy.md', content: 'copy body' });
    assert.equal(ref.id, '223e4567-e89b-42d3-a456-426614174000');
    assert.equal(ref.portablePath, 'Folder/Copy.md');
    assert.equal(ref.path, 'notes/Folder/Copy.md');
  } finally {
    restore();
  }
});

test('updateNote sends { content, baseVersion } by UUID and returns the new version', async () => {
  const updated = { ...DETAIL, version: 'v2', updatedAt: '2026-12-19T12:00:00.000Z' };
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/cloud/notes/')) return { body: { note: updated } };
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const result = await adapter.updateNote(
      { id: UUID, path: 'notes/Folder/A.md', portablePath: 'Folder/A.md', version: 'v1' },
      { content: 'new text', baseVersion: 'v1' },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].url, `/api/cloud/notes/${UUID}`);
    assert.equal(calls[0].url.includes('Folder'), false);
    assert.equal(calls[0].init.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'new text', baseVersion: 'v1' });
    assert.equal(result.version, 'v2');
    assert.equal(result.modified, '2026-12-19T12:00:00.000Z');
    assert.equal(result.ref.id, UUID);
    assert.equal(result.ref.version, 'v2');

    await adapter.updateNote({ id: UUID, path: 'notes/Folder/A.md' }, { content: 'x', baseVersion: 'v2', keepalive: true });
    assert.equal(calls[1].init.keepalive, true, 'the keepalive flag reaches the transport');

    calls.length = 0;
    await assert.rejects(
      adapter.updateNote({ id: 'notes/Folder/A.md', path: 'notes/Folder/A.md' }, { content: 'x', baseVersion: 'v1' }),
      (err) => err.code === 'note_ref_required',
    );
    assert.equal(calls.length, 0);
  } finally {
    restore();
  }
});

test('updateNote refuses a missing baseVersion with base_version_required before any transport', async () => {
  const updated = { ...DETAIL, version: 'v2', updatedAt: '2026-12-19T12:00:00.000Z' };
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/cloud/notes/')) return { body: { note: updated } };
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const ref = { id: UUID, path: 'notes/Folder/A.md', portablePath: 'Folder/A.md', version: 'v1' };
    // Every missing form: omitted, explicit undefined, null, empty string, and no options at all.
    // JSON serialization would drop an undefined baseVersion, emitting an unversioned PUT.
    for (const options of [
      { content: 'x' },
      { content: 'x', baseVersion: undefined },
      { content: 'x', baseVersion: null },
      { content: 'x', baseVersion: '' },
    ]) {
      await assert.rejects(adapter.updateNote(ref, options), (err) => err.code === 'base_version_required');
    }
    await assert.rejects(adapter.updateNote(ref), (err) => err.code === 'base_version_required');
    assert.equal(calls.length, 0, 'no transport call happens without a baseVersion');

    // A valid baseVersion still sends the exact Cloud body.
    await adapter.updateNote(ref, { content: 'new text', baseVersion: 'v1' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].url, `/api/cloud/notes/${UUID}`);
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'new text', baseVersion: 'v1' });
  } finally {
    restore();
  }
});

test('a Cloud 401 invokes onUnauthorized once per 401 response and always rethrows, never falling back to Local', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let unauthorizedCalls = 0;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse(401, { detail: 'Unauthorized', code: 'unauthorized' });
  };
  try {
    const adapter = createCloudAdapter({
      capabilities: ALL_CLOUD_CAPABILITIES,
      onUnauthorized: () => { unauthorizedCalls += 1; },
    });
    await assert.rejects(adapter.listNotes({ limit: 36, offset: 0 }), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 401);
      return true;
    });
    assert.equal(unauthorizedCalls, 1, 'the first 401 response fires the handler once');
    // A later, separate 401 response must fire the handler again: burst handling
    // belongs to Task 4's injected reload/idempotent session gate, not here.
    await assert.rejects(adapter.readNote({ id: UUID, path: 'notes/Folder/A.md' }), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 401);
      return true;
    });
    assert.equal(unauthorizedCalls, 2, 'each 401 response fires the handler once — no adapter-lifetime suppression');
    assert.equal(calls.length, 2);
    assert.ok(calls.every((url) => url.startsWith('/api/cloud')), 'no Local endpoint is ever called');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a network failure rethrows without onUnauthorized and without any Local fallback', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let unauthorizedCalls = 0;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    throw new TypeError('NetworkError: fetch failed');
  };
  try {
    const adapter = createCloudAdapter({
      capabilities: ALL_CLOUD_CAPABILITIES,
      onUnauthorized: () => { unauthorizedCalls += 1; },
    });
    await assert.rejects(adapter.listNotes({ limit: 36, offset: 0 }), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 0);
      return true;
    });
    assert.equal(unauthorizedCalls, 0, 'only a 401 invites the unauthorized handler');
    assert.ok(calls.every((url) => url.startsWith('/api/cloud')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a capability the server did not return fails closed before transport', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/cloud/notes')) {
      return { body: { notes: [], total: 0, limit: 36, offset: 0, hasMore: false } };
    }
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ['notes.list', 'cloud.session'] });
    const page = await adapter.listNotes({ limit: 36, offset: 0 });
    assert.equal(page.notes.length, 0);
    await assert.rejects(
      adapter.readNote({ id: UUID, path: 'notes/A.md' }),
      (err) => err.code === 'capability_required',
    );
    await assert.rejects(
      adapter.createNote({ title: 'A' }),
      (err) => err.code === 'capability_required',
    );
    await assert.rejects(
      adapter.updateNote({ id: UUID, path: 'notes/A.md' }, { content: 'x', baseVersion: 'v1' }),
      (err) => err.code === 'capability_required',
    );
    assert.equal(calls.length, 1, 'only the granted list call reached the transport');
  } finally {
    restore();
  }
});

test('parity DTO fields and path-to-UUID registry work without leaking paths into Cloud URLs', async () => {
  const parityDetail = {
    ...DETAIL,
    color: 'blue',
    date: '2026-12-20',
    favorite: true,
    properties: [{ key: 'status', value: 'done' }],
    locked: true,
    unlocked: true,
    lastOpened: '2026-12-21T00:00:00.000Z',
  };
  const { calls, restore } = installFetch((record) => {
    if (record.url === `/api/cloud/notes/${UUID}`) return { body: { note: parityDetail } };
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    const snapshot = await adapter.readNote({ id: UUID, path: 'notes/Folder/A.md' });
    assert.equal(snapshot.ref.color, 'blue');
    assert.equal(snapshot.ref.date, '2026-12-20');
    assert.equal(snapshot.ref.favorite, true);
    assert.equal(snapshot.ref.locked, true);
    assert.equal(snapshot.ref.unlocked, true);
    assert.equal(snapshot.ref.lastOpened, '2026-12-21T00:00:00.000Z');
    assert.equal(snapshot.info.color, 'blue');
    assert.equal(snapshot.info.metadata.date, '2026-12-20');
    assert.equal(snapshot.info.metadata.favorite, true);
    assert.deepEqual(snapshot.info.properties, [{ key: 'status', value: 'done' }]);
    assert.equal(adapter.resolveNoteId('notes/Folder/A.md'), UUID);
    assert.equal(adapter.resolveNoteId('Folder/A.md'), UUID);
    assert.equal(adapter.requireResolvedId({ path: 'notes/Folder/A.md' }), UUID);
    assert.throws(() => adapter.requireResolvedId('notes/Unknown.md'), (err) => err.code === 'note_ref_required');
    assert.equal(calls.length, 1);
  } finally {
    restore();
  }
});

test('every Cloud adapter request stays inside /api/cloud', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url === '/api/cloud/notes' && record.method === 'POST') return { status: 201, body: { note: DETAIL } };
    if (record.url.startsWith('/api/cloud/notes/')) return { body: { note: DETAIL } };
    if (record.url.startsWith('/api/cloud/notes')) {
      return { body: { notes: [SUMMARY], total: 1, limit: 36, offset: 0, hasMore: false } };
    }
    return null;
  });
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES });
    await adapter.listNotes({ limit: 36, offset: 0 });
    await adapter.readNote({ id: UUID, path: 'notes/Folder/A.md' });
    await adapter.openRoute(UUID);
    await adapter.createNote({ title: 'A', category: 'Work', tags: ['x'], content: 'Body' });
    await adapter.createNoteAt({ portablePath: 'Folder/Copy.md', content: 'x' });
    await adapter.updateNote({ id: UUID, path: 'notes/Folder/A.md' }, { content: 'x', baseVersion: 'v1' });
    assert.ok(calls.length >= 6);
    assert.ok(calls.every((call) => call.url.startsWith('/api/cloud')), 'no Local endpoint is ever called');
  } finally {
    restore();
  }
});

test('offline createNote, openIfExists, in-place draft edit, read overlay, updateNote (keepalive + lie-fi), and listNotes fallback', async () => {
  const { clearCloudOfflineCache, getPendingOfflineWrite } = await import('../cloud/offline.js');
  await clearCloudOfflineCache();
  const originalFetch = globalThis.fetch;
  let online = true;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!online) throw new TypeError('NetworkError: offline');
    if (u === `/api/cloud/notes/${UUID}` && (!init.method || init.method === 'GET')) {
      return jsonResponse(200, { note: DETAIL });
    }
    if (u.startsWith('/api/cloud/notes?') && (!init.method || init.method === 'GET')) {
      return jsonResponse(200, { notes: [SUMMARY], total: 1, limit: 36, offset: 0, hasMore: false });
    }
    throw new Error(`unexpected ${init.method || 'GET'} ${u}`);
  };

  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES, userId: 'u-offline' });
    // Warm cache online.
    await adapter.listNotes({ limit: 36, offset: 0 });
    await adapter.readNote({ id: UUID, path: 'notes/Folder/A.md' });

    // Simulate lie-fi (status 0 while navigator.onLine may still be true).
    online = false;
    const saved = await adapter.updateNote(
      { id: UUID, path: 'notes/Folder/A.md', portablePath: 'Folder/A.md', version: 'v1' },
      { content: '---\ntitle: "A"\n---\n\nEdited on lie-fi', baseVersion: 'v1', keepalive: true },
    );
    assert.equal(saved.offlineQueued, true);
    const queued = await getPendingOfflineWrite('u-offline', UUID);
    assert.equal(queued.op, 'update');
    assert.equal(queued.baseVersion, 'v1');

    // Reading cached note overlays pending edit.
    const overlaid = await adapter.readNote({ id: UUID, path: 'notes/Folder/A.md' });
    assert.match(overlaid.content, /Edited on lie-fi/);

    // Offline createNoteAt + createNote(openIfExists: true).
    const draft = await adapter.createNoteAt({ portablePath: 'Work/NewOffline.md', content: '---\ntitle: "NewOffline"\n---\n\nFirst' });
    assert.equal(draft.offlineDraft, true);
    assert.equal(draft.offlineQueued, true);

    const daily = await adapter.createNote({ title: '2026-12-20', category: 'Daily', content: 'Today', openIfExists: true });
    assert.equal(daily.offlineDraft, true);
    assert.equal(daily.offlineQueued, true);

    // Updating a pending offline create updates it in place (no baseVersion error, no PUT).
    const updatedDraft = await adapter.updateNote(draft, { content: '---\ntitle: "NewOffline"\n---\n\nSecond', baseVersion: '' });
    assert.equal(updatedDraft.ref.offlineDraft, true);
    assert.equal(updatedDraft.offlineQueued, true);
    const draftQueued = await getPendingOfflineWrite('u-offline', draft.id);
    assert.equal(draftQueued.op, 'create');
    assert.match(draftQueued.content, /Second/);

    // Offline listNotes falls back to cached notes + drafts.
    const list = await adapter.listNotes({ limit: 36, offset: 0 });
    assert.equal(list.offline, true);
    assert.ok(list.notes.some((n) => n.id === UUID));
    assert.ok(list.notes.some((n) => n.id === draft.id));
    assert.ok(list.notes.some((n) => n.id === daily.id));
  } finally {
    globalThis.fetch = originalFetch;
    await clearCloudOfflineCache();
  }
});

test('offline deleteNote, renameNote, moveNote, uploadNoteAttachment, and zero-knowledge E2EE create/update/read', async () => {
  const {
    clearCloudOfflineCache,
    getPendingOfflineWrite,
    listPendingOfflineDeletes,
  } = await import('../cloud/offline.js');
  const { unlockE2eeSession, lockE2eeSession, setE2eeAutoEncrypt, isClientE2eeNote } = await import('../cloud/e2ee.js');
  await clearCloudOfflineCache();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('NetworkError: offline'); };

  try {
    const adapter = createCloudAdapter({
      capabilities: [...ALL_CLOUD_CAPABILITIES, 'notes.delete', 'notes.rename', 'notes.move', 'attachments'],
      userId: 'u-ops',
    });
    adapter.registerNoteRef({ id: UUID, path: 'notes/Work/A.md' });

    const renamed = await adapter.renameNote({ id: UUID, path: 'notes/Work/A.md' }, 'Renamed.md');
    assert.equal(renamed.offlineQueued, true);
    assert.equal(renamed.newPath, 'notes/Work/Renamed.md');

    const moved = await adapter.moveNote({ id: UUID, path: 'notes/Work/Renamed.md' }, 'Archive');
    assert.equal(moved.offlineQueued, true);
    assert.equal(moved.newPath, 'notes/Archive/Renamed.md');

    const file = new File(['hello-img'], 'photo.png', { type: 'image/png' });
    const att = await adapter.uploadNoteAttachment({ id: UUID, path: 'notes/Archive/Renamed.md' }, file, 'photo.png');
    assert.equal(att.offlineQueued, true);
    assert.match(att.relativePath, /^_attachments\/photo-[0-9a-f]{8}\.png$/);

    const deleted = await adapter.deleteNote({ id: UUID, path: 'notes/Archive/Renamed.md' });
    assert.equal(deleted.offlineQueued, true);
    assert.equal((await listPendingOfflineDeletes('u-ops')).has(UUID), true);

    // Offline E2EE create + edit + read: queue stores ONLY ciphertext, kv stores NOTHING in plaintext.
    await unlockE2eeSession('super-secret-pass', { autoEncrypt: true });
    setE2eeAutoEncrypt(true);
    const e2eeDraft = await adapter.createNoteAt({
      portablePath: 'Secret/Vault.md',
      content: '---\ntitle: "Vault"\n---\n\nTOP_SECRET_PLAINTEXT',
    });
    assert.equal(e2eeDraft.offlineDraft, true);
    assert.equal(e2eeDraft.e2ee, true);

    const queuedCreate = await getPendingOfflineWrite('u-ops', e2eeDraft.id);
    assert.equal(queuedCreate.e2ee, true);
    assert.equal(isClientE2eeNote(queuedCreate.content), true);
    assert.equal(queuedCreate.content.includes('TOP_SECRET_PLAINTEXT'), false, 'zero plaintext in offline queue');

    await adapter.updateNote(e2eeDraft, {
      content: '---\ntitle: "Vault"\n---\n\nUPDATED_SECRET_PLAINTEXT',
      baseVersion: '',
    });
    const queuedUpdated = await getPendingOfflineWrite('u-ops', e2eeDraft.id);
    assert.equal(isClientE2eeNote(queuedUpdated.content), true);
    assert.equal(queuedUpdated.content.includes('UPDATED_SECRET_PLAINTEXT'), false);

    // Unlocked session decrypts in volatile memory; locked session returns empty body.
    const unlockedRead = await adapter.readNote(e2eeDraft);
    assert.match(unlockedRead.content, /UPDATED_SECRET_PLAINTEXT/);
    lockE2eeSession();
    const lockedRead = await adapter.readNote(e2eeDraft);
    assert.equal(lockedRead.content, '');
    assert.equal(lockedRead.info.locked, true);
  } finally {
    lockE2eeSession();
    globalThis.fetch = originalFetch;
    await clearCloudOfflineCache();
  }
});

test('online deleteNote, renameNote, moveNote, uploadNoteAttachment, and listNotes pending-delete filter', async () => {
  const { clearCloudOfflineCache, enqueueOfflineDelete } = await import('../cloud/offline.js');
  await clearCloudOfflineCache();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET' });
    if (u.endsWith('/rename')) return jsonResponse(200, { note: { ...DETAIL, path: 'Work/New.md' }, updatedLinks: 2 });
    if (u.endsWith('/move')) return jsonResponse(200, { note: { ...DETAIL, path: 'Moved/New.md' }, updatedLinks: 1 });
    if (u.startsWith('/api/cloud/attachments?')) {
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: 'att1', path: 'notes/Moved/_attachments/a.txt', relativePath: '_attachments/a.txt' }),
      };
    }
    if (u.startsWith('/api/cloud/notes?') && (!init.method || init.method === 'GET')) {
      return jsonResponse(200, {
        notes: [SUMMARY, { ...SUMMARY, id: '223e4567-e89b-42d3-a456-426614174099', path: 'Keep.md' }],
        total: 2,
        hasMore: false,
      });
    }
    if (init.method === 'DELETE') return jsonResponse(200, { ok: true });
    return jsonResponse(200, { note: DETAIL });
  };

  try {
    const adapter = createCloudAdapter({
      capabilities: [...ALL_CLOUD_CAPABILITIES, 'notes.delete', 'notes.rename', 'notes.move', 'attachments'],
      userId: 'u-online-ops',
    });
    const ref = { id: UUID, path: 'notes/Work/A.md' };
    const r = await adapter.renameNote(ref, 'New.md');
    assert.equal(r.newPath, 'notes/Work/New.md');
    assert.equal(r.updated_links, 2);

    const m = await adapter.moveNote({ id: UUID, path: 'notes/Work/New.md' }, 'Moved');
    assert.equal(m.newPath, 'notes/Moved/New.md');
    assert.equal(m.updated_links, 1);

    const up = await adapter.uploadNoteAttachment({ id: UUID, path: 'notes/Moved/New.md' }, new File(['x'], 'a.txt', { type: 'text/plain' }));
    assert.equal(up.id, 'att1');

    await enqueueOfflineDelete('u-online-ops', { noteId: UUID });
    const filtered = await adapter.listNotes({ limit: 36, offset: 0 });
    assert.equal(filtered.notes.length, 1);
    assert.equal(filtered.notes[0].id, '223e4567-e89b-42d3-a456-426614174099');

    await adapter.deleteNote(UUID, { permanent: true, allowOfflineQueue: false });
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('?permanent=1')));
  } finally {
    globalThis.fetch = originalFetch;
    await clearCloudOfflineCache();
  }
});

test('cloudGet metadata caching/fallback, offline draft rename/move/delete, E2EE openIfExists, and error propagation', async () => {
  const { clearCloudOfflineCache, getPendingOfflineWrite } = await import('../cloud/offline.js');
  const { unlockE2eeSession, lockE2eeSession, setE2eeAutoEncrypt } = await import('../cloud/e2ee.js');
  await clearCloudOfflineCache();
  const originalFetch = globalThis.fetch;
  let mode = 'online';
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (mode === 'offline') throw new TypeError('offline');
    if (mode === '503') return jsonResponse(503, { detail: 'down' });
    if (mode === '500') return jsonResponse(500, { detail: 'boom' });
    if (u.startsWith('/api/cloud/tree')) return jsonResponse(200, { items: [] });
    if (u === '/api/cloud/tags/stats') return jsonResponse(200, [{ name: 't', count: 1 }]);
    if (u === '/api/cloud/categories') return jsonResponse(200, ['Work']);
    if (u === '/api/cloud/directories') return jsonResponse(200, ['notes/Work']);
    if (u === '/api/cloud/notes' && init.method === 'POST') {
      if (mode === 'conflict') return jsonResponse(409, { code: 'note_exists' });
      return jsonResponse(201, { note: { ...DETAIL, id: UUID, path: 'Daily/2026-12-20.md' } });
    }
    if (u.startsWith('/api/cloud/notes/resolve-link')) return jsonResponse(200, { found: true, id: UUID, path: 'Daily/2026-12-20.md' });
    if (u.startsWith('/api/cloud/attachments?')) {
      return { ok: false, status: 400, json: async () => ({ detail: 'bad file' }) };
    }
    return jsonResponse(200, { note: DETAIL });
  };

  try {
    const adapter = createCloudAdapter({
      capabilities: [...ALL_CLOUD_CAPABILITIES, 'notes.delete', 'notes.rename', 'notes.move', 'attachments'],
      userId: 'u-meta',
    });
    assert.deepEqual(await adapter.cloudGet('/api/cloud/tree'), { items: [] });
    assert.deepEqual(await adapter.cloudGet('/api/cloud/tags/stats'), [{ name: 't', count: 1 }]);
    assert.deepEqual(await adapter.cloudGet('/api/cloud/categories'), ['Work']);
    assert.deepEqual(await adapter.cloudGet('/api/cloud/directories'), ['notes/Work']);

    mode = 'offline';
    assert.deepEqual(await adapter.cloudGet('/api/cloud/tree'), { items: [] });
    assert.deepEqual(await adapter.cloudGet('/api/cloud/tags/stats'), [{ name: 't', count: 1 }]);
    assert.deepEqual(await adapter.cloudGet('/api/cloud/categories'), ['Work']);
    assert.deepEqual(await adapter.cloudGet('/api/cloud/directories'), ['notes/Work']);

    // Offline draft rename + move + delete coalesce in-place and cancel cleanly.
    const draft = await adapter.createNoteAt({ portablePath: 'Inbox/Tmp.md', content: 'tmp' });
    const dr = await adapter.renameNote(draft, 'Tmp2.md');
    assert.equal(dr.offlineQueued, true);
    const dm = await adapter.moveNote({ id: draft.id, path: dr.newPath }, 'Work');
    assert.equal(dm.offlineQueued, true);
    const dd = await adapter.deleteNote({ id: draft.id, path: dm.newPath });
    assert.equal(dd.offlineQueued, true);
    assert.equal(await getPendingOfflineWrite('u-meta', draft.id), null);

    // 500 errors propagate instead of queueing offline.
    adapter.registerNoteRef({ id: UUID, path: 'notes/Work/A.md' });
    mode = '500';
    await assert.rejects(adapter.renameNote(UUID, 'Fail.md'), (e) => e.status === 500);
    await assert.rejects(adapter.moveNote(UUID, 'Fail'), (e) => e.status === 500);
    await assert.rejects(adapter.deleteNote(UUID), (e) => e.status === 500);

    // 503 queues attachment upload; 400 throws.
    mode = '503';
    const att503 = await adapter.uploadNoteAttachment(UUID, new File(['a'], 'a.bin', { type: 'application/octet-stream' }));
    assert.equal(att503.offlineQueued, true);
    mode = 'online';
    await assert.rejects(adapter.uploadNoteAttachment(UUID, new File(['a'], 'a.bin')), /bad file/);

    // E2EE openIfExists: 409 resolves existing; offline queues ciphertext only; missing key throws 423.
    await unlockE2eeSession('pass-123', { autoEncrypt: true });
    setE2eeAutoEncrypt(true);
    mode = 'conflict';
    const resolved = await adapter.createNote({ title: '2026-12-20', category: 'Daily', openIfExists: true });
    assert.equal(resolved.id, UUID);
    mode = 'offline';
    const offE2ee = await adapter.createNote({ title: '2026-12-21', category: 'Daily', content: 'sec', openIfExists: true });
    assert.equal(offE2ee.e2ee, true);
    lockE2eeSession();
    await assert.rejects(adapter.updateNote(offE2ee, { content: 'plain', baseVersion: '' }), (e) => e.status === 423);
    adapter.untrackE2eeNote(offE2ee.id);
    adapter.evictNoteRef('notes/Work/A.md');
    adapter.evictNoteRef(UUID);
  } finally {
    lockE2eeSession();
    globalThis.fetch = originalFetch;
    await clearCloudOfflineCache();
  }
});

test('cloudPatch, online E2EE decrypt/wrong-passphrase, offline 503 rename/move/delete, and upload network fallback', async () => {
  const { clearCloudOfflineCache } = await import('../cloud/offline.js');
  const { encryptE2eeNote, unlockE2eeSession, lockE2eeSession } = await import('../cloud/e2ee.js');
  await clearCloudOfflineCache();
  const sealed = await encryptE2eeNote('---\ntitle: "Sec"\n---\n\nSECRET_BODY', 'good-pass');
  const originalFetch = globalThis.fetch;
  let mode = 'online';
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (mode === 'neterr') throw new TypeError('offline');
    if (mode === '503') return jsonResponse(503, { detail: 'unavailable' });
    if (init.method === 'PATCH') return jsonResponse(200, { patched: true });
    if (u === `/api/cloud/notes/${UUID}` && (!init.method || init.method === 'GET')) {
      return jsonResponse(200, { note: { ...DETAIL, e2ee: true, locked: true, ciphertext: sealed, content: '' } });
    }
    if (u === `/api/cloud/notes/${UUID}` && init.method === 'PUT') {
      return jsonResponse(200, { note: { ...DETAIL, e2ee: true, locked: true, version: 'v2' } });
    }
    return jsonResponse(200, { note: DETAIL });
  };

  try {
    const adapter = createCloudAdapter({
      capabilities: [...ALL_CLOUD_CAPABILITIES, 'notes.delete', 'notes.rename', 'notes.move', 'attachments'],
      userId: 'u-more',
    });
    assert.deepEqual(await adapter.cloudPatch('/api/cloud/x', { a: 1 }), { patched: true });

    await unlockE2eeSession('good-pass');
    const dec = await adapter.readNote({ id: UUID, path: 'notes/Sec.md' });
    assert.match(dec.content, /SECRET_BODY/);
    await adapter.updateNote({ id: UUID, path: 'notes/Sec.md' }, { content: 'SECRET_BODY_2', baseVersion: 'v1' });

    await unlockE2eeSession('wrong-pass');
    const locked = await adapter.readNote({ id: UUID, path: 'notes/Sec.md' });
    assert.equal(locked.info.locked, true);

    mode = '503';
    assert.equal((await adapter.renameNote({ id: UUID, path: 'notes/Sec.md' }, 'Sec2.md')).offlineQueued, true);
    assert.equal((await adapter.moveNote({ id: UUID, path: 'notes/Sec2.md' }, 'Vault')).offlineQueued, true);
    assert.equal((await adapter.deleteNote({ id: UUID, path: 'notes/Vault/Sec2.md' })).offlineQueued, true);

    mode = 'neterr';
    assert.equal((await adapter.uploadNoteAttachment({ id: UUID, path: 'notes/Vault/Sec2.md' }, new File(['b'], 'b.txt'))).offlineQueued, true);
  } finally {
    lockE2eeSession();
    globalThis.fetch = originalFetch;
    await clearCloudOfflineCache();
  }
});

test('a save with a connection withdraws the edit this tab queued, and a server-locked note never goes to the queue', async () => {
  const { clearCloudOfflineCache, getPendingOfflineWrite } = await import('../cloud/offline.js');
  await clearCloudOfflineCache();
  const originalFetch = globalThis.fetch;
  let offline = false;
  let note = DETAIL;
  globalThis.fetch = async () => {
    if (offline) throw new TypeError('offline');
    return jsonResponse(200, { note });
  };
  try {
    const adapter = createCloudAdapter({ capabilities: ALL_CLOUD_CAPABILITIES, userId: 'u-q' });
    const { ref } = await adapter.readNote({ id: UUID });
    offline = true;
    await adapter.updateNote(ref, { content: 'one', baseVersion: 'v1' });
    assert.equal((await getPendingOfflineWrite('u-q', UUID)).content, 'one');
    offline = false;
    await adapter.updateNote(ref, { content: 'one two', baseVersion: 'v1' });
    assert.equal(await getPendingOfflineWrite('u-q', UUID), null);

    note = { ...DETAIL, locked: true, unlocked: true, content: 'secret' };
    await adapter.readNote({ id: UUID });
    offline = true;
    await assert.rejects(adapter.updateNote(ref, { content: 'secret 2', baseVersion: 'v1' }), (e) => e.body.code === 'locked_offline');
    assert.equal(await getPendingOfflineWrite('u-q', UUID), null);
  } finally {
    globalThis.fetch = originalFetch;
    await clearCloudOfflineCache();
  }
});
