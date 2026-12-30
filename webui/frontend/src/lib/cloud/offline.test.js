import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheNote,
  clearCloudCachedDataOnly,
  clearCloudOfflineCache,
  enqueueOfflineWrite,
  flushOfflineWrites,
  getCachedNote,
  listOfflineConflicts,
  loadOfflineSession,
  saveOfflineSession,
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
