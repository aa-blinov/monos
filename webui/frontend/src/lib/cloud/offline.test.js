import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheBootstrap,
  cacheNote,
  clearCloudCachedDataOnly,
  clearCloudOfflineCache,
  enqueueOfflineCreate,
  enqueueOfflineWrite,
  flushOfflineWrites,
  getCachedBootstrap,
  getCachedNote,
  getOfflineConflict,
  getPendingOfflineWrite,
  hasPendingOfflineCreate,
  listCachedNotesFallback,
  listOfflineConflicts,
  listPendingOfflineCreates,
  loadOfflineSession,
  resolveOfflineConflict,
  runAutoOfflineMirror,
  saveOfflineSession,
  searchCachedNotes,
  shouldRegisterCloudServiceWorker,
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
