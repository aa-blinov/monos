import { writable } from 'svelte/store';
import { isClientE2eeNote } from './e2ee.js';
import { parseFrontmatter } from '../frontmatter.js';
import { cardExcerpt } from '../card-excerpt.js';

// User-scoped IndexedDB mirror and offline write queue for Monos Cloud.
// Security invariants:
//   - Locked / E2EE notes are NEVER cached in plaintext.
//   - Logout, 401, or account change wipes the entire offline store and
//     removes private attachment caches.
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

export async function refreshPendingCount(userId) {
  const entries = await queueAll();
  const count = userId
    ? entries.filter(([, item]) => item?.userId === userId).length
    : entries.length;
  cloudOfflineState.update((state) => ({ ...state, pendingCount: count }));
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
    .map(([, val]) => val)
    .filter(Boolean)
    .sort((a, b) => Number(b.detectedAt || 0) - Number(a.detectedAt || 0));
}

export async function getOfflineConflict(userId, noteId) {
  if (!userId || !noteId) return null;
  return kvGet(`conflict:${userId}:${noteId}`);
}

export async function resolveOfflineConflict(userId, noteId) {
  if (!userId || !noteId) return 0;
  await kvDelete(`conflict:${userId}:${noteId}`);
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

export async function enqueueOfflineCreate(userId, { localId, portablePath, content = '', updatedAt = Date.now() } = {}) {
  if (!userId || !localId || !portablePath) return null;
  const cleanPath = normalizeFolderPath(portablePath);
  const key = `${userId}:${localId}`;
  const entry = {
    op: 'create',
    userId,
    noteId: localId,
    localId,
    portablePath: cleanPath,
    content: String(content ?? ''),
    updatedAt,
  };
  await queuePut(key, entry);
  await refreshPendingCount(userId);
  return entry;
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
  for (const [, item] of queueEntries) {
    if (item?.userId === userId && item?.noteId) pendingById.set(item.noteId, item);
  }
  const byId = new Map();
  for (const [, entry] of listEntries) {
    for (const ref of entry?.payload?.notes || []) {
      if (ref?.id && !byId.has(ref.id)) byId.set(ref.id, ref);
    }
  }
  for (const [key, entry] of noteEntries) {
    const id = key.slice(`note:${userId}:`.length);
    const snap = entry?.snapshot;
    if (!id || !snap) continue;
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
    if (pending.op === 'create' && !byId.has(id)) {
      const ref = deriveRefFromSnapshot(id, { content: pending.content }, {
        portablePath: pending.portablePath,
        offlineDraft: true,
        modified: new Date(pending.updatedAt || Date.now()).toISOString(),
      });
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
  for (const [, item] of queueEntries) {
    if (item?.userId === userId && item?.noteId) pendingById.set(item.noteId, item);
  }

  const scored = [];
  const seen = new Set();
  const evaluate = (id, snap, fallbackMeta = {}) => {
    if (!id || seen.has(id) || isLockedSnapshot(snap)) return;
    seen.add(id);
    const pending = pendingById.get(id);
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

let flushInFlight = null;

export async function flushOfflineWrites(userId, writeFn, { createFn = null, onCreated = null } = {}) {
  if (!userId || (typeof writeFn !== 'function' && typeof createFn !== 'function')) {
    return { synced: 0, conflicts: 0, failed: 0, created: 0 };
  }
  if (flushInFlight) return flushInFlight;
  const run = async () => {
    const entries = (await queueAll())
      .filter(([, item]) => item?.userId === userId)
      .sort(([, a], [, b]) => {
        const aCreate = a?.op === 'create' ? 0 : 1;
        const bCreate = b?.op === 'create' ? 0 : 1;
        if (aCreate !== bCreate) return aCreate - bCreate;
        return Number(a?.updatedAt || 0) - Number(b?.updatedAt || 0);
      });
    if (entries.length === 0) {
      cloudOfflineState.update((state) => ({ ...state, pendingCount: 0, syncing: false, lastSyncError: '' }));
      return { synced: 0, conflicts: 0, failed: 0, created: 0 };
    }
    cloudOfflineState.update((state) => ({ ...state, syncing: true, lastSyncError: '' }));
    let synced = 0;
    let created = 0;
    let conflicts = 0;
    let failed = 0;
    let lastError = '';
    for (const [key, item] of entries) {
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
          const current = await queueGet(key);
          const editedDuringPost = Boolean(
            current && (current.updatedAt !== item.updatedAt || current.content !== item.content),
          );
          await queueDelete(key);
          await removeCachedNote(userId, item.localId || item.noteId);
          if (serverId) {
            const snap = res?.snapshot || {
              ref: serverRef,
              content: item.content,
              info: { path: serverRef.path, name: serverRef.name, modified: serverRef.modified },
            };
            await cacheNote(userId, serverId, snap, cacheEpoch);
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
            onCreated?.({ localId: item.localId || item.noteId, ref: serverRef, snapshot: snap });
          }
          created += 1;
          synced += 1;
          continue;
        }

        const res = await writeFn(item);
        if (res?.offlineQueued) {
          failed += 1;
          continue;
        }
        // Only delete if no newer offline edit replaced this queue entry while writeFn ran.
        const current = await queueGet(key);
        if (!current || (current.updatedAt === item.updatedAt && current.content === item.content)) {
          await queueDelete(key);
        }
        synced += 1;
      } catch (err) {
        if (err?.status === 409 || err?.body?.code === 'note_changed') {
          conflicts += 1;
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
          const fm = parseFrontmatter(String(item.content || ''));
          await kvPut(`conflict:${userId}:${item.noteId}`, {
            ...item,
            path: path || `${item.noteId}.md`,
            title: fm.title || title || nameFromDisplayPath(path || item.noteId),
            excerpt: cardExcerpt(String(item.content || ''), 200, fm.title || title || ''),
            detectedAt: Date.now(),
          }, cacheEpoch);
          const current = await queueGet(key);
          if (!current || (current.updatedAt === item.updatedAt && current.content === item.content)) {
            await queueDelete(key);
          }
        } else if (err?.status === 404 || err?.status === 410) {
          await queueDelete(key);
        } else {
          // Retain 423 (locked / passphrase required) and transient errors so edits are never silently dropped.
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
  };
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
