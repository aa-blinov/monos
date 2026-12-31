import { writable } from 'svelte/store';
import { isClientE2eeNote } from './e2ee.js';

// User-scoped IndexedDB mirror and offline write queue for Monos Cloud.
// Security invariants:
//   - Locked / E2EE notes are NEVER cached in plaintext.
//   - Logout, 401, or account change wipes the entire offline store and
//     removes private attachment caches.
//   - Queued writes preserve their original baseVersion so real conflicts
//     surface as 409 note_changed instead of silently overwriting.

const DB_NAME = 'monos-cloud-offline';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_QUEUE = 'queue';
const ATTACH_CACHE_NAME = 'monos-cloud-attachments-v1';

function isLockedSnapshot(snapshot) {
  if (!snapshot) return false;
  return Boolean(
    snapshot.locked
    || snapshot.info?.locked
    || snapshot.info?.e2ee
    || snapshot.ref?.locked
    || snapshot.info?.metadata?.locked
    || isClientE2eeNote(snapshot.content),
  );
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolveAttachmentRelativePath(baseDir, rawRel) {
  const cleanRel = String(rawRel || '').replace(/^\/+/, '');
  const combined = cleanRel.startsWith('_attachments/') || cleanRel.startsWith('../')
    ? `${baseDir ? `${baseDir}/` : ''}${cleanRel}`
    : `${baseDir ? `${baseDir}/` : ''}_attachments/${cleanRel}`;
  const out = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.length > 0 ? `notes/${out.join('/')}` : '';
}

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

export function getCacheEpoch() {
  return cacheEpoch;
}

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
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => {
        try { db.close(); } catch { /* ignore */ }
        dbPromise = null;
      };
      resolve(db);
    };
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

async function kvPut(key, value, stamp = cacheEpoch) {
  if (stamp !== cacheEpoch) return;
  if (customStorage) return customStorage.kvPut(key, value);
  if (!hasIndexedDb()) {
    if (stamp === cacheEpoch) memoryKv.set(key, value);
    return;
  }
  try {
    const db = await openDb();
    if (stamp !== cacheEpoch) return;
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

async function kvDelete(key) {
  if (customStorage) {
    if (typeof customStorage.kvDelete === 'function') return customStorage.kvDelete(key);
    return;
  }
  memoryKv.delete(key);
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // non-fatal
  }
}

async function kvKeys() {
  if (customStorage) return typeof customStorage.kvKeys === 'function' ? customStorage.kvKeys() : [];
  if (!hasIndexedDb()) return [...memoryKv.keys()];
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).getAllKeys();
      req.onsuccess = () => resolve((req.result || []).map(String));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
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
  await kvPut('session', {
    user: snapshot.user,
    vaultId: snapshot.vaultId ?? null,
    capabilities: Array.isArray(snapshot.capabilities) ? snapshot.capabilities : [],
    savedAt: Date.now(),
  }, stamp);
}

export async function loadOfflineSession() {
  const saved = await kvGet('session');
  if (!saved?.user?.id || !Number.isInteger(saved.user.verifiedAt)) return null;
  return saved;
}

export async function cacheNote(userId, noteId, snapshot, stamp = cacheEpoch) {
  if (!userId || !noteId || !snapshot) return;
  // Security invariant: never store plaintext of locked/E2EE notes in IndexedDB.
  if (isLockedSnapshot(snapshot)) return;
  await kvPut(`note:${userId}:${noteId}`, {
    snapshot,
    cachedAt: Date.now(),
  }, stamp);
}

export async function removeCachedNote(userId, noteId) {
  if (!userId || !noteId) return;
  await kvDelete(`note:${userId}:${noteId}`);
}

export async function listOfflineConflicts(userId) {
  if (!userId) return [];
  const prefix = `conflict:${userId}:`;
  const keys = (await kvKeys()).filter((k) => k.startsWith(prefix));
  const out = [];
  for (const key of keys) {
    const val = await kvGet(key);
    if (val) out.push(val);
  }
  return out;
}

export async function clearOfflineConflict(userId, noteId) {
  if (!userId || !noteId) return;
  await kvDelete(`conflict:${userId}:${noteId}`);
}

export async function getCachedNote(userId, noteId) {
  if (!userId || !noteId) return null;
  const entry = await kvGet(`note:${userId}:${noteId}`);
  return entry?.snapshot ?? null;
}

export async function cacheNoteList(userId, cacheKey, payload, stamp = cacheEpoch) {
  if (!userId || !payload) return;
  await kvPut(`list:${userId}:${cacheKey}`, { payload, cachedAt: Date.now() }, stamp);
}

export async function getCachedNoteList(userId, cacheKey) {
  if (!userId) return null;
  const entry = await kvGet(`list:${userId}:${cacheKey}`);
  return entry?.payload ?? null;
}

export async function cacheTree(userId, cacheKey, payload, stamp = cacheEpoch) {
  if (!userId || !payload) return;
  await kvPut(`tree:${userId}:${cacheKey}`, { payload, cachedAt: Date.now() }, stamp);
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

let flushInFlight = null;

export async function flushOfflineWrites(userId, writeFn) {
  if (!userId || typeof writeFn !== 'function') return { synced: 0, conflicts: 0, failed: 0 };
  if (flushInFlight) return flushInFlight;
  const run = async () => {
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
        const res = await writeFn(item);
        if (res?.offlineQueued) {
          failed += 1;
          continue;
        }
        // Only delete if no newer offline edit replaced this queue entry while writeFn ran.
        const current = (await queueAll()).find(([k]) => k === key)?.[1];
        if (!current || (current.updatedAt === item.updatedAt && current.content === item.content)) {
          await queueDelete(key);
        }
        synced += 1;
      } catch (err) {
        if (err?.status === 409 || err?.body?.code === 'note_changed') {
          conflicts += 1;
          await kvPut(`conflict:${userId}:${item.noteId}`, { ...item, detectedAt: Date.now() }, cacheEpoch);
          const current = (await queueAll()).find(([k]) => k === key)?.[1];
          if (!current || (current.updatedAt === item.updatedAt && current.content === item.content)) {
            await queueDelete(key);
          }
        } else if (err?.status === 404 || err?.status === 410) {
          await queueDelete(key);
        } else {
          // Retain 423 (locked / passphrase required) and transient errors so edits are never silently dropped.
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
  };
  flushInFlight = run().finally(() => { flushInFlight = null; });
  return flushInFlight;
}

export async function syncVaultForOffline(userId, adapter, onProgress = null) {
  if (!userId || !adapter) return { notesCached: 0, attachmentsCached: 0, skippedLocked: 0 };
  const stamp = cacheEpoch;
  const list = await adapter.listNotes({ limit: 100, offset: 0 });
  if (stamp !== cacheEpoch) return { notesCached: 0, attachmentsCached: 0, skippedLocked: 0 };
  // Warm the board page (limit: 36) and root sidebar tree page so offline cold boot renders immediately.
  try { await adapter.listNotes({ limit: 36, offset: 0 }); } catch { /* non-fatal */ }
  try { await adapter.cloudGet?.('/api/cloud/tree/children', { path: 'notes', offset: 0, limit: 50 }); } catch { /* non-fatal */ }
  if (stamp !== cacheEpoch) return { notesCached: 0, attachmentsCached: 0, skippedLocked: 0 };
  const notes = [...(list?.notes || [])];
  let offset = notes.length;
  while (list?.total && offset < list.total && offset < 2000) {
    if (stamp !== cacheEpoch) return { notesCached: 0, attachmentsCached: 0, skippedLocked: 0 };
    const page = await adapter.listNotes({ limit: 100, offset });
    const items = page?.notes || [];
    if (items.length === 0) break;
    notes.push(...items);
    offset += items.length;
  }

  let notesCached = 0;
  let skippedLocked = 0;
  let attachmentsCached = 0;
  const attachUrls = new Set();

  for (let i = 0; i < notes.length; i += 1) {
    if (stamp !== cacheEpoch) return { notesCached, attachmentsCached, skippedLocked };
    const ref = notes[i];
    if (ref?.locked) {
      skippedLocked += 1;
      continue;
    }
    try {
      const snap = await adapter.readNote(ref);
      if (stamp !== cacheEpoch) return { notesCached, attachmentsCached, skippedLocked };
      if (isLockedSnapshot(snap)) {
        skippedLocked += 1;
      } else {
        await cacheNote(userId, ref.id, snap);
        notesCached += 1;
        const raw = String(snap?.content || '');
        const dir = String(ref.path || '').replace(/^notes\//, '').split('/').slice(0, -1).join('/');
        for (const m of raw.matchAll(/(?:\.\.\/)*_attachments\/([^)\s"'#?]+)/g)) {
          const attPath = resolveAttachmentRelativePath(dir, safeDecode(m[0]));
          if (!attPath) continue;
          attachUrls.add(`/api/cloud/attachments/raw?path=${encodeURIComponent(attPath)}`);
          if (/\.(png|jpe?g|webp|avif|bmp)$/i.test(attPath)) {
            attachUrls.add(`/api/cloud/attachments/thumb?path=${encodeURIComponent(attPath)}&w=1600`);
          }
        }
        for (const m of raw.matchAll(/!\[\[([^\]|#]+)/g)) {
          const target = m[1].trim();
          if (!target || !/\.[a-z0-9]{1,8}$/i.test(target) || /\.md$/i.test(target)) continue;
          const attPath = resolveAttachmentRelativePath(dir, safeDecode(target));
          if (!attPath) continue;
          attachUrls.add(`/api/cloud/attachments/raw?path=${encodeURIComponent(attPath)}`);
          if (/\.(png|jpe?g|webp|avif|bmp)$/i.test(attPath)) {
            attachUrls.add(`/api/cloud/attachments/thumb?path=${encodeURIComponent(attPath)}&w=1600`);
          }
        }
      }
    } catch {
      // skip individual failures
    }
    onProgress?.({ phase: 'notes', done: i + 1, total: notes.length });
  }

  if (typeof globalThis.caches !== 'undefined' && attachUrls.size > 0 && stamp === cacheEpoch) {
    const cache = await globalThis.caches.open(ATTACH_CACHE_NAME);
    let idx = 0;
    for (const url of attachUrls) {
      if (stamp !== cacheEpoch) break;
      idx += 1;
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        const len = Number(res.headers.get('content-length') || 0);
        if (stamp === cacheEpoch && res.ok && (!len || len <= 15 * 1024 * 1024)) {
          await cache.put(url, res);
          attachmentsCached += 1;
        }
      } catch {
        // skip individual attachment failures
      }
      onProgress?.({ phase: 'attachments', done: idx, total: attachUrls.size });
    }
  }
  return { notesCached, attachmentsCached, skippedLocked };
}

async function notifySwClearPrivateCache() {
  if (typeof globalThis.navigator === 'undefined' || !globalThis.navigator.serviceWorker) return;
  try {
    const reg = (await globalThis.navigator.serviceWorker.getRegistration('/'))
      || (await globalThis.navigator.serviceWorker.getRegistration('/cloud-sw.js'));
    const worker = reg?.active || globalThis.navigator.serviceWorker.controller;
    if (!worker?.postMessage) return;
    if (typeof globalThis.MessageChannel === 'function') {
      await new Promise((resolve) => {
        const ch = new globalThis.MessageChannel();
        const timer = setTimeout(resolve, 400);
        ch.port1.onmessage = () => { clearTimeout(timer); resolve(); };
        try { worker.postMessage({ type: 'CLEAR_PRIVATE_CACHE' }, [ch.port2]); } catch { clearTimeout(timer); resolve(); }
      });
    } else {
      worker.postMessage({ type: 'CLEAR_PRIVATE_CACHE' });
    }
  } catch {
    // ignore if service worker is unavailable
  }
}

export async function clearCloudCachedDataOnly() {
  cacheEpoch += 1;
  const keys = await kvKeys();
  for (const key of keys) {
    if (key.startsWith('note:') || key.startsWith('list:') || key.startsWith('tree:')) {
      await kvDelete(key);
    }
  }
  if (typeof globalThis.caches !== 'undefined') {
    try { await globalThis.caches.delete(ATTACH_CACHE_NAME); } catch { /* ignore */ }
  }
  await notifySwClearPrivateCache();
  await refreshPendingCount();
  return { pendingPreserved: (await queueAll()).length };
}

export async function clearCloudOfflineCache() {
  cacheEpoch += 1;
  await clearAllStores();
  cloudOfflineState.set({ offline: false, pendingCount: 0, syncing: false, conflictCount: 0 });
  if (typeof globalThis.caches !== 'undefined') {
    try { await globalThis.caches.delete(ATTACH_CACHE_NAME); } catch { /* ignore */ }
  }
  await notifySwClearPrivateCache();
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
