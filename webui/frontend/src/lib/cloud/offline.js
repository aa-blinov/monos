import { writable } from 'svelte/store';

// User-scoped IndexedDB mirror and offline write queue for Monos Cloud.
// Security invariants:
//   - Locked notes are NEVER cached in plaintext.
//   - Logout, 401, or account change wipes the entire offline store and asks
//     cloud-sw.js to clear its runtime caches.
//   - Queued writes preserve their original baseVersion so real conflicts
//     surface as 409 note_changed instead of silently overwriting.

const DB_NAME = 'monos-cloud-offline';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_QUEUE = 'queue';

export const cloudOfflineState = writable({
  offline: false,
  pendingCount: 0,
  syncing: false,
  conflictCount: 0,
});

// Fallback in-memory backing store when indexedDB is absent (unit tests / restricted contexts).
const memoryKv = new Map();
const memoryQueue = new Map();
let customStorage = null;
let cacheEpoch = 0;

export function setOfflineStorageForTest(adapter) {
  customStorage = adapter || null;
}

function hasIndexedDb() {
  return !customStorage && typeof globalThis.indexedDB !== 'undefined' && typeof globalThis.indexedDB.open === 'function';
}

let dbPromise = null;
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
      if (!db.objectStoreNames.contains(STORE_QUEUE)) db.createObjectStore(STORE_QUEUE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('indexeddb_open_failed'));
    };
  });
  return dbPromise;
}

async function kvGet(key) {
  if (customStorage) return customStorage.kvGet(key);
  if (!hasIndexedDb()) return memoryKv.get(key) ?? null;
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function kvPut(key, value) {
  if (customStorage) return customStorage.kvPut(key, value);
  if (!hasIndexedDb()) {
    memoryKv.set(key, value);
    return;
  }
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // non-fatal offline cache write error
  }
}

async function queuePut(key, value) {
  if (customStorage) return customStorage.queuePut(key, value);
  if (!hasIndexedDb()) {
    memoryQueue.set(key, value);
    return;
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function queueDelete(key) {
  if (customStorage) return customStorage.queueDelete(key);
  if (!hasIndexedDb()) {
    memoryQueue.delete(key);
    return;
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function queueAll() {
  if (customStorage) return customStorage.queueAll();
  if (!hasIndexedDb()) return [...memoryQueue.entries()];
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_QUEUE, 'readonly');
      const store = tx.objectStore(STORE_QUEUE);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      tx.oncomplete = () => {
        const keys = keysReq.result || [];
        const vals = valsReq.result || [];
        resolve(keys.map((k, idx) => [String(k), vals[idx]]));
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return [];
  }
}

async function clearAllStores() {
  if (customStorage) return customStorage.clear();
  memoryKv.clear();
  memoryQueue.clear();
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_QUEUE], 'readwrite');
      tx.objectStore(STORE_KV).clear();
      tx.objectStore(STORE_QUEUE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore cleanup error
  }
}

export function setCloudOffline(offline) {
  cloudOfflineState.update((state) => ({ ...state, offline: Boolean(offline) }));
}

export async function refreshPendingCount(userId) {
  const entries = await queueAll();
  const count = userId
    ? entries.filter(([, item]) => item?.userId === userId).length
    : entries.length;
  cloudOfflineState.update((state) => ({ ...state, pendingCount: count }));
  return count;
}

export async function saveOfflineSession(snapshot) {
  if (!snapshot?.user?.id) return;
  const stamp = cacheEpoch;
  if (stamp !== cacheEpoch) return;
  await kvPut('session', {
    user: snapshot.user,
    vaultId: snapshot.vaultId ?? null,
    capabilities: Array.isArray(snapshot.capabilities) ? snapshot.capabilities : [],
    savedAt: Date.now(),
  });
}

export async function loadOfflineSession() {
  const saved = await kvGet('session');
  if (!saved?.user?.id || !Number.isInteger(saved.user.verifiedAt)) return null;
  return saved;
}

export async function cacheNote(userId, noteId, snapshot) {
  if (!userId || !noteId || !snapshot) return;
  // Security invariant: never store plaintext of locked notes in IndexedDB.
  if (snapshot.locked || snapshot.info?.metadata?.locked) return;
  await kvPut(`note:${userId}:${noteId}`, {
    snapshot,
    cachedAt: Date.now(),
  });
}

export async function getCachedNote(userId, noteId) {
  if (!userId || !noteId) return null;
  const entry = await kvGet(`note:${userId}:${noteId}`);
  return entry?.snapshot ?? null;
}

export async function cacheNoteList(userId, cacheKey, payload) {
  if (!userId || !payload) return;
  await kvPut(`list:${userId}:${cacheKey}`, { payload, cachedAt: Date.now() });
}

export async function getCachedNoteList(userId, cacheKey) {
  if (!userId) return null;
  const entry = await kvGet(`list:${userId}:${cacheKey}`);
  return entry?.payload ?? null;
}

export async function cacheTree(userId, cacheKey, payload) {
  if (!userId || !payload) return;
  await kvPut(`tree:${userId}:${cacheKey}`, { payload, cachedAt: Date.now() });
}

export async function getCachedTree(userId, cacheKey) {
  if (!userId) return null;
  const entry = await kvGet(`tree:${userId}:${cacheKey}`);
  return entry?.payload ?? null;
}

export async function enqueueOfflineWrite(userId, { noteId, content, baseVersion, updatedAt = Date.now() }) {
  if (!userId || !noteId || !baseVersion) return null;
  const key = `${userId}:${noteId}`;
  const existing = (await queueAll()).find(([k]) => k === key)?.[1];
  // Preserve the FIRST baseVersion so a concurrent server edit surfaces as 409 instead of clobbering.
  const entry = {
    userId,
    noteId,
    content,
    baseVersion: existing?.baseVersion || baseVersion,
    updatedAt,
  };
  await queuePut(key, entry);
  await refreshPendingCount(userId);
  return entry;
}

export async function flushOfflineWrites(userId, writeFn) {
  if (!userId || typeof writeFn !== 'function') return { synced: 0, conflicts: 0, failed: 0 };
  const entries = (await queueAll()).filter(([, item]) => item?.userId === userId);
  if (entries.length === 0) {
    cloudOfflineState.update((state) => ({ ...state, pendingCount: 0, syncing: false }));
    return { synced: 0, conflicts: 0, failed: 0 };
  }
  cloudOfflineState.update((state) => ({ ...state, syncing: true }));
  let synced = 0;
  let conflicts = 0;
  let failed = 0;
  for (const [key, item] of entries) {
    try {
      await writeFn(item);
      await queueDelete(key);
      synced += 1;
    } catch (err) {
      if (err?.status === 409 || err?.body?.code === 'note_changed') {
        conflicts += 1;
        await queueDelete(key);
      } else if (err?.status === 404 || err?.status === 410 || err?.status === 423) {
        await queueDelete(key);
      } else {
        failed += 1;
      }
    }
  }
  const remaining = await refreshPendingCount(userId);
  cloudOfflineState.update((state) => ({
    ...state,
    pendingCount: remaining,
    syncing: false,
    conflictCount: state.conflictCount + conflicts,
  }));
  return { synced, conflicts, failed };
}

export async function clearCloudOfflineCache() {
  cacheEpoch += 1;
  await clearAllStores();
  cloudOfflineState.set({ offline: false, pendingCount: 0, syncing: false, conflictCount: 0 });
  if (typeof globalThis.navigator !== 'undefined' && globalThis.navigator.serviceWorker) {
    try {
      const reg = await globalThis.navigator.serviceWorker.getRegistration('/cloud-sw.js');
      reg?.active?.postMessage?.({ type: 'CLEAR_CACHE' });
    } catch {
      // ignore if service worker is unavailable
    }
  }
}

export function shouldRegisterCloudServiceWorker(loc = globalThis.location) {
  if (!loc) return false;
  if (loc.protocol === 'https:') return true;
  return loc.hostname === 'localhost' || loc.hostname === '127.0.0.1';
}

export function registerCloudServiceWorker() {
  if (typeof globalThis.navigator === 'undefined' || !globalThis.navigator.serviceWorker) return null;
  if (!shouldRegisterCloudServiceWorker()) return null;
  return globalThis.navigator.serviceWorker.register('/cloud-sw.js', { scope: '/' }).catch(() => null);
}
