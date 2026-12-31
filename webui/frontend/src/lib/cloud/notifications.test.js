import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { configureVaultRuntime } from '../vault/runtime.js';
import {
  clearCloudNotifications,
  cloudNotifications,
  cloudUnreadCount,
  markAllCloudNotificationsRead,
  markCloudNotificationRead,
  refreshCloudNotifications,
} from './notifications.js';

test('cloud notifications store refreshes, marks single read, marks all read, and clears', async () => {
  const calls = [];
  configureVaultRuntime({
    mode: 'cloud',
    vaultId: 'v1',
    capabilities: ['notes.read', 'cloud.session'],
    adapter: {
      async cloudGet(url) {
        calls.push(['GET', url]);
        return {
          notifications: [
            { id: 'n1', kind: 'mention', actorEmail: 'yan@example.com', noteId: 'note-1', readAt: null, createdAt: 200 },
            { id: 'n2', kind: 'folder_shared', actorEmail: 'yan@example.com', shareId: 'sh-1', readAt: 150, createdAt: 100 },
          ],
          unreadCount: 1,
        };
      },
      async cloudPost(url) {
        calls.push(['POST', url]);
        if (url.endsWith('/read-all')) return { updated: 1, unreadCount: 0 };
        return { notification: { id: 'n1', readAt: 300 }, unreadCount: 0 };
      },
    },
  });

  try {
    const res = await refreshCloudNotifications();
    assert.equal(res.unreadCount, 1);
    assert.equal(get(cloudUnreadCount), 1);
    assert.equal(get(cloudNotifications).length, 2);

    await markCloudNotificationRead('n1');
    assert.equal(get(cloudUnreadCount), 0);
    assert.equal(get(cloudNotifications).find((n) => n.id === 'n1')?.readAt, 300);

    await refreshCloudNotifications();
    await markAllCloudNotificationsRead();
    assert.equal(get(cloudUnreadCount), 0);
    assert.ok(get(cloudNotifications).every((n) => Boolean(n.readAt)));

    clearCloudNotifications();
    assert.deepEqual(get(cloudNotifications), []);
    assert.equal(get(cloudUnreadCount), 0);
    assert.deepEqual(calls.map((c) => c[0]), ['GET', 'POST', 'GET', 'POST']);
  } finally {
    configureVaultRuntime(null);
  }
});

test('cloud notifications ignore local mode cleanly', async () => {
  configureVaultRuntime({
    mode: 'local',
    vaultId: 'local',
    capabilities: ['notes.read'],
    adapter: {},
  });
  try {
    const res = await refreshCloudNotifications();
    assert.deepEqual(res, { notifications: [], unreadCount: 0 });
    assert.equal(await markCloudNotificationRead('n1'), null);
    assert.equal(await markAllCloudNotificationsRead(), null);
  } finally {
    configureVaultRuntime(null);
  }
});
