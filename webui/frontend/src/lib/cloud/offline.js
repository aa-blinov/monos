import { writable } from 'svelte/store';
import { isClientE2eeNote } from './e2ee.js';
import { parseFrontmatter } from '../frontmatter.js';
import { cardExcerpt } from '../card-excerpt.js';

// User-scoped IndexedDB mirror and offline write queue for Monos Cloud.
// Security invariants:
//   - Locked / E2EE notes are NEVER cached in plaintext.
//   - Explicit logout wipes the entire offline store. A 401 or an account
//     change drops everything readable from the cache, but keeps the unsent
//     queue and conflict drafts under their own user id: an expired session
//     must not cost a person the edits that never reached the server.
//   - Queued updates preserve their original baseVersion so real conflicts
//     surface as 409 note_changed instead of silently overwriting.
//   - Queued creates use a client-generated local UUID and migrate cleanly
//     to the canonical server UUID on reconnect without dropping edits made
//     while the POST was in flight.

const DB_NAME = 'monos-cloud-offline';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_QUEUE = 'queue';
const ATTACH_CACHE_NAME = 'monos-cloud-attachments-v1';
const AUTO_MIRROR_MIN_INTERVAL_MS = 10 * 60 * 1000;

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

function normalizeFolderPath(raw) {
  return String(raw || '')
    .replace(/\\/g, '/')
    .replace(/^notes\/?/, '')
    .replace(/^\/+|\/+$/g, '');
}

function folderOfDisplayPath(rawPath) {
  const clean = normalizeFolderPath(rawPath);
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? '' : clean.slice(0, idx);
}

function nameFromDisplayPath(rawPath) {
  const clean = normalizeFolderPath(rawPath);
  const base = clean.split('/').pop() || 'Untitled';
  return base.replace(/\.md$/i, '') || 'Untitled';
}

export function deriveRefFromSnapshot(noteId, snapshot, fallbackMeta = {}) {
  const rawPath = snapshot?.ref?.portablePath
    || snapshot?.ref?.path
    || snapshot?.info?.path
    || fallbackMeta.portablePath
    || fallbackMeta.path
    || `${noteId}.md`;
  const portablePath = normalizeFolderPath(rawPath).endsWith('.md')
    ? normalizeFolderPath(rawPath)
    : `${normalizeFolderPath(rawPath)}.md`;
  const displayPath = `notes/${portablePath}`;
  const content = String(snapshot?.content ?? '');
  const fm = isLockedSnapshot(snapshot) ? { title: '', category: '', tags: [], pinned: false } : parseFrontmatter(content);
  const name = fm.title || snapshot?.ref?.name || snapshot?.info?.name || fallbackMeta.title || nameFromDisplayPath(portablePath);
  const excerpt = isLockedSnapshot(snapshot) ? '' : cardExcerpt(content, 240, name);
  const category = fm.category || snapshot?.ref?.category || folderOfDisplayPath(portablePath);
  const tags = Array.isArray(fm.tags) && fm.tags.length > 0
    ? fm.tags
    : (Array.isArray(snapshot?.ref?.tags) ? snapshot.ref.tags : []);
  const modified = snapshot?.info?.modified || snapshot?.ref?.modified || fallbackMeta.modified || new Date().toISOString();
  return {
    ...(snapshot?.ref || {}),
    id: noteId,
    path: displayPath,
    portablePath,
    name,
    isDir: false,
    version: snapshot?.ref?.version || fallbackMeta.version || '',
    modified,
    createdAt: snapshot?.info?.created || snapshot?.ref?.createdAt || modified,
    lastOpened: snapshot?.ref?.lastOpened || null,
    excerpt,
    category,
    tags,
    pinned: Boolean(fm.pinned || snapshot?.ref?.pinned || snapshot?.info?.metadata?.pinned),
    favorite: Boolean(snapshot?.info?.metadata?.favorite ?? snapshot?.ref?.favorite),
    color: snapshot?.info?.color ?? snapshot?.ref?.color ?? null,
    locked: Boolean(snapshot?.info?.locked ?? snapshot?.ref?.locked),
    ...(fallbackMeta.offlineDraft ? { offlineDraft: true } : {}),
  };
}

export const cloudOfflineState = writable({
  offline: false,
  pendingCount: 0,
  syncing: false,
  conflictCount: 0,
  lastSyncedAt: 0,
  lastSyncError: '',
});

// Fallback in-memory backing store when indexedDB is absent (unit tests / restricted contexts).
const memoryKv = new Map();
const memoryQueue = new Map();
let cacheEpoch = 0;
let persistentRequested = false;
let autoMirrorTimer = null;
let autoMirrorRunning = false;

export function getCacheEpoch() {
  return cacheEpoch;
}

export function hasIndexedDb() {
  return typeof globalThis.indexedDB !== 'undefined' && typeof globalThis.indexedDB.open === 'function';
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

// Conflict drafts are the only copy of the text, so unlike cache writes this one reports failure.
async function kvPutDurable(key, value) {
  if (!hasIndexedDb()) {
    memoryKv.set(key, value);
    return;
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_KV, 'readwrite');
    tx.objectStore(STORE_KV).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('indexeddb_write_aborted'));
  });
}

async function kvPut(key, value, stamp = cacheEpoch) {
  if (stamp !== cacheEpoch) return;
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

async function kvEntriesByPrefix(prefix) {
  if (!hasIndexedDb()) {
    return [...memoryKv.entries()].filter(([k]) => String(k).startsWith(prefix));
  }
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const store = tx.objectStore(STORE_KV);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      tx.oncomplete = () => {
        const keys = keysReq.result || [];
        const vals = valsReq.result || [];
        const out = [];
        for (let i = 0; i < keys.length; i += 1) {
          const k = String(keys[i]);
          if (k.startsWith(prefix)) out.push([k, vals[i]]);
        }
        resolve(out);
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return [];
  }
}

async function queueGet(key) {
  if (!hasIndexedDb()) return memoryQueue.get(key) ?? null;
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_QUEUE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function queuePut(key, value) {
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

export async function requestPersistentStorage() {
  if (persistentRequested) return false;
  persistentRequested = true;
  try {
    const storage = globalThis.navigator?.storage;
    if (!storage?.persist) return false;
    const already = typeof storage.persisted === 'function' ? await storage.persisted() : false;
    if (already) return true;
    return Boolean(await storage.persist());
  } catch {
    return false;
  }
}

export function requestBackgroundSync(pendingCount = null) {
  try {
    if (typeof pendingCount === 'number') {
      globalThis.window?.MonosAndroid?.scheduleBackgroundSync?.(pendingCount);
    }
  } catch {
    // ignore bridge errors
  }
  if (pendingCount !== null && pendingCount <= 0) return;
  try {
    const sw = globalThis.navigator?.serviceWorker;
    if (sw?.ready) {
      void sw.ready
        .then((reg) => reg?.sync?.register?.('monos-offline-sync'))
        .catch(() => {});
    }
  } catch {
    // Background Sync unsupported in this browser
  }
}

async function withOfflineFlushLock(fn) {
  const locks = globalThis.navigator?.locks;
  if (typeof locks?.request === 'function') {
    return locks.request('monos-offline-flush', fn);
  }
  return fn();
}

export async function refreshPendingCount(userId) {
  const entries = await queueAll();
  const count = userId
    ? entries.filter(([, item]) => item?.userId === userId).length
    : entries.length;
  cloudOfflineState.update((state) => ({ ...state, pendingCount: count }));
  requestBackgroundSync(count);
  return count;
}

export async function refreshConflictCount(userId) {
  const conflicts = await listOfflineConflicts(userId);
  cloudOfflineState.update((state) => ({ ...state, conflictCount: conflicts.length }));
  return conflicts.length;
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

export async function cacheBootstrap(userId, payload, stamp = cacheEpoch) {
  if (!userId || !payload || typeof payload !== 'object') return;
  await kvPut(`bootstrap:${userId}`, { payload, cachedAt: Date.now() }, stamp);
}

export async function getCachedBootstrap(userId) {
  if (!userId) return null;
  const entry = await kvGet(`bootstrap:${userId}`);
  return entry?.payload ?? null;
}

export async function cacheApiJson(userId, cacheKey, payload, stamp = cacheEpoch) {
  if (!userId || !cacheKey || payload === undefined) return;
  await kvPut(`api:${userId}:${cacheKey}`, { payload, cachedAt: Date.now() }, stamp);
}

export async function getCachedApiJson(userId, cacheKey) {
  if (!userId || !cacheKey) return null;
  const entry = await kvGet(`api:${userId}:${cacheKey}`);
  return entry?.payload ?? null;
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
  const entries = await kvEntriesByPrefix(`conflict:${userId}:`);
  return entries
    .filter(([, val]) => Boolean(val))
    .map(([key, val]) => ({ ...val, conflictKey: key }))
    .sort((a, b) => Number(b.detectedAt || 0) - Number(a.detectedAt || 0));
}

export async function getOfflineConflict(userId, noteId) {
  if (!userId || !noteId) return null;
  return (await listOfflineConflicts(userId)).find((item) => item.noteId === noteId) ?? null;
}

// One note can hold several drafts: a draft is resolved by its key, a whole note by its id.
export async function resolveOfflineConflict(userId, noteIdOrKey) {
  if (!userId || !noteIdOrKey) return 0;
  for (const item of await listOfflineConflicts(userId)) {
    if (item.conflictKey === noteIdOrKey || item.noteId === noteIdOrKey) await kvDelete(item.conflictKey);
  }
  return refreshConflictCount(userId);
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

const MAX_OFFLINE_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const IMAGE_ATT_RE = /\.(png|jpe?g|webp|avif|bmp)$/i;
const FLUSH_OP_ORDER = {
  create: 0,
  upload_attachment: 1,
  update: 2,
  rename: 3,
  move: 4,
  delete: 5,
};

function dirOfPortablePath(raw) {
  const clean = normalizeFolderPath(raw);
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? '' : clean.slice(0, idx);
}

async function updateCachedNoteMeta(userId, noteId, patcher) {
  if (!userId || !noteId) return;
  const cached = await getCachedNote(userId, noteId);
  if (!cached || isLockedSnapshot(cached)) return;
  const next = patcher(cached);
  if (next) await cacheNote(userId, noteId, next, cacheEpoch);
}

export async function enqueueOfflineCreate(userId, { localId, portablePath, content = '', e2ee = false, updatedAt = Date.now() } = {}) {
  if (!userId || !localId || !portablePath) return null;
  const cleanPath = normalizeFolderPath(portablePath);
  const rawContent = String(content ?? '');
  const isE2ee = Boolean(e2ee || isClientE2eeNote(rawContent));
  const key = `${userId}:${localId}`;
  const entry = {
    op: 'create',
    userId,
    noteId: localId,
    localId,
    portablePath: cleanPath,
    content: rawContent,
    e2ee: isE2ee,
    updatedAt,
  };
  await queuePut(key, entry);
  await refreshPendingCount(userId);
  return entry;
}

export async function enqueueOfflineAttachment(userId, {
  attLocalId,
  noteId,
  name,
  mime = 'application/octet-stream',
  blob,
  displayPath,
  relativePath,
  updatedAt = Date.now(),
} = {}) {
  if (!userId || !attLocalId || !noteId || !name || !blob) return null;
  const size = Number(blob.size || 0);
  if (size > MAX_OFFLINE_ATTACHMENT_BYTES) {
    const err = new Error('Attachment exceeds offline cache limit (15 MB)');
    err.code = 'offline_attachment_too_large';
    throw err;
  }
  const key = `${userId}:att:${attLocalId}`;
  const entry = {
    op: 'upload_attachment',
    userId,
    attLocalId,
    noteId,
    name: String(name),
    mime: String(mime || blob.type || 'application/octet-stream'),
    size,
    blob,
    displayPath: String(displayPath || ''),
    relativePath: String(relativePath || `_attachments/${name}`),
    updatedAt,
  };
  await queuePut(key, entry);
  if (typeof globalThis.caches !== 'undefined' && typeof globalThis.Response === 'function' && entry.displayPath) {
    try {
      const cache = await globalThis.caches.open(ATTACH_CACHE_NAME);
      const rawUrl = `/api/cloud/attachments/raw?path=${encodeURIComponent(entry.displayPath)}`;
      await cache.put(rawUrl, new globalThis.Response(blob, {
        status: 200,
        headers: { 'Content-Type': entry.mime },
      }));
      if (IMAGE_ATT_RE.test(entry.name)) {
        const thumbUrl = `/api/cloud/attachments/thumb?path=${encodeURIComponent(entry.displayPath)}&w=1600`;
        await cache.put(thumbUrl, new globalThis.Response(blob, {
          status: 200,
          headers: { 'Content-Type': entry.mime },
        }));
      }
    } catch {
      // non-fatal cache mirror error; blob remains safely queued in IndexedDB
    }
  }
  await refreshPendingCount(userId);
  return entry;
}

export async function enqueueOfflineRename(userId, { noteId, newName, oldPath = '', nextPortablePath = '', updatedAt = Date.now() } = {}) {
  if (!userId || !noteId || !newName) return null;
  const cleanName = String(newName).trim();
  const baseName = cleanName.endsWith('.md') ? cleanName : `${cleanName}.md`;
  const pendingCreate = await queueGet(`${userId}:${noteId}`);
  const derivedPortable = nextPortablePath
    ? normalizeFolderPath(nextPortablePath)
    : (() => {
      const dir = dirOfPortablePath(pendingCreate?.portablePath || oldPath);
      return dir ? `${dir}/${baseName}` : baseName;
    })();
  const nextDisplayPath = `notes/${derivedPortable}`;
  const stem = baseName.replace(/\.md$/i, '');

  if (pendingCreate?.op === 'create') {
    await queuePut(`${userId}:${noteId}`, {
      ...pendingCreate,
      portablePath: derivedPortable,
      updatedAt,
    });
    await updateCachedNoteMeta(userId, noteId, (snap) => ({
      ...snap,
      ref: { ...snap.ref, path: nextDisplayPath, portablePath: derivedPortable, name: stem },
      info: { ...snap.info, path: nextDisplayPath, name: stem },
    }));
    await refreshPendingCount(userId);
    return { op: 'create', noteId, nextPortablePath: derivedPortable, nextDisplayPath, coalesced: true };
  }

  const key = `${userId}:rename:${noteId}`;
  const entry = {
    op: 'rename',
    userId,
    noteId,
    newName: cleanName,
    oldPath: oldPath || '',
    nextPortablePath: derivedPortable,
    updatedAt,
  };
  await queuePut(key, entry);
  await updateCachedNoteMeta(userId, noteId, (snap) => ({
    ...snap,
    ref: { ...snap.ref, path: nextDisplayPath, portablePath: derivedPortable, name: stem },
    info: { ...snap.info, path: nextDisplayPath, name: stem },
  }));
  await refreshPendingCount(userId);
  return entry;
}

export async function enqueueOfflineMove(userId, { noteId, target = '', oldPath = '', nextPortablePath = '', updatedAt = Date.now() } = {}) {
  if (!userId || !noteId) return null;
  const cleanTarget = normalizeFolderPath(target);
  const pendingCreate = await queueGet(`${userId}:${noteId}`);
  const currentPortable = normalizeFolderPath(pendingCreate?.portablePath || oldPath || `${noteId}.md`);
  const fileName = currentPortable.split('/').pop() || `${noteId}.md`;
  const derivedPortable = nextPortablePath
    ? normalizeFolderPath(nextPortablePath)
    : (cleanTarget ? `${cleanTarget}/${fileName}` : fileName);
  const nextDisplayPath = `notes/${derivedPortable}`;

  if (pendingCreate?.op === 'create') {
    await queuePut(`${userId}:${noteId}`, {
      ...pendingCreate,
      portablePath: derivedPortable,
      updatedAt,
    });
    await updateCachedNoteMeta(userId, noteId, (snap) => ({
      ...snap,
      ref: { ...snap.ref, path: nextDisplayPath, portablePath: derivedPortable, category: cleanTarget },
      info: {
        ...snap.info,
        path: nextDisplayPath,
        metadata: { ...(snap.info?.metadata || {}), category: cleanTarget || null },
      },
    }));
    await refreshPendingCount(userId);
    return { op: 'create', noteId, nextPortablePath: derivedPortable, nextDisplayPath, coalesced: true };
  }

  const key = `${userId}:move:${noteId}`;
  const entry = {
    op: 'move',
    userId,
    noteId,
    target: cleanTarget,
    oldPath: oldPath || '',
    nextPortablePath: derivedPortable,
    updatedAt,
  };
  await queuePut(key, entry);
  await updateCachedNoteMeta(userId, noteId, (snap) => ({
    ...snap,
    ref: { ...snap.ref, path: nextDisplayPath, portablePath: derivedPortable, category: cleanTarget },
    info: {
      ...snap.info,
      path: nextDisplayPath,
      metadata: { ...(snap.info?.metadata || {}), category: cleanTarget || null },
    },
  }));
  await refreshPendingCount(userId);
  return entry;
}

export async function enqueueOfflineDelete(userId, { noteId, permanent = false, updatedAt = Date.now() } = {}) {
  if (!userId || !noteId) return null;
  await removeCachedNote(userId, noteId);
  await queueDelete(`${userId}:rename:${noteId}`);
  await queueDelete(`${userId}:move:${noteId}`);
  const all = await queueAll();
  for (const [k, item] of all) {
    if (item?.userId === userId && item?.op === 'upload_attachment' && item?.noteId === noteId) {
      await queueDelete(k);
    }
  }
  const existingNoteEntry = await queueGet(`${userId}:${noteId}`);
  if (existingNoteEntry?.op === 'create') {
    await queueDelete(`${userId}:${noteId}`);
    await refreshPendingCount(userId);
    return { cancelledLocalDraft: true, noteId };
  }
  if (existingNoteEntry?.op === 'update') {
    await queueDelete(`${userId}:${noteId}`);
  }
  const key = `${userId}:delete:${noteId}`;
  const entry = {
    op: 'delete',
    userId,
    noteId,
    permanent: Boolean(permanent),
    updatedAt,
  };
  await queuePut(key, entry);
  await refreshPendingCount(userId);
  return entry;
}

export async function listPendingOfflineDeletes(userId) {
  const deleted = new Set();
  if (!userId) return deleted;
  const entries = await queueAll();
  for (const [, item] of entries) {
    if (item?.userId === userId && item?.op === 'delete' && item?.noteId) {
      deleted.add(item.noteId);
    }
  }
  return deleted;
}

export async function enqueueOfflineWrite(userId, { noteId, content, baseVersion, path = '', title = '', updatedAt = Date.now() } = {}) {
  if (!userId || !noteId) return null;
  const key = `${userId}:${noteId}`;
  const existing = await queueGet(key);
  if (existing?.op === 'create') {
    const entry = {
      ...existing,
      content: String(content ?? ''),
      updatedAt,
    };
    await queuePut(key, entry);
    await refreshPendingCount(userId);
    return entry;
  }
  if (!baseVersion) return null;
  // Preserve the FIRST baseVersion so a concurrent server edit surfaces as 409 instead of clobbering.
  const entry = {
    op: 'update',
    userId,
    noteId,
    content: String(content ?? ''),
    baseVersion: existing?.baseVersion || baseVersion,
    path: path || existing?.path || '',
    title: title || existing?.title || '',
    updatedAt,
  };
  await queuePut(key, entry);
  await refreshPendingCount(userId);
  return entry;
}

export async function withdrawOfflineWrite(userId, noteId, updatedAt) {
  const key = `${userId}:${noteId}`;
  const queued = await queueGet(key);
  if (queued?.op !== 'update' || queued.updatedAt !== updatedAt) return;
  await queueDelete(key);
  await refreshPendingCount(userId);
}

export async function getPendingOfflineWrite(userId, noteId) {
  if (!userId || !noteId) return null;
  return queueGet(`${userId}:${noteId}`);
}

export async function hasPendingOfflineCreate(userId, noteId) {
  const entry = await getPendingOfflineWrite(userId, noteId);
  return entry?.op === 'create';
}

export async function listPendingOfflineCreates(userId) {
  if (!userId) return [];
  const entries = await queueAll();
  return entries
    .map(([, item]) => item)
    .filter((item) => item?.userId === userId && item?.op === 'create')
    .sort((a, b) => Number(a.updatedAt || 0) - Number(b.updatedAt || 0));
}

export async function getOfflineStats(userId) {
  const noteEntries = userId ? await kvEntriesByPrefix(`note:${userId}:`) : [];
  const mirrorMeta = userId ? await kvGet(`mirror:${userId}`) : null;
  const pendingCount = await refreshPendingCount(userId);
  const conflictCount = userId ? (await listOfflineConflicts(userId)).length : 0;
  let storageUsedBytes = 0;
  let storageQuotaBytes = 0;
  try {
    const est = await globalThis.navigator?.storage?.estimate?.();
    if (est) {
      storageUsedBytes = Number(est.usage || 0);
      storageQuotaBytes = Number(est.quota || 0);
    }
  } catch {
    // ignore storage estimate errors
  }
  return {
    notesCount: noteEntries.length,
    pendingCount,
    conflictCount,
    lastSyncAt: Number(mirrorMeta?.syncedAt || 0),
    storageUsedBytes,
    storageQuotaBytes,
  };
}

function noteMatchesFolder(notePath, folder, direct) {
  const target = normalizeFolderPath(folder);
  const noteDir = folderOfDisplayPath(notePath);
  if (!target) {
    return direct ? noteDir === '' : true;
  }
  if (direct) return noteDir === target;
  return noteDir === target || noteDir.startsWith(`${target}/`);
}

function compareNotesForSort(a, b, sort) {
  if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
  if (sort === 'title' || sort === 'name') {
    return String(a.name || '').localeCompare(String(b.name || ''));
  }
  if (sort === 'created') {
    return String(b.createdAt || b.modified || '').localeCompare(String(a.createdAt || a.modified || ''));
  }
  if (sort === 'opened') {
    return String(b.lastOpened || b.modified || '').localeCompare(String(a.lastOpened || a.modified || ''));
  }
  return String(b.modified || '').localeCompare(String(a.modified || ''));
}

export async function listCachedNotesFallback(userId, {
  limit = 36,
  offset = 0,
  sort = 'modified',
  tag = '',
  favorite = false,
  folder = '',
  direct = false,
} = {}) {
  if (!userId) return null;
  const [noteEntries, listEntries, queueEntries] = await Promise.all([
    kvEntriesByPrefix(`note:${userId}:`),
    kvEntriesByPrefix(`list:${userId}:`),
    queueAll(),
  ]);
  const pendingById = new Map();
  const pendingDeletes = new Set();
  for (const [, item] of queueEntries) {
    if (item?.userId !== userId || !item?.noteId) continue;
    if (item.op === 'delete') pendingDeletes.add(item.noteId);
    else if (item.op === 'create' || item.op === 'update') pendingById.set(item.noteId, item);
  }
  const byId = new Map();
  for (const [, entry] of listEntries) {
    for (const ref of entry?.payload?.notes || []) {
      if (ref?.id && !pendingDeletes.has(ref.id) && !byId.has(ref.id)) byId.set(ref.id, ref);
    }
  }
  for (const [key, entry] of noteEntries) {
    const id = key.slice(`note:${userId}:`.length);
    const snap = entry?.snapshot;
    if (!id || !snap || pendingDeletes.has(id)) continue;
    const pending = pendingById.get(id);
    const effectiveSnap = pending ? { ...snap, content: pending.content } : snap;
    const ref = deriveRefFromSnapshot(id, effectiveSnap, {
      ...(byId.get(id) || {}),
      offlineDraft: pending?.op === 'create',
      modified: pending ? new Date(pending.updatedAt || Date.now()).toISOString() : undefined,
    });
    byId.set(id, ref);
  }
  for (const [id, pending] of pendingById) {
    if (pending.op === 'create' && !pendingDeletes.has(id) && !byId.has(id)) {
      const sealed = Boolean(pending.e2ee || isClientE2eeNote(pending.content));
      const ref = deriveRefFromSnapshot(id, {
        content: sealed ? '' : pending.content,
        info: sealed ? { locked: true, e2ee: true } : undefined,
      }, {
        portablePath: pending.portablePath,
        offlineDraft: true,
        modified: new Date(pending.updatedAt || Date.now()).toISOString(),
      });
      if (sealed) {
        ref.locked = true;
        ref.e2ee = true;
        ref.excerpt = '';
      }
      byId.set(id, ref);
    }
  }
  if (byId.size === 0) return null;

  const cleanTag = String(tag || '').trim().toLowerCase();
  const filtered = [...byId.values()].filter((ref) => {
    if (cleanTag) {
      const tags = Array.isArray(ref.tags) ? ref.tags.map((t) => String(t || '').toLowerCase()) : [];
      if (!tags.includes(cleanTag)) return false;
    }
    if (favorite && !ref.favorite) return false;
    if (folder || direct) {
      if (!noteMatchesFolder(ref.portablePath || ref.path, folder, direct)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => compareNotesForSort(a, b, sort));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Number(limit) || 36);
  const page = filtered.slice(safeOffset, safeOffset + safeLimit);
  return {
    notes: page,
    total: filtered.length,
    hasMore: safeOffset + page.length < filtered.length,
    offline: true,
  };
}

export async function searchCachedNotes(userId, query, { limit = 50, offset = 0 } = {}) {
  const cleanQuery = String(query || '').trim().toLowerCase();
  if (!userId || !cleanQuery) {
    return { results: [], total: 0, hasMore: false, limit, offset, offline: true };
  }
  const tokens = cleanQuery.split(/\s+/).filter(Boolean);
  const [noteEntries, queueEntries] = await Promise.all([
    kvEntriesByPrefix(`note:${userId}:`),
    queueAll(),
  ]);
  const pendingById = new Map();
  const pendingDeletes = new Set();
  for (const [, item] of queueEntries) {
    if (item?.userId !== userId || !item?.noteId) continue;
    if (item.op === 'delete') pendingDeletes.add(item.noteId);
    else if (item.op === 'create' || item.op === 'update') pendingById.set(item.noteId, item);
  }

  const scored = [];
  const seen = new Set();
  const evaluate = (id, snap, fallbackMeta = {}) => {
    if (!id || seen.has(id) || pendingDeletes.has(id) || isLockedSnapshot(snap)) return;
    const pending = pendingById.get(id);
    if (pending?.e2ee || isClientE2eeNote(pending?.content)) return;
    seen.add(id);
    const content = String(pending ? pending.content : (snap?.content ?? ''));
    const ref = deriveRefFromSnapshot(id, { ...snap, content }, {
      ...fallbackMeta,
      offlineDraft: pending?.op === 'create',
    });
    const nameLower = String(ref.name || '').toLowerCase();
    const pathLower = String(ref.portablePath || ref.path || '').toLowerCase();
    const tagsLower = Array.isArray(ref.tags) ? ref.tags.join(' ').toLowerCase() : '';
    const bodyLower = content.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      let matched = false;
      if (nameLower.includes(tok)) { score += 10; matched = true; }
      if (tagsLower.includes(tok)) { score += 6; matched = true; }
      if (pathLower.includes(tok)) { score += 4; matched = true; }
      if (bodyLower.includes(tok)) { score += 2; matched = true; }
      if (!matched) return;
    }
    scored.push({ ref, score });
  };

  for (const [key, entry] of noteEntries) {
    const id = key.slice(`note:${userId}:`.length);
    evaluate(id, entry?.snapshot);
  }
  for (const [id, pending] of pendingById) {
    if (pending.op === 'create') {
      evaluate(id, { content: pending.content }, { portablePath: pending.portablePath });
    }
  }

  scored.sort((a, b) => (b.score - a.score) || String(b.ref.modified || '').localeCompare(String(a.ref.modified || '')));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Number(limit) || 50);
  const slice = scored.slice(safeOffset, safeOffset + safeLimit).map((item) => item.ref);
  return {
    results: slice,
    total: scored.length,
    hasMore: safeOffset + slice.length < scored.length,
    limit: safeLimit,
    offset: safeOffset,
    offline: true,
  };
}

const serverIdKey = (userId, localId) => `created:${userId}:${localId}`;

function sameQueued(current, item) {
  return current.updatedAt === item.updatedAt && current.content === item.content;
}

let flushInFlight = null;

export async function flushOfflineWrites(userId, writeFn, {
  createFn = null,
  uploadAttachmentFn = null,
  renameFn = null,
  moveFn = null,
  deleteFn = null,
  onCreated = null,
  onUpdated = null,
  onRenamed = null,
  onMoved = null,
  onDeleted = null,
} = {}) {
  const hasAnyFn = [writeFn, createFn, uploadAttachmentFn, renameFn, moveFn, deleteFn].some((fn) => typeof fn === 'function');
  if (!userId || !hasAnyFn) {
    return { synced: 0, conflicts: 0, failed: 0, created: 0, remaining: 0 };
  }
  if (flushInFlight) return flushInFlight;
  const run = () => withOfflineFlushLock(async () => {
    const entries = (await queueAll())
      .filter(([, item]) => item?.userId === userId)
      .sort(([, a], [, b]) => {
        const ao = FLUSH_OP_ORDER[a?.op] ?? 2;
        const bo = FLUSH_OP_ORDER[b?.op] ?? 2;
        if (ao !== bo) return ao - bo;
        return Number(a?.updatedAt || 0) - Number(b?.updatedAt || 0);
      });
    if (entries.length === 0) {
      cloudOfflineState.update((state) => ({ ...state, pendingCount: 0, syncing: false, lastSyncError: '' }));
      requestBackgroundSync(0);
      return { synced: 0, conflicts: 0, failed: 0, created: 0, remaining: 0 };
    }
    cloudOfflineState.update((state) => ({ ...state, syncing: true, lastSyncError: '' }));
    let synced = 0;
    let created = 0;
    let conflicts = 0;
    let failed = 0;
    let lastError = '';
    for (let idx = 0; idx < entries.length; idx += 1) {
      const [key, item] = entries[idx];
      try {
        if (item?.op === 'create') {
          const fn = createFn || writeFn;
          const res = await fn(item);
          if (res?.offlineQueued) {
            failed += 1;
            continue;
          }
          const serverRef = res?.ref || res;
          const serverId = serverRef?.id;
          const serverVersion = serverRef?.version || res?.version || '';
          const localId = item.localId || item.noteId;
          const current = await queueGet(key);
          const editedDuringPost = Boolean(current && current.content !== item.content);
          if (serverId) await kvPutDurable(serverIdKey(userId, localId), serverId);
          await queueDelete(key);
          await removeCachedNote(userId, localId);
          const queueFollowUp = async (queued) => {
            const followKey = `${userId}:${queued.op}:${serverId}`;
            const followItem = await queueGet(followKey);
            if (followItem) entries.push([followKey, followItem]);
          };
          // The draft was deleted while its POST was in flight: the note must not come back from the server.
          if (serverId && !current) {
            await queueFollowUp(await enqueueOfflineDelete(userId, { noteId: serverId }));
            created += 1;
            synced += 1;
            continue;
          }
          if (serverId) {
            // The adapter may have sealed the text on the way out, so its answer counts as much as the queue entry.
            const isE2eeCreate = Boolean(item.e2ee || isClientE2eeNote(item.content) || serverRef.e2ee || serverRef.locked);
            const snap = res?.snapshot || {
              ref: serverRef,
              content: isE2eeCreate ? '' : item.content,
              info: {
                path: serverRef.path,
                name: serverRef.name,
                modified: serverRef.modified,
                ...(isE2eeCreate ? { locked: true, e2ee: true } : {}),
              },
            };
            if (!isE2eeCreate) await cacheNote(userId, serverId, snap, cacheEpoch);
            if (editedDuringPost && serverVersion) {
              await queuePut(`${userId}:${serverId}`, {
                op: 'update',
                userId,
                noteId: serverId,
                content: current.content,
                baseVersion: serverVersion,
                path: serverRef.path || item.portablePath,
                title: serverRef.name || '',
                updatedAt: current.updatedAt,
              });
            }
            // Re-point any queued attachments for localId to the canonical serverId so they upload in this pass.
            const allQueued = await queueAll();
            for (const [qk, qv] of allQueued) {
              if (qv?.userId === userId && qv?.op === 'upload_attachment' && qv?.noteId === localId) {
                const updatedAtt = { ...qv, noteId: serverId };
                await queuePut(qk, updatedAtt);
                for (let j = idx + 1; j < entries.length; j += 1) {
                  if (entries[j][0] === qk) entries[j] = [qk, updatedAtt];
                }
              }
            }
            if (current.portablePath !== item.portablePath) {
              const nameOf = (raw) => normalizeFolderPath(raw).split('/').pop();
              const serverPath = serverRef.path || item.portablePath;
              if (nameOf(current.portablePath) !== nameOf(item.portablePath)) {
                await queueFollowUp(await enqueueOfflineRename(userId, {
                  noteId: serverId,
                  newName: nameOf(current.portablePath).replace(/\.md$/i, ''),
                  oldPath: serverPath,
                }));
              }
              if (dirOfPortablePath(current.portablePath) !== dirOfPortablePath(item.portablePath)) {
                await queueFollowUp(await enqueueOfflineMove(userId, {
                  noteId: serverId,
                  target: dirOfPortablePath(current.portablePath),
                  oldPath: serverPath,
                }));
              }
            }
            onCreated?.({ localId, ref: serverRef, snapshot: snap });
          }
          created += 1;
          synced += 1;
          continue;
        }

        if (item?.op === 'upload_attachment') {
          if (typeof uploadAttachmentFn !== 'function') {
            failed += 1;
            continue;
          }
          // The server cannot know this note yet; the file waits for its note instead of meeting a 404.
          if (await hasPendingOfflineCreate(userId, item.noteId)) {
            failed += 1;
            continue;
          }
          const serverNoteId = await kvGet(serverIdKey(userId, item.noteId));
          if (serverNoteId) item.noteId = serverNoteId;
          const res = await uploadAttachmentFn(item);
          if (res?.offlineQueued) {
            failed += 1;
            continue;
          }
          if (res?.relativePath && item.relativePath && res.relativePath !== item.relativePath) {
            const noteKey = `${userId}:${item.noteId}`;
            const queuedNote = await queueGet(noteKey);
            const sent = queuedNote ? null : await getCachedNote(userId, item.noteId);
            let relinked = null;
            if (queuedNote && String(queuedNote.content || '').includes(item.relativePath)) {
              relinked = { ...queuedNote, content: queuedNote.content.split(item.relativePath).join(res.relativePath) };
            } else if (sent?.ref?.version && String(sent.content || '').includes(item.relativePath)) {
              // The note already went out with the old link: it needs one more save, or the picture stays broken.
              relinked = {
                op: 'update',
                userId,
                noteId: item.noteId,
                content: sent.content.split(item.relativePath).join(res.relativePath),
                baseVersion: sent.ref.version,
                path: sent.ref.portablePath || sent.ref.path || '',
                title: sent.ref.name || '',
                updatedAt: Date.now(),
              };
            }
            if (relinked) {
              await queuePut(noteKey, relinked);
              const at = entries.findIndex(([k], j) => j > idx && k === noteKey);
              if (at === -1) entries.push([noteKey, relinked]);
              else entries[at] = [noteKey, relinked];
            }
            await updateCachedNoteMeta(userId, item.noteId, (snap) => {
              if (!snap?.content || !snap.content.includes(item.relativePath)) return null;
              return { ...snap, content: snap.content.split(item.relativePath).join(res.relativePath) };
            });
          }
          // Last: until the link in the text is right, the entry stays and the next pass repeats the step.
          await queueDelete(key);
          synced += 1;
          continue;
        }

        if (item?.op === 'rename') {
          if (typeof renameFn !== 'function') {
            failed += 1;
            continue;
          }
          const res = await renameFn(item);
          if (res?.offlineQueued) {
            failed += 1;
            continue;
          }
          const current = await queueGet(key);
          if (!current || (current.updatedAt === item.updatedAt && current.newName === item.newName)) {
            await queueDelete(key);
          }
          if (res?.path) {
            const stem = String(res.path).split('/').pop()?.replace(/\.md$/i, '') || item.newName;
            await updateCachedNoteMeta(userId, item.noteId, (snap) => ({
              ...snap,
              ref: { ...snap.ref, path: res.path, portablePath: normalizeFolderPath(res.path), name: stem },
              info: { ...snap.info, path: res.path, name: stem },
            }));
          }
          onRenamed?.({ noteId: item.noteId, result: res, item });
          synced += 1;
          continue;
        }

        if (item?.op === 'move') {
          if (typeof moveFn !== 'function') {
            failed += 1;
            continue;
          }
          const res = await moveFn(item);
          if (res?.offlineQueued) {
            failed += 1;
            continue;
          }
          const current = await queueGet(key);
          if (!current || (current.updatedAt === item.updatedAt && current.target === item.target)) {
            await queueDelete(key);
          }
          if (res?.path) {
            const nextPortable = normalizeFolderPath(res.path);
            const nextCategory = dirOfPortablePath(nextPortable);
            await updateCachedNoteMeta(userId, item.noteId, (snap) => ({
              ...snap,
              ref: { ...snap.ref, path: res.path, portablePath: nextPortable, category: nextCategory },
              info: {
                ...snap.info,
                path: res.path,
                metadata: { ...(snap.info?.metadata || {}), category: nextCategory || null },
              },
            }));
          }
          onMoved?.({ noteId: item.noteId, result: res, item });
          synced += 1;
          continue;
        }

        if (item?.op === 'delete') {
          if (typeof deleteFn !== 'function') {
            failed += 1;
            continue;
          }
          const res = await deleteFn(item);
          if (res?.offlineQueued) {
            failed += 1;
            continue;
          }
          await queueDelete(key);
          await removeCachedNote(userId, item.noteId);
          onDeleted?.({ noteId: item.noteId, permanent: Boolean(item.permanent) });
          synced += 1;
          continue;
        }

        const res = await writeFn(item);
        if (res?.offlineQueued) {
          failed += 1;
          continue;
        }
        const newVersion = res?.version || res?.ref?.version || '';
        const newModified = res?.modified || res?.ref?.modified || '';
        if (newVersion || newModified) {
          await updateCachedNoteMeta(userId, item.noteId, (snap) => ({
            ...snap,
            ref: {
              ...snap.ref,
              ...(newVersion ? { version: newVersion } : {}),
              ...(newModified ? { modified: newModified } : {}),
            },
            info: {
              ...snap.info,
              ...(newModified ? { modified: newModified } : {}),
            },
          }));
        }
        // Only delete if no newer offline edit replaced this queue entry while writeFn ran;
        // otherwise advance baseVersion so the follow-up edit does not trigger a false 409.
        const current = await queueGet(key);
        if (!current || sameQueued(current, item)) {
          await queueDelete(key);
        } else if (newVersion) {
          await queuePut(key, { ...current, baseVersion: newVersion });
        }
        onUpdated?.({
          noteId: item.noteId,
          ref: res?.ref || null,
          version: newVersion,
          modified: newModified,
          syncedContent: item.content,
        });
        synced += 1;
      } catch (err) {
        const errCode = String(err?.body?.code || '');
        if (err?.status === 401) {
          failed += 1;
          lastError = err?.body?.detail || err?.message || 'unauthorized';
          break;
        }
        if (errCode === 'idempotency_in_progress') {
          failed += 1;
          lastError = err?.body?.detail || err?.message || errCode;
          continue;
        }
        if (errCode === 'note_changed' || (item?.op === 'update' && [404, 409, 410].includes(err?.status) && !errCode.startsWith('idempotency_'))) {
          // A later save of the same text already reached the server and withdrew this entry.
          const latest = await queueGet(key);
          if (!latest) continue;
          let path = item.path || '';
          let title = item.title || '';
          if (!path || !title) {
            const cached = await getCachedNote(userId, item.noteId);
            if (cached) {
              const ref = deriveRefFromSnapshot(item.noteId, cached);
              path = path || ref.portablePath || ref.path;
              title = title || ref.name;
            }
          }
          const sealed = Boolean(isClientE2eeNote(latest.content));
          const fm = sealed ? { title: '' } : parseFrontmatter(String(latest.content || ''));
          const detectedAt = Date.now();
          try {
            await kvPutDurable(`conflict:${userId}:${item.noteId}:${detectedAt}`, {
              ...latest,
              path: path || `${item.noteId}.md`,
              title: fm.title || title || nameFromDisplayPath(path || item.noteId),
              excerpt: sealed ? '' : cardExcerpt(String(latest.content || ''), 200, fm.title || title || ''),
              detectedAt,
            });
          } catch (saveErr) {
            failed += 1;
            lastError = saveErr?.message || 'conflict_not_saved';
            continue;
          }
          conflicts += 1;
          const current = await queueGet(key);
          if (current && sameQueued(current, latest)) await queueDelete(key);
        } else if (err?.status === 404 || err?.status === 410) {
          await queueDelete(key);
          if (item?.op === 'delete') {
            await removeCachedNote(userId, item.noteId);
            onDeleted?.({ noteId: item.noteId, permanent: Boolean(item.permanent) });
            synced += 1;
          }
        } else {
          // Retain 423 (locked / passphrase required), idempotency_key_reused, and transient errors.
          failed += 1;
          lastError = err?.body?.detail || err?.message || '';
        }
      }
    }
    const remaining = await refreshPendingCount(userId);
    const totalConflicts = (await listOfflineConflicts(userId)).length;
    cloudOfflineState.update((state) => ({
      ...state,
      pendingCount: remaining,
      syncing: false,
      conflictCount: totalConflicts,
      lastSyncedAt: synced > 0 ? Date.now() : state.lastSyncedAt,
      lastSyncError: failed > 0 ? lastError : '',
    }));
    return { synced, conflicts, failed, created, remaining };
  });
  flushInFlight = run().finally(() => { flushInFlight = null; });
  return flushInFlight;
}

export async function syncVaultForOffline(userId, adapter, onProgress = null) {
  if (!userId || !adapter) return { notesCached: 0, attachmentsCached: 0, skippedLocked: 0 };
  const stamp = cacheEpoch;
  const list = await adapter.listNotes({ limit: 100, offset: 0 });
  if (stamp !== cacheEpoch) return { notesCached: 0, attachmentsCached: 0, skippedLocked: 0 };
  // Warm the board page (limit: 36), bootstrap payload, and root sidebar tree page.
  try { await adapter.listNotes({ limit: 36, offset: 0 }); } catch { /* non-fatal */ }
  try {
    const boot = await adapter.cloudGet?.('/api/cloud/bootstrap');
    if (boot && typeof boot === 'object') await cacheBootstrap(userId, boot, stamp);
  } catch { /* non-fatal */ }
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
        await cacheNote(userId, ref.id, snap, stamp);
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
  await kvPut(`mirror:${userId}`, { syncedAt: Date.now(), notesCached }, stamp);
  return { notesCached, attachmentsCached, skippedLocked };
}

export async function runAutoOfflineMirror(userId, adapter, {
  maxNotes = 200,
  minIntervalMs = AUTO_MIRROR_MIN_INTERVAL_MS,
  force = false,
} = {}) {
  if (!userId || !adapter || autoMirrorRunning) return { skipped: true, updated: 0 };
  if (typeof globalThis.navigator !== 'undefined') {
    if (globalThis.navigator.onLine === false) return { skipped: true, updated: 0 };
    const conn = globalThis.navigator.connection;
    if (conn?.saveData || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') {
      return { skipped: true, updated: 0 };
    }
  }
  const stamp = cacheEpoch;
  if (!force) {
    const meta = await kvGet(`mirror:${userId}`);
    if (meta?.syncedAt && Date.now() - Number(meta.syncedAt) < minIntervalMs) {
      return { skipped: true, updated: 0 };
    }
  }
  autoMirrorRunning = true;
  let updated = 0;
  try {
    const pageSize = Math.min(100, Math.max(1, maxNotes));
    const list = await adapter.listNotes({ limit: pageSize, offset: 0 });
    if (stamp !== cacheEpoch) return { skipped: true, updated };
    const refs = [...(list?.notes || [])];
    let offset = refs.length;
    while (list?.total && offset < list.total && offset < maxNotes) {
      if (stamp !== cacheEpoch) return { skipped: true, updated };
      const page = await adapter.listNotes({ limit: Math.min(100, maxNotes - offset), offset });
      const items = page?.notes || [];
      if (items.length === 0) break;
      refs.push(...items);
      offset += items.length;
    }

    const stale = [];
    for (const ref of refs) {
      if (!ref?.id || ref?.locked) continue;
      if (await hasPendingOfflineCreate(userId, ref.id)) continue;
      const existing = await getCachedNote(userId, ref.id);
      if (!existing || !ref.version || existing.ref?.version !== ref.version) {
        stale.push(ref);
      }
    }

    for (let i = 0; i < stale.length; i += 2) {
      if (stamp !== cacheEpoch) return { skipped: true, updated };
      if (typeof globalThis.navigator !== 'undefined' && globalThis.navigator.onLine === false) break;
      const batch = stale.slice(i, i + 2);
      await Promise.all(batch.map(async (ref) => {
        try {
          const snap = await adapter.readNote(ref);
          if (stamp === cacheEpoch && snap && !isLockedSnapshot(snap)) {
            await cacheNote(userId, ref.id, snap, stamp);
            updated += 1;
          }
        } catch {
          // ignore individual mirror failures
        }
      }));
      if (i + 2 < stale.length) {
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    }
    if (stamp === cacheEpoch) {
      await kvPut(`mirror:${userId}`, { syncedAt: Date.now(), notesCached: refs.length }, stamp);
    }
    return { skipped: false, updated, scanned: refs.length };
  } catch {
    return { skipped: false, updated, error: true };
  } finally {
    autoMirrorRunning = false;
  }
}

export function scheduleAutoOfflineMirror(userId, adapter, options = {}) {
  if (!userId || !adapter || typeof globalThis.window === 'undefined') return;
  if (autoMirrorTimer) return;
  const run = () => {
    autoMirrorTimer = null;
    void runAutoOfflineMirror(userId, adapter, options);
  };
  if (typeof globalThis.window.requestIdleCallback === 'function') {
    autoMirrorTimer = setTimeout(() => {
      autoMirrorTimer = null;
      globalThis.window.requestIdleCallback(() => void runAutoOfflineMirror(userId, adapter, options), { timeout: 5000 });
    }, 3500);
  } else {
    autoMirrorTimer = setTimeout(run, 4000);
  }
  autoMirrorTimer?.unref?.();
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
        const done = () => {
          clearTimeout(timer);
          try { ch.port1.close(); } catch { /* ignore */ }
          try { ch.port2.close(); } catch { /* ignore */ }
          resolve();
        };
        const timer = setTimeout(done, 400);
        ch.port1.onmessage = done;
        try { worker.postMessage({ type: 'CLEAR_PRIVATE_CACHE' }, [ch.port2]); } catch { done(); }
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
    if (
      key.startsWith('note:')
      || key.startsWith('list:')
      || key.startsWith('tree:')
      || key.startsWith('bootstrap:')
      || key.startsWith('api:')
      || key.startsWith('mirror:')
    ) {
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

// An expired session or another account: nothing readable stays, unsent work does.
export async function clearCloudSessionCache() {
  await kvDelete('session');
  const kept = await clearCloudCachedDataOnly();
  cloudOfflineState.set({
    offline: false,
    pendingCount: 0,
    syncing: false,
    conflictCount: 0,
    lastSyncedAt: 0,
    lastSyncError: '',
  });
  return kept;
}

export async function clearCloudOfflineCache() {
  cacheEpoch += 1;
  if (autoMirrorTimer) {
    clearTimeout(autoMirrorTimer);
    autoMirrorTimer = null;
  }
  persistentRequested = false;
  await clearAllStores();
  cloudOfflineState.set({
    offline: false,
    pendingCount: 0,
    syncing: false,
    conflictCount: 0,
    lastSyncedAt: 0,
    lastSyncError: '',
  });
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
