import { writable } from 'svelte/store';
import { getVaultRuntime } from '../vault/runtime.js';

export const cloudNotifications = writable([]);
export const cloudUnreadCount = writable(0);
export const cloudNotificationsLoaded = writable(false);

let refreshSeq = 0;

export async function refreshCloudNotifications({ unreadOnly = false, limit = 50, throwOnError = false } = {}) {
  const seq = ++refreshSeq;
  try {
    const runtime = getVaultRuntime();
    if (runtime.mode !== 'cloud') return { notifications: [], unreadCount: 0 };
    const query = new URLSearchParams({ limit: String(limit) });
    if (unreadOnly) query.set('unread', '1');
    const data = await runtime.adapter.cloudGet(`/api/cloud/notifications?${query.toString()}`);
    if (seq !== refreshSeq) return data;
    const notifications = Array.isArray(data?.notifications) ? data.notifications : [];
    const unreadCount = Math.max(0, Number(data?.unreadCount) || 0);
    cloudNotifications.set(notifications);
    cloudUnreadCount.set(unreadCount);
    cloudNotificationsLoaded.set(true);
    return { notifications, unreadCount };
  } catch (err) {
    if (throwOnError) throw err;
    return { notifications: [], unreadCount: 0 };
  }
}

export async function markCloudNotificationRead(notificationId) {
  if (!notificationId) return null;
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'cloud') return null;
  const data = await runtime.adapter.cloudPost(`/api/cloud/notifications/${encodeURIComponent(notificationId)}/read`, {});
  const readAt = data?.notification?.readAt ?? Date.now();
  cloudNotifications.update((list) => list.map((n) => (n.id === notificationId ? { ...n, readAt } : n)));
  if (typeof data?.unreadCount === 'number') {
    cloudUnreadCount.set(Math.max(0, data.unreadCount));
  } else {
    cloudUnreadCount.update((c) => Math.max(0, c - 1));
  }
  return data;
}

export async function markAllCloudNotificationsRead() {
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'cloud') return null;
  const data = await runtime.adapter.cloudPost('/api/cloud/notifications/read-all', {});
  const now = Date.now();
  cloudNotifications.update((list) => list.map((n) => (n.readAt ? n : { ...n, readAt: now })));
  cloudUnreadCount.set(0);
  return data;
}

export function seedCloudUnreadCount(count) {
  if (typeof count !== 'number' || !Number.isFinite(count)) return;
  cloudUnreadCount.set(Math.max(0, count));
}

export function clearCloudNotifications() {
  refreshSeq += 1;
  cloudNotifications.set([]);
  cloudUnreadCount.set(0);
  cloudNotificationsLoaded.set(false);
}
