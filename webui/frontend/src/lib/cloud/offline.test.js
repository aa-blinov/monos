import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheApiJson,
  cacheBootstrap,
  cacheNote,
  cacheNoteList,
  cacheTree,
  clearCloudCachedDataOnly,
  clearCloudOfflineCache,
  clearCloudSessionCache,
  deriveRefFromSnapshot,
  enqueueOfflineAttachment,
  enqueueOfflineCreate,
  enqueueOfflineDelete,
  enqueueOfflineMove,
  enqueueOfflineRename,
  enqueueOfflineWrite,
  flushOfflineWrites,
  getCachedApiJson,
  getCachedBootstrap,
  getCachedNote,
  getCachedNoteList,
  getCachedTree,
  getOfflineConflict,
  getOfflineStats,
  getPendingOfflineWrite,
  hasPendingOfflineCreate,
  listCachedNotesFallback,
  listOfflineConflicts,
  listPendingOfflineCreates,
  listPendingOfflineDeletes,
  loadOfflineSession,
  refreshConflictCount,
  requestBackgroundSync,
  requestPersistentStorage,
  resolveOfflineConflict,
  runAutoOfflineMirror,
  saveOfflineSession,
  scheduleAutoOfflineMirror,
  searchCachedNotes,
  setCloudOffline,
  shouldRegisterCloudServiceWorker,
  syncVaultForOffline,
  withdrawOfflineWrite,
} from './offline.js';

test('offline cache refuses Cloud info.locked / e2ee snapshots and clearCloudCachedDataOnly preserves queue', async () => {
  await clearCloudOfflineCache();
  await cacheNote('u1', 'locked1', { content: 'secret', info: { locked: true, unlocked: false } });
  await cacheNote('u1', 'e2ee1', { content: 'secret', info: { e2ee: true } });
  assert.equal(await getCachedNote('u1', 'locked1'), null);
  assert.equal(await getCachedNote('u1', 'e2ee1'), null);

  await cacheNote('u1', 'plain1', { content: 'hello', info: { locked: false } });
  await enqueueOfflineWrite('u1', { noteId: 'plain1', content: 'unsynced', baseVersion: 'v1' });
  await saveOfflineSession({ user: { id: 'u1', email: 'a@b.c', role: 'owner', verifiedAt: 100 }, vaultId: 'v1', capabilities: ['notes.read'] });

  const { pendingPreserved } = await clearCloudCachedDataOnly();
  assert.equal(pendingPreserved, 1);
  assert.equal(await getCachedNote('u1', 'plain1'), null);
  assert.equal((await loadOfflineSession())?.user?.id, 'u1');

  const sent = [];
  const res = await flushOfflineWrites('u1', async (item) => {
    sent.push(item);
    return { offlineQueued: true };
  });
  assert.equal(res.synced, 0);
  assert.equal(res.failed, 1);

  const conflictRes = await flushOfflineWrites('u1', async () => {
    throw Object.assign(new Error('conflict'), { status: 409, body: { code: 'note_changed' } });
  });
  assert.equal(conflictRes.conflicts, 1);
  assert.equal((await listOfflineConflicts('u1')).length, 1);
  await clearCloudOfflineCache();
});

test('offline cache stores unlocked notes, refuses locked notes, and clears on logout', async () => {
  await clearCloudOfflineCache();
  await saveOfflineSession({ user: { id: 'u1', email: 'a@b.c', role: 'owner', verifiedAt: 100 }, vaultId: 'v1', capabilities: ['notes.read'] });
  const sess = await loadOfflineSession();
  assert.equal(sess.user.id, 'u1');

  await cacheNote('u1', 'n1', { content: 'hello', version: 'v1', locked: false });
  assert.equal((await getCachedNote('u1', 'n1')).content, 'hello');

  // Security invariant: locked notes are never persisted in offline cache.
  await cacheNote('u1', 'n2', { content: 'secret', version: 'v1', locked: true });
  assert.equal(await getCachedNote('u1', 'n2'), null);

  await clearCloudOfflineCache();
  assert.equal(await loadOfflineSession(), null);
  assert.equal(await getCachedNote('u1', 'n1'), null);
});

test('offline write queue preserves first baseVersion and flushes cleanly', async () => {
  await clearCloudOfflineCache();
  await enqueueOfflineWrite('u1', { noteId: 'n1', content: 'draft 1', baseVersion: 'v1' });
  await enqueueOfflineWrite('u1', { noteId: 'n1', content: 'draft 2', baseVersion: 'v2' });
  await enqueueOfflineWrite('u1', { noteId: 'n2', content: 'conflict edit', baseVersion: 'v1' });

  const sent = [];
  const res = await flushOfflineWrites('u1', async (item) => {
    sent.push(item);
    if (item.noteId === 'n2') {
      throw Object.assign(new Error('conflict'), { status: 409, body: { code: 'note_changed' } });
    }
  });
  assert.equal(res.synced, 1);
  assert.equal(res.conflicts, 1);
  assert.equal(res.failed, 0);
  const n1 = sent.find((i) => i.noteId === 'n1');
  assert.equal(n1.baseVersion, 'v1');
  assert.equal(n1.content, 'draft 2');
  await clearCloudOfflineCache();
});

test('shouldRegisterCloudServiceWorker permits HTTPS and localhost only', () => {
  assert.equal(shouldRegisterCloudServiceWorker({ protocol: 'https:', hostname: 'monos.blinov.monster' }), true);
  assert.equal(shouldRegisterCloudServiceWorker({ protocol: 'http:', hostname: '127.0.0.1' }), true);
  assert.equal(shouldRegisterCloudServiceWorker({ protocol: 'http:', hostname: '192.168.1.5' }), false);
});

test('offline create queue updates in place, migrates to server UUID, and preserves mid-POST edits', async () => {
  await clearCloudOfflineCache();
  const localId = '11111111-1111-4111-8111-111111111111';
  const serverId = '22222222-2222-4222-8222-222222222222';
  await enqueueOfflineCreate('u1', {
    localId,
    portablePath: 'Work/Draft.md',
    content: '---\ntitle: "Draft"\n---\n\nv1',
    updatedAt: 100,
  });
  assert.equal(await hasPendingOfflineCreate('u1', localId), true);
  assert.equal((await listPendingOfflineCreates('u1')).length, 1);

  // Editing an unsynced create updates the create entry in place (never becomes a PUT).
  await enqueueOfflineWrite('u1', {
    noteId: localId,
    content: '---\ntitle: "Draft"\n---\n\nv2',
    baseVersion: '',
    updatedAt: 200,
  });
  const pending = await getPendingOfflineWrite('u1', localId);
  assert.equal(pending.op, 'create');
  assert.match(pending.content, /v2/);

  // Simulate user editing while POST is in flight; flush must migrate & re-queue update.
  const createdEvents = [];
  const res = await flushOfflineWrites(
    'u1',
    async () => { throw new Error('should not call writeFn for create'); },
    {
      createFn: async (item) => {
        await enqueueOfflineWrite('u1', {
          noteId: localId,
          content: '---\ntitle: "Draft"\n---\n\nv3 mid-post',
          baseVersion: '',
          updatedAt: 300,
        });
        assert.match(item.content, /v2/);
        return { ref: { id: serverId, path: 'notes/Work/Draft.md', portablePath: 'Work/Draft.md', name: 'Draft', version: 'sv1', modified: '2026-12-20T00:00:00.000Z' } };
      },
      onCreated: (evt) => createdEvents.push(evt),
    },
  );
  assert.equal(res.created, 1);
  assert.equal(res.synced, 1);
  assert.equal(res.remaining, 1);
  assert.equal(createdEvents.length, 1);
  assert.equal(createdEvents[0].localId, localId);
  assert.equal(createdEvents[0].ref.id, serverId);

  assert.equal(await hasPendingOfflineCreate('u1', localId), false);
  const migrated = await getPendingOfflineWrite('u1', serverId);
  assert.equal(migrated.op, 'update');
  assert.equal(migrated.baseVersion, 'sv1');
  assert.match(migrated.content, /v3 mid-post/);

  // Second flush pushes the mid-POST edit against serverId + sv1.
  const updates = [];
  const res2 = await flushOfflineWrites('u1', async (item) => { updates.push(item); });
  assert.equal(res2.synced, 1);
  assert.equal(res2.remaining, 0);
  assert.equal(updates[0].noteId, serverId);
  assert.equal(updates[0].baseVersion, 'sv1');
  await clearCloudOfflineCache();
});

test('conflict metadata is persisted and cleared via resolveOfflineConflict', async () => {
  await clearCloudOfflineCache();
  await cacheNote('u1', 'n-conflict', {
    ref: { id: 'n-conflict', path: 'notes/Inbox/Plan.md', portablePath: 'Inbox/Plan.md', name: 'Plan', version: 'v1' },
    content: '---\ntitle: "Plan"\n---\n\nold text',
    info: { locked: false },
  });
  await enqueueOfflineWrite('u1', {
    noteId: 'n-conflict',
    content: '---\ntitle: "Plan"\n---\n\nlocal edits to preserve',
    baseVersion: 'v1',
  });
  await flushOfflineWrites('u1', async () => {
    throw Object.assign(new Error('changed'), { status: 409, body: { code: 'note_changed' } });
  });
  const conflict = await getOfflineConflict('u1', 'n-conflict');
  assert.ok(conflict);
  assert.equal(conflict.title, 'Plan');
  assert.equal(conflict.path, 'Inbox/Plan.md');
  assert.match(conflict.excerpt, /local edits to preserve/);
  const remaining = await resolveOfflineConflict('u1', 'n-conflict');
  assert.equal(remaining, 0);
  assert.equal(await getOfflineConflict('u1', 'n-conflict'), null);
  await clearCloudOfflineCache();
});

test('listCachedNotesFallback and searchCachedNotes support folders, tags, drafts, and skip locked notes', async () => {
  await clearCloudOfflineCache();
  await cacheNote('u1', 'a1', {
    ref: { id: 'a1', path: 'notes/Work/Alpha.md', portablePath: 'Work/Alpha.md', name: 'Alpha', tags: ['proj'], pinned: false, modified: '2026-12-10T00:00:00.000Z' },
    content: '---\ntitle: "Alpha"\ntags: ["proj"]\n---\n\nQuarterly roadmap details',
    info: { locked: false, modified: '2026-12-10T00:00:00.000Z' },
  });
  await cacheNote('u1', 'b1', {
    ref: { id: 'b1', path: 'notes/Personal/Beta.md', portablePath: 'Personal/Beta.md', name: 'Beta', tags: ['life'], pinned: true, modified: '2026-12-09T00:00:00.000Z' },
    content: '---\ntitle: "Beta"\ntags: ["life"]\npinned: true\n---\n\nWeekend trip roadmap',
    info: { locked: false, modified: '2026-12-09T00:00:00.000Z', metadata: { pinned: true, favorite: true } },
  });
  await cacheNote('u1', 'secret1', {
    ref: { id: 'secret1', path: 'notes/Secret.md', name: 'Secret', locked: true },
    content: 'topsecret roadmap',
    info: { locked: true },
  });
  await enqueueOfflineCreate('u1', {
    localId: 'draft-1',
    portablePath: 'Work/Sub/Gamma.md',
    content: '---\ntitle: "Gamma"\ntags: ["proj"]\n---\n\nOffline draft roadmap',
    updatedAt: Date.now(),
  });

  const all = await listCachedNotesFallback('u1', { limit: 10, offset: 0 });
  assert.equal(all.offline, true);
  assert.equal(all.total, 3);
  assert.equal(all.notes[0].id, 'b1', 'pinned note comes first');

  const workTree = await listCachedNotesFallback('u1', { folder: 'Work', direct: false });
  assert.equal(workTree.total, 2);
  const workDirect = await listCachedNotesFallback('u1', { folder: 'Work', direct: true });
  assert.equal(workDirect.total, 1);
  assert.equal(workDirect.notes[0].id, 'a1');

  const tagged = await listCachedNotesFallback('u1', { tag: 'proj' });
  assert.equal(tagged.total, 2);

  const fav = await listCachedNotesFallback('u1', { favorite: true });
  assert.equal(fav.total, 1);
  assert.equal(fav.notes[0].id, 'b1');

  const search = await searchCachedNotes('u1', 'roadmap');
  assert.equal(search.offline, true);
  assert.equal(search.total, 3, 'locked note is never indexed or returned');
  assert.ok(search.results.some((r) => r.id === 'draft-1'));
  await clearCloudOfflineCache();
});

test('cacheBootstrap and runAutoOfflineMirror cache incrementally and skip locked notes', async () => {
  await clearCloudOfflineCache();
  await cacheBootstrap('u1', { user: { id: 'u1' }, tree: [] });
  assert.deepEqual(await getCachedBootstrap('u1'), { user: { id: 'u1' }, tree: [] });

  await cacheNote('u1', 'n-same', {
    ref: { id: 'n-same', version: 'v1', path: 'notes/Same.md', name: 'Same' },
    content: 'unchanged',
    info: { locked: false },
  });
  const reads = [];
  const fakeAdapter = {
    async listNotes() {
      return {
        notes: [
          { id: 'n-same', version: 'v1', path: 'notes/Same.md', locked: false },
          { id: 'n-new', version: 'v2', path: 'notes/New.md', locked: false },
          { id: 'n-lock', version: 'v1', path: 'notes/Lock.md', locked: true },
        ],
        total: 3,
      };
    },
    async readNote(ref) {
      reads.push(ref.id);
      return { ref, content: `body ${ref.id}`, info: { locked: false } };
    },
  };
  const mirrorRes = await runAutoOfflineMirror('u1', fakeAdapter, { force: true });
  assert.equal(mirrorRes.skipped, false);
  assert.equal(mirrorRes.updated, 1);
  assert.deepEqual(reads, ['n-new'], 'unchanged version and locked note are skipped');
  assert.equal((await getCachedNote('u1', 'n-new')).content, 'body n-new');
  assert.equal(await getCachedNote('u1', 'n-lock'), null);

  await clearCloudCachedDataOnly();
  assert.equal(await getCachedBootstrap('u1'), null);
  await clearCloudOfflineCache();
});

test('offline rename, move, delete, attachment coalescing, and hiding deleted notes', async () => {
  await clearCloudOfflineCache();
  // Coalescing on unsynced draft: rename + move stay in-place; delete cancels draft completely.
  const localDraft = 'aaaa1111-1111-4111-8111-111111111111';
  await enqueueOfflineCreate('u1', { localId: localDraft, portablePath: 'Inbox/Orig.md', content: 'draft body', updatedAt: 10 });
  await cacheNote('u1', localDraft, { ref: { id: localDraft, path: 'notes/Inbox/Orig.md', portablePath: 'Inbox/Orig.md', name: 'Orig' }, content: 'draft body', info: { locked: false } });
  const renDraft = await enqueueOfflineRename('u1', { noteId: localDraft, newName: 'Renamed.md', oldPath: 'notes/Inbox/Orig.md', updatedAt: 20 });
  assert.equal(renDraft.coalesced, true);
  assert.equal((await getPendingOfflineWrite('u1', localDraft)).portablePath, 'Inbox/Renamed.md');
  const mvDraft = await enqueueOfflineMove('u1', { noteId: localDraft, target: 'Work', oldPath: 'notes/Inbox/Renamed.md', updatedAt: 30 });
  assert.equal(mvDraft.coalesced, true);
  assert.equal((await getPendingOfflineWrite('u1', localDraft)).portablePath, 'Work/Renamed.md');
  await enqueueOfflineAttachment('u1', {
    attLocalId: 'att-draft-1',
    noteId: localDraft,
    name: 'pic.png',
    mime: 'image/png',
    blob: new Blob(['png'], { type: 'image/png' }),
    displayPath: 'notes/Work/_attachments/pic.png',
    relativePath: '_attachments/pic.png',
  });
  const delDraft = await enqueueOfflineDelete('u1', { noteId: localDraft });
  assert.equal(delDraft.cancelledLocalDraft, true);
  assert.equal(await getPendingOfflineWrite('u1', localDraft), null);
  assert.equal(await getCachedNote('u1', localDraft), null);

  // Deleting an existing cached note hides it from fallback list and search immediately.
  await cacheNote('u1', 'keep-1', { ref: { id: 'keep-1', path: 'notes/Keep.md', portablePath: 'Keep.md', name: 'Keep' }, content: 'needle word', info: { locked: false } });
  await cacheNote('u1', 'del-1', { ref: { id: 'del-1', path: 'notes/Del.md', portablePath: 'Del.md', name: 'Del' }, content: 'needle word', info: { locked: false } });
  await enqueueOfflineDelete('u1', { noteId: 'del-1', permanent: true });
  assert.equal((await listPendingOfflineDeletes('u1')).has('del-1'), true);
  const listed = await listCachedNotesFallback('u1');
  assert.deepEqual(listed.notes.map((n) => n.id), ['keep-1']);
  const searched = await searchCachedNotes('u1', 'needle');
  assert.deepEqual(searched.results.map((n) => n.id), ['keep-1']);

  await assert.rejects(
    enqueueOfflineAttachment('u1', {
      attLocalId: 'too-big',
      noteId: 'keep-1',
      name: 'huge.bin',
      blob: { size: 16 * 1024 * 1024, type: 'application/octet-stream' },
      displayPath: 'notes/_attachments/huge.bin',
      relativePath: '_attachments/huge.bin',
    }),
    (err) => err.code === 'offline_attachment_too_large',
  );
  await clearCloudOfflineCache();
});

test('flushOfflineWrites runs in strict priority order, migrates attachments, advances baseVersion mid-PUT, and retries idempotency_in_progress', async () => {
  await clearCloudOfflineCache();
  const order = [];
  const localId = 'bbbb2222-2222-4222-8222-222222222222';
  const serverId = 'cccc3333-3333-4333-8333-333333333333';
  const existingId = 'dddd4444-4444-4444-8444-444444444444';
  const idemId = 'eeee5555-5555-4555-8555-555555555555';

  await enqueueOfflineCreate('u1', { localId, portablePath: 'Draft.md', content: 'see _attachments/a.png', updatedAt: 1 });
  await enqueueOfflineAttachment('u1', {
    attLocalId: 'att-1',
    noteId: localId,
    name: 'a.png',
    mime: 'image/png',
    blob: new Blob(['img'], { type: 'image/png' }),
    displayPath: 'notes/_attachments/a.png',
    relativePath: '_attachments/a.png',
    updatedAt: 2,
  });
  await cacheNote('u1', existingId, {
    ref: { id: existingId, path: 'notes/Ex.md', portablePath: 'Ex.md', name: 'Ex', version: 'v1' },
    content: 'v1',
    info: { locked: false },
  });
  await enqueueOfflineWrite('u1', { noteId: existingId, content: 'v2 edit', baseVersion: 'v1', updatedAt: 3 });
  await enqueueOfflineRename('u1', { noteId: existingId, newName: 'Ex2.md', oldPath: 'notes/Ex.md', updatedAt: 4 });
  await enqueueOfflineMove('u1', { noteId: existingId, target: 'Archive', oldPath: 'notes/Ex2.md', updatedAt: 5 });
  await enqueueOfflineDelete('u1', { noteId: 'gone-1', permanent: false, updatedAt: 6 });
  await enqueueOfflineWrite('u1', { noteId: idemId, content: 'busy', baseVersion: 'v1', updatedAt: 7 });

  const updatedEvents = [];
  const res = await flushOfflineWrites(
    'u1',
    async (item) => {
      if (item.noteId === idemId) {
        order.push(`update-idem:${item.noteId}`);
        throw Object.assign(new Error('in progress'), { status: 409, body: { code: 'idempotency_in_progress' } });
      }
      order.push(`update:${item.noteId}`);
      await enqueueOfflineWrite('u1', { noteId: existingId, content: 'v3 mid-put', baseVersion: 'v1', updatedAt: 99 });
      return { ref: { id: existingId, version: 'v2', modified: '2026-12-20T01:00:00.000Z' }, version: 'v2', modified: '2026-12-20T01:00:00.000Z' };
    },
    {
      createFn: async () => {
        order.push('create');
        return { ref: { id: serverId, path: 'notes/Draft.md', name: 'Draft', version: 'sv1', modified: '2026-12-20T00:00:00.000Z' } };
      },
      uploadAttachmentFn: async (item) => {
        order.push(`att:${item.noteId}`);
        return { relativePath: '_attachments/a-2.png' };
      },
      renameFn: async () => { order.push('rename'); return { path: 'notes/Ex2.md' }; },
      moveFn: async () => { order.push('move'); return { path: 'notes/Archive/Ex2.md' }; },
      deleteFn: async () => { order.push('delete'); return { ok: true }; },
      onUpdated: (detail) => updatedEvents.push(detail),
    },
  );

  assert.deepEqual(order, [
    'create',
    `att:${serverId}`,
    `update:${existingId}`,
    `update-idem:${idemId}`,
    'rename',
    'move',
    'delete',
    `update:${serverId}`,
  ], 'the note sent with the old picture link is saved once more');
  assert.equal(res.conflicts, 0, 'idempotency_in_progress must NOT become a conflict');
  assert.equal(res.failed, 1);
  assert.equal((await listOfflineConflicts('u1')).length, 0);
  assert.equal((await getPendingOfflineWrite('u1', idemId))?.op, 'update');
  assert.equal((await getPendingOfflineWrite('u1', existingId))?.baseVersion, 'v2', 'mid-PUT edit advances baseVersion');
  assert.equal(updatedEvents.length, 2);
  assert.equal(updatedEvents[0].version, 'v2');
  assert.equal(updatedEvents[1].syncedContent, 'see _attachments/a-2.png');

  const syncedBg = [];
  const origWin = globalThis.window;
  globalThis.window = { MonosAndroid: { scheduleBackgroundSync: (n) => syncedBg.push(n) } };
  try {
    requestBackgroundSync(0);
    requestBackgroundSync(3);
  } finally {
    globalThis.window = origWin;
  }
  assert.deepEqual(syncedBg, [0, 3]);
  await clearCloudOfflineCache();
});

test('flushOfflineWrites handles offlineQueued, missing handlers, 401 abort, 404 delete, 500 retry, Web Locks, and Cache API attachments', async () => {
  await clearCloudOfflineCache();
  const origCaches = globalThis.caches;
  const origNav = globalThis.navigator;
  const putUrls = [];
  const fakeCache = {
    async put(url) { putUrls.push(String(url)); },
  };
  globalThis.caches = {
    async open() { return fakeCache; },
    async delete() { return true; },
  };
  let lockUsed = false;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      onLine: true,
      locks: {
        async request(name, fn) {
          if (name === 'monos-offline-flush') lockUsed = true;
          return fn();
        },
      },
      storage: {
        async persisted() { return false; },
        async persist() { return true; },
        async estimate() { return { usage: 2048, quota: 10240 }; },
      },
    },
  });

  try {
    await enqueueOfflineAttachment('u1', {
      attLocalId: 'att-cache-1',
      noteId: 'n1',
      name: 'photo.jpg',
      mime: 'image/jpeg',
      blob: new Blob(['jpg'], { type: 'image/jpeg' }),
      displayPath: 'notes/Work/_attachments/photo.jpg',
      relativePath: '_attachments/photo.jpg',
      updatedAt: 1,
    });
    assert.equal(putUrls.length, 2, 'image raw + thumb cached in Cache API');

    // Missing handlers retain items safely.
    const rMissing = await flushOfflineWrites('u1', async () => {});
    assert.equal(rMissing.failed, 1);

    // offlineQueued retains items across ops.
    await enqueueOfflineRename('u1', { noteId: 'r1', newName: 'New', oldPath: 'notes/Old.md', updatedAt: 2 });
    await enqueueOfflineMove('u1', { noteId: 'm1', target: 'Dest', oldPath: 'notes/Src.md', updatedAt: 3 });
    await enqueueOfflineDelete('u1', { noteId: 'd1', permanent: true, updatedAt: 4 });
    const rQueued = await flushOfflineWrites('u1', async () => ({ offlineQueued: true }), {
      uploadAttachmentFn: async () => ({ offlineQueued: true }),
      renameFn: async () => ({ offlineQueued: true }),
      moveFn: async () => ({ offlineQueued: true }),
      deleteFn: async () => ({ offlineQueued: true }),
    });
    assert.equal(rQueued.failed, 4);
    assert.equal(lockUsed, true);

    // 404 delete counts as synced; 401 breaks loop cleanly.
    const deletedEvents = [];
    const r404 = await flushOfflineWrites('u1', async () => {}, {
      uploadAttachmentFn: async () => { throw Object.assign(new Error('gone'), { status: 404 }); },
      renameFn: async () => { throw Object.assign(new Error('err'), { status: 500 }); },
      moveFn: async () => { throw Object.assign(new Error('unauth'), { status: 401 }); },
      deleteFn: async () => { throw Object.assign(new Error('gone'), { status: 404 }); },
      onDeleted: (evt) => deletedEvents.push(evt),
    });
    assert.equal(r404.failed, 2);

    // Flush remaining delete after 401 cleared? Re-queue a delete that returns 404.
    await clearCloudOfflineCache();
    await enqueueOfflineDelete('u1', { noteId: 'd-404', permanent: true });
    const rDel = await flushOfflineWrites('u1', null, {
      deleteFn: async () => { throw Object.assign(new Error('missing'), { status: 404 }); },
      onDeleted: (evt) => deletedEvents.push(evt),
    });
    assert.equal(rDel.synced, 1);
    assert.equal(deletedEvents.length, 1);

    // Empty queue calls requestBackgroundSync(0) cleanly.
    const rEmpty = await flushOfflineWrites('u1', async () => {});
    assert.equal(rEmpty.remaining, 0);
  } finally {
    globalThis.caches = origCaches;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    await clearCloudOfflineCache();
  }
});

test('listCachedNotesFallback handles sort modes and E2EE drafts, searchCachedNotes skips E2EE drafts, and mirror respects saveData', async () => {
  await clearCloudOfflineCache();
  await enqueueOfflineCreate('u1', {
    localId: 'e2ee-draft-1',
    portablePath: 'Secret/One.md',
    content: '---\nmonos-locked: true\nmonos-e2ee: v1\n---\n\n-----BEGIN MONOS E2EE NOTE-----\nabc\n-----END MONOS E2EE NOTE-----\n',
    e2ee: true,
    updatedAt: 10,
  });
  await cacheNote('u1', 's1', {
    ref: { id: 's1', path: 'notes/Zebra.md', portablePath: 'Zebra.md', name: 'Zebra', createdAt: '2026-01-02T00:00:00.000Z', lastOpened: '2026-02-01T00:00:00.000Z', modified: '2026-02-01T00:00:00.000Z' },
    content: 'alpha searchable',
    info: { locked: false },
  });
  await cacheNote('u1', 's2', {
    ref: { id: 's2', path: 'notes/Apple.md', portablePath: 'Apple.md', name: 'Apple', createdAt: '2026-01-05T00:00:00.000Z', lastOpened: '2026-01-10T00:00:00.000Z', modified: '2026-01-10T00:00:00.000Z' },
    content: 'beta searchable',
    info: { locked: false },
  });
  const byTitle = await listCachedNotesFallback('u1', { sort: 'title' });
  assert.equal(byTitle.notes.find((n) => n.id === 'e2ee-draft-1').locked, true);
  assert.equal(byTitle.notes.find((n) => n.id === 'e2ee-draft-1').excerpt, '');
  assert.equal((await listCachedNotesFallback('u1', { sort: 'created' })).notes.length, 3);
  assert.equal((await listCachedNotesFallback('u1', { sort: 'opened' })).notes.length, 3);

  const searchRes = await searchCachedNotes('u1', 'monos-e2ee');
  assert.equal(searchRes.total, 0, 'E2EE draft is never indexed');

  const origNav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true, connection: { saveData: true } },
  });
  try {
    assert.equal((await runAutoOfflineMirror('u1', { listNotes: async () => ({ notes: [] }) })).skipped, true);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
    assert.equal((await runAutoOfflineMirror('u1', { listNotes: async () => ({ notes: [] }) })).skipped, true);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
  }
  await clearCloudOfflineCache();
});

test('syncVaultForOffline, KV helpers, stats, guards, and empty-user paths', async () => {
  await clearCloudOfflineCache();
  assert.equal(await enqueueOfflineCreate('', {}), null);
  assert.equal(await enqueueOfflineWrite('', {}), null);
  assert.equal(await enqueueOfflineWrite('u1', { noteId: 'x' }), null);
  assert.equal(await enqueueOfflineRename('', {}), null);
  assert.equal(await enqueueOfflineMove('', {}), null);
  assert.equal(await enqueueOfflineDelete('', {}), null);
  assert.equal(await enqueueOfflineAttachment('', {}), null);
  assert.deepEqual(await listOfflineConflicts(''), []);
  assert.equal(await getOfflineConflict('', ''), null);
  assert.equal(await resolveOfflineConflict('', ''), 0);
  assert.equal(await getCachedNote('', ''), null);
  assert.equal(await getCachedBootstrap(''), null);
  assert.equal(await getCachedApiJson('', ''), null);
  assert.equal(await getCachedNoteList('', ''), null);
  assert.equal(await getCachedTree('', ''), null);
  assert.equal(await listCachedNotesFallback(''), null);
  assert.deepEqual(await listPendingOfflineCreates(''), []);
  assert.equal((await listPendingOfflineDeletes('')).size, 0);
  assert.equal((await searchCachedNotes('u1', '')).total, 0);
  assert.equal((await flushOfflineWrites('', null)).synced, 0);

  await cacheApiJson('u1', 'tags', [{ name: 'a' }]);
  assert.deepEqual(await getCachedApiJson('u1', 'tags'), [{ name: 'a' }]);
  await cacheTree('u1', 'root', { items: [] });
  assert.deepEqual(await getCachedTree('u1', 'root'), { items: [] });
  await cacheNoteList('u1', 'p0', { notes: [], total: 0 });
  assert.deepEqual(await getCachedNoteList('u1', 'p0'), { notes: [], total: 0 });
  setCloudOffline(true);
  setCloudOffline(false);
  assert.equal(await refreshConflictCount('u1'), 0);

  const d1 = deriveRefFromSnapshot('id-1', { content: 'plain body' });
  assert.equal(d1.portablePath, 'id-1.md');
  const d2 = deriveRefFromSnapshot('id-2', { content: 'secret', info: { locked: true }, ref: { tags: ['t'], path: 'notes/Dir/Sub.md' } });
  assert.equal(d2.excerpt, '');
  assert.deepEqual(d2.tags, ['t']);

  const origCaches = globalThis.caches;
  const origFetch = globalThis.fetch;
  const origNav = globalThis.navigator;
  const origWin = globalThis.window;
  const cachedAtts = [];
  globalThis.caches = {
    async open() { return { async put(u) { cachedAtts.push(String(u)); } }; },
    async delete() { return true; },
  };
  globalThis.fetch = async () => ({
    ok: true,
    headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '100' : 'image/png') },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      onLine: true,
      storage: {
        async persisted() { return false; },
        async persist() { return true; },
        async estimate() { return { usage: 512, quota: 4096 }; },
      },
      serviceWorker: {
        async getRegistration() {
          return {
            active: {
              postMessage(_msg, ports) { ports?.[0]?.postMessage({ ok: true }); },
            },
          };
        },
      },
    },
  });
  globalThis.window = {};
  try {
    assert.equal(await requestPersistentStorage(), true);
    const progress = [];
    const adapter = {
      async listNotes({ offset = 0 } = {}) {
        if (offset === 0) {
          return {
            notes: [
              { id: 'n1', path: 'notes/Work/Doc.md', version: 'v1', locked: false },
              { id: 'n2', path: 'notes/Secret.md', version: 'v1', locked: true },
            ],
            total: 2,
          };
        }
        return { notes: [], total: 2 };
      },
      async cloudGet(p) { return p === '/api/cloud/bootstrap' ? { ok: true } : {}; },
      async readNote(ref) {
        return {
          ref,
          content: '![a](../_attachments/img.png) ![[shot.jpg]] ![[ignored.md]]',
          info: { locked: false },
        };
      },
    };
    const res = await syncVaultForOffline('u1', adapter, (p) => progress.push(p.phase));
    assert.equal(res.notesCached, 1);
    assert.equal(res.skippedLocked, 1);
    assert.ok(res.attachmentsCached >= 2);
    assert.ok(progress.includes('notes') && progress.includes('attachments'));

    const stats = await getOfflineStats('u1');
    assert.equal(stats.notesCount, 1);
    assert.equal(stats.storageUsedBytes, 512);

    // Second mirror run within interval is skipped; force=true runs and skips unchanged.
    assert.equal((await runAutoOfflineMirror('u1', adapter)).skipped, true);
    scheduleAutoOfflineMirror('u1', adapter);
    await clearCloudCachedDataOnly();
    assert.equal(await getCachedNote('u1', 'n1'), null);
  } finally {
    globalThis.caches = origCaches;
    globalThis.fetch = origFetch;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    globalThis.window = origWin;
    await clearCloudOfflineCache();
  }
});

test('flushOfflineWrites rewrites renamed attachment paths, retains mid-flight rename/move, handles E2EE conflicts, and covers mirror/sw helpers', async () => {
  await clearCloudOfflineCache();
  const nid = 'f1111111-1111-4111-8111-111111111111';
  const e2eeId = 'f2222222-2222-4222-8222-222222222222';
  await cacheNote('u1', nid, {
    ref: { id: nid, path: 'notes/Dir/Doc.md', portablePath: 'Dir/Doc.md', name: 'Doc', version: 'v1' },
    content: 'img _attachments/pic.png',
    info: { locked: false },
  });
  await enqueueOfflineAttachment('u1', {
    attLocalId: 'a-rw',
    noteId: nid,
    name: 'pic.png',
    mime: 'image/png',
    blob: new Blob(['x'], { type: 'image/png' }),
    displayPath: 'notes/Dir/_attachments/pic.png',
    relativePath: '_attachments/pic.png',
    updatedAt: 1,
  });
  await enqueueOfflineWrite('u1', { noteId: nid, content: 'img _attachments/pic.png', baseVersion: 'v1', updatedAt: 2 });
  await enqueueOfflineRename('u1', { noteId: nid, newName: 'Doc2', updatedAt: 3 });
  await enqueueOfflineMove('u1', { noteId: nid, target: '', updatedAt: 4 });
  await enqueueOfflineWrite('u1', {
    noteId: e2eeId,
    content: '---\nmonos-locked: true\nmonos-e2ee: v1\n---\n\n-----BEGIN MONOS E2EE NOTE-----\nabc\n-----END MONOS E2EE NOTE-----\n',
    baseVersion: 'v1',
    updatedAt: 5,
  });

  const renamedEvts = [];
  const movedEvts = [];
  const written = [];
  await flushOfflineWrites(
    'u1',
    async (item) => {
      if (item.noteId === e2eeId) {
        throw Object.assign(new Error('conflict'), { status: 409, body: { code: 'note_changed' } });
      }
      written.push(item.content);
      return { version: 'v2', modified: '2026-12-20T02:00:00.000Z' };
    },
    {
      uploadAttachmentFn: async () => ({ relativePath: '_attachments/pic-2.png' }),
      renameFn: async () => {
        await enqueueOfflineRename('u1', { noteId: nid, newName: 'Doc3', updatedAt: 999 });
        return { path: 'notes/Dir/Doc2.md' };
      },
      moveFn: async () => {
        await enqueueOfflineMove('u1', { noteId: nid, target: 'Next', updatedAt: 999 });
        return { path: 'notes/Doc2.md' };
      },
      onRenamed: (e) => renamedEvts.push(e),
      onMoved: (e) => movedEvts.push(e),
    },
  );
  assert.equal(written[0], 'img _attachments/pic-2.png');
  assert.equal(renamedEvts.length, 1);
  assert.equal(movedEvts.length, 1);
  const e2eeConflict = await getOfflineConflict('u1', e2eeId);
  assert.equal(e2eeConflict.excerpt, '');

  // Root direct filter and name sort.
  const rootOnly = await listCachedNotesFallback('u1', { folder: '', direct: true, sort: 'name' });
  assert.ok(rootOnly.notes.every((n) => !n.portablePath.includes('/')));

  // Mirror handles slow-2g, throwing readNote, and paginated total.
  const origNav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true, connection: { effectiveType: 'slow-2g' } },
  });
  try {
    assert.equal((await runAutoOfflineMirror('u1', { listNotes: async () => ({ notes: [] }) })).skipped, true);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    const mr = await runAutoOfflineMirror('u1', {
      async listNotes({ offset = 0 } = {}) {
        return {
          notes: offset === 0 ? [{ id: 'p1', version: 'v1' }, { id: 'p2', version: 'v1' }] : [{ id: 'p3', version: 'v1' }],
          total: 3,
        };
      },
      async readNote(ref) {
        if (ref.id === 'p2') throw new Error('boom');
        return { ref, content: 'ok', info: { locked: false } };
      },
    }, { force: true, maxNotes: 3 });
    assert.equal(mr.updated, 2);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
  }

  // idempotency_key_reused on create is retained in queue (not treated as conflict).
  await clearCloudOfflineCache();
  await enqueueOfflineCreate('u1', { localId: 'reused-1', portablePath: 'R.md', content: 'body' });
  const rReused = await flushOfflineWrites('u1', null, {
    createFn: async () => { throw Object.assign(new Error('reused'), { status: 409, body: { code: 'idempotency_key_reused' } }); },
  });
  assert.equal(rReused.failed, 1);
  assert.equal(rReused.conflicts, 0);
  assert.equal((await getPendingOfflineWrite('u1', 'reused-1'))?.op, 'create');

  // 404 on update removes item cleanly.
  await enqueueOfflineWrite('u1', { noteId: 'missing-1', content: 'x', baseVersion: 'v1' });
  await flushOfflineWrites('u1', async () => { throw Object.assign(new Error('gone'), { status: 404 }); });
  assert.equal(await getPendingOfflineWrite('u1', 'missing-1'), null);

  await enqueueOfflineRename('u1', { noteId: 'rp1', newName: 'Z.md', nextPortablePath: 'notes/Dir/Z.md', updatedAt: 10 });
  await enqueueOfflineMove('u1', { noteId: 'rp1', target: 'Other', nextPortablePath: 'notes/Other/Z.md', updatedAt: 20 });
  assert.equal((await listCachedNotesFallback('u1'))?.offline ?? true, true);
  await enqueueOfflineDelete('u1', { noteId: 'd-ok', permanent: false, updatedAt: 30 });
  const okDel = await flushOfflineWrites('u1', async () => {}, {
    renameFn: async () => ({ path: 'notes/Dir/Z.md' }),
    moveFn: async () => ({ path: 'notes/Other/Z.md' }),
    deleteFn: async () => ({ ok: true }),
  });
  assert.equal(okDel.synced, 3);
  await clearCloudOfflineCache();

  // Additional edge cases: non-image attachment, registerCloudServiceWorker, deriveRefFromSnapshot, listCachedNotesFallback filters.
  const { registerCloudServiceWorker } = await import('./offline.js');
  assert.equal(registerCloudServiceWorker(), null);
  assert.equal(shouldRegisterCloudServiceWorker(null), false);
  const dEdge = deriveRefFromSnapshot('id-edge', { content: '---\ntitle: "Edge"\n---\n\nbody' }, { path: 'notes/F/Edge' });
  assert.equal(dEdge.name, 'Edge');
  assert.equal(dEdge.portablePath, 'F/Edge.md');
  await enqueueOfflineWrite('u1', { noteId: 'upd-ok', content: 'c', baseVersion: 'v1' });
  await cacheNote('u1', 'upd-ok', { ref: { id: 'upd-ok', path: 'notes/U.md', portablePath: 'U.md', name: 'U', version: 'v1', pinned: true }, content: 'old', info: { locked: false } });
  const pinnedList = await listCachedNotesFallback('u1', { folder: 'Missing', direct: false });
  assert.equal(pinnedList.total, 0);
  const favMiss = await listCachedNotesFallback('u1', { favorite: true });
  assert.equal(favMiss.total, 0);
  const tagMiss = await listCachedNotesFallback('u1', { tag: 'nope' });
  assert.equal(tagMiss.total, 0);
  await clearCloudOfflineCache();
  await enqueueOfflineCreate('u1', { localId: 'cr-1', portablePath: 'C.md', content: 'hello' });
  const crQueued = await flushOfflineWrites('u1', async () => ({ offlineQueued: true }));
  assert.equal(crQueued.failed, 1);
  await enqueueOfflineWrite('u1', { noteId: 'no-fn', content: 'x', baseVersion: 'v1' });
  assert.equal((await flushOfflineWrites('u1', null, { createFn: async () => ({ offlineQueued: true }) })).failed, 2);
  await clearCloudOfflineCache();
});

test('IndexedDB code paths work with a minimal in-memory IndexedDB stub', async () => {
  const origIdb = globalThis.indexedDB;
  const stores = { kv: new Map(), queue: new Map() };
  const makeReq = (fn) => {
    const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try {
        req.result = fn(req);
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req;
  };
  const makeTx = (names) => {
    const tx = {
      error: null,
      oncomplete: null,
      onerror: null,
      objectStore(name) {
        const map = stores[name];
        return {
          get: (k) => makeReq(() => map.get(k)),
          put: (v, k) => makeReq(() => { map.set(k, v); queueMicrotask(() => tx.oncomplete?.()); }),
          delete: (k) => makeReq(() => { map.delete(k); queueMicrotask(() => tx.oncomplete?.()); }),
          clear: () => makeReq(() => { map.clear(); queueMicrotask(() => tx.oncomplete?.()); }),
          getAllKeys: () => makeReq(() => [...map.keys()]),
          getAll: () => makeReq(() => {
            const vals = [...map.values()];
            queueMicrotask(() => tx.oncomplete?.());
            return vals;
          }),
        };
      },
    };
    return tx;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => false },
    createObjectStore: () => ({}),
    transaction: (names) => makeTx(names),
    close: () => {},
    onclose: null,
    onversionchange: null,
  };
  globalThis.indexedDB = {
    open: () => makeReq((req) => {
      req.result = fakeDb;
      req.onupgradeneeded?.({ target: req });
      return fakeDb;
    }),
  };
  try {
    await clearCloudOfflineCache();
    await cacheNote('u-idb', 'n1', { ref: { id: 'n1', path: 'notes/A.md', name: 'A' }, content: 'hello idb', info: { locked: false } });
    assert.equal((await getCachedNote('u-idb', 'n1')).content, 'hello idb');
    await enqueueOfflineWrite('u-idb', { noteId: 'n1', content: 'queued idb', baseVersion: 'v1' });
    assert.equal((await getPendingOfflineWrite('u-idb', 'n1')).content, 'queued idb');
    assert.equal((await listCachedNotesFallback('u-idb')).total, 1);
    const fl = await flushOfflineWrites('u-idb', async () => ({ version: 'v2' }));
    assert.equal(fl.synced, 1);
    await clearCloudCachedDataOnly();
    assert.equal(await getCachedNote('u-idb', 'n1'), null);
    await clearCloudOfflineCache();
    fakeDb.onversionchange?.();
  } finally {
    globalThis.indexedDB = origIdb;
  }
});

const LOCAL = 'aaaa0000-0000-4000-8000-000000000001';
const SERVER = 'bbbb0000-0000-4000-8000-000000000002';
const created = (extra = {}) => ({ ref: { id: SERVER, path: 'notes/Draft.md', name: 'Draft', version: 's1', ...extra } });
const changed = () => { throw Object.assign(new Error('changed'), { status: 409, body: { code: 'note_changed' } }); };

test('an expired session drops the readable cache and keeps unsent work', async () => {
  await clearCloudOfflineCache();
  await cacheNote('u1', 'n1', { ref: { id: 'n1' }, content: 'readable', info: {} });
  await enqueueOfflineWrite('u1', { noteId: 'n2', content: 'lost?', baseVersion: 'v1' });
  await flushOfflineWrites('u1', changed);
  await enqueueOfflineWrite('u1', { noteId: 'n1', content: 'unsent', baseVersion: 'v1' });
  await clearCloudSessionCache();
  assert.equal(await getCachedNote('u1', 'n1'), null);
  assert.equal((await getPendingOfflineWrite('u1', 'n1')).content, 'unsent');
  assert.equal((await listOfflineConflicts('u1')).length, 1);
  await clearCloudOfflineCache();
  assert.equal(await getPendingOfflineWrite('u1', 'n1'), null, 'an explicit logout wipes everything');
});

test('a file waits for its note, and follows it to the server id', async () => {
  await clearCloudOfflineCache();
  await enqueueOfflineCreate('u1', { localId: LOCAL, portablePath: 'Draft.md', content: 'x' });
  const att = { noteId: LOCAL, name: 'a.png', blob: new Blob(['i']), relativePath: '_attachments/a.png' };
  await enqueueOfflineAttachment('u1', { ...att, attLocalId: 'a1' });
  const uploads = [];
  const handlers = {
    createFn: async () => { throw Object.assign(new Error('down'), { status: 503 }); },
    uploadAttachmentFn: async (item) => { uploads.push(item.noteId); return { relativePath: item.relativePath }; },
  };
  const first = await flushOfflineWrites('u1', async () => ({}), handlers);
  assert.deepEqual(uploads, []);
  assert.equal(first.remaining, 2);
  await flushOfflineWrites('u1', async () => ({}), { ...handlers, createFn: async () => created() });
  // Attached by an editor that still holds the local id after the note was created.
  await enqueueOfflineAttachment('u1', { ...att, attLocalId: 'a2' });
  await flushOfflineWrites('u1', async () => ({}), handlers);
  assert.deepEqual(uploads, [SERVER, SERVER]);
  await clearCloudOfflineCache();
});

test('a draft deleted, renamed or moved while it was being created stays so', async () => {
  await clearCloudOfflineCache();
  const calls = [];
  const handlers = {
    renameFn: async (item) => { calls.push(['rename', item.noteId, item.newName]); return {}; },
    moveFn: async (item) => { calls.push(['move', item.noteId, item.target]); return {}; },
    deleteFn: async (item) => { calls.push(['delete', item.noteId]); return {}; },
  };
  await enqueueOfflineCreate('u1', { localId: LOCAL, portablePath: 'Draft.md', content: 'x' });
  await flushOfflineWrites('u1', async () => ({}), {
    ...handlers,
    createFn: async () => { await enqueueOfflineDelete('u1', { noteId: LOCAL }); return created(); },
  });
  await enqueueOfflineCreate('u1', { localId: LOCAL, portablePath: 'Draft.md', content: 'x' });
  await flushOfflineWrites('u1', async () => ({}), {
    ...handlers,
    createFn: async () => {
      await enqueueOfflineRename('u1', { noteId: LOCAL, newName: 'Plan' });
      await enqueueOfflineMove('u1', { noteId: LOCAL, target: 'Work' });
      return created();
    },
  });
  assert.deepEqual(calls, [['delete', SERVER], ['rename', SERVER, 'Plan'], ['move', SERVER, 'Work']]);
  await clearCloudOfflineCache();
});

test('every conflict keeps its own draft, and a note gone from the server becomes one', async () => {
  await clearCloudOfflineCache();
  for (const content of ['first', 'second']) {
    await enqueueOfflineWrite('u1', { noteId: 'n1', content, baseVersion: 'v1' });
    await flushOfflineWrites('u1', changed);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  await enqueueOfflineWrite('u1', { noteId: 'n2', content: 'orphan', baseVersion: 'v1' });
  await flushOfflineWrites('u1', async () => { throw Object.assign(new Error('gone'), { status: 404 }); });
  const drafts = await listOfflineConflicts('u1');
  assert.deepEqual(drafts.map((d) => d.content).sort(), ['first', 'orphan', 'second']);
  await resolveOfflineConflict('u1', drafts.find((d) => d.content === 'first').conflictKey);
  assert.deepEqual((await listOfflineConflicts('u1')).map((d) => d.content).sort(), ['orphan', 'second']);
  await clearCloudOfflineCache();
});

test('an entry withdrawn by a newer save is not a conflict', async () => {
  await clearCloudOfflineCache();
  const queued = await enqueueOfflineWrite('u1', { noteId: 'n1', content: 'old', baseVersion: 'v1', updatedAt: 5 });
  const res = await flushOfflineWrites('u1', async () => {
    await withdrawOfflineWrite('u1', 'n1', queued.updatedAt);
    changed();
  });
  assert.equal(res.conflicts, 0);
  assert.equal((await listOfflineConflicts('u1')).length, 0);
  await clearCloudOfflineCache();
});

test('text the adapter sealed on the way out never lands in the readable cache', async () => {
  await clearCloudOfflineCache();
  await enqueueOfflineCreate('u1', { localId: LOCAL, portablePath: 'Draft.md', content: 'plain' });
  await flushOfflineWrites('u1', async () => ({}), { createFn: async () => created({ e2ee: true }) });
  assert.equal(await getCachedNote('u1', SERVER), null);
  await clearCloudOfflineCache();
});
