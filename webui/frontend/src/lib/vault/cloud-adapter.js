import { ApiError, del, get, patch, post, put } from '../api/client.js';
import { parseFrontmatter, upsertFrontmatter } from '../frontmatter.js';
import { get as getStore } from 'svelte/store';
import { decryptE2eeNote, e2eeSession, encryptE2eeNote, getActiveE2eePassphrase, isClientE2eeNote } from '../cloud/e2ee.js';
import {
  cacheApiJson,
  cacheNote,
  cacheNoteList,
  cacheTree,
  deriveRefFromSnapshot,
  enqueueOfflineAttachment,
  enqueueOfflineCreate,
  enqueueOfflineDelete,
  enqueueOfflineMove,
  enqueueOfflineRename,
  enqueueOfflineWrite,
  getCacheEpoch,
  getCachedApiJson,
  getCachedNote,
  getCachedNoteList,
  getCachedTree,
  getPendingOfflineWrite,
  hasPendingOfflineCreate,
  listCachedNotesFallback,
  listPendingOfflineCreates,
  listPendingOfflineDeletes,
  removeCachedNote,
  setCloudOffline,
  withdrawOfflineWrite,
} from '../cloud/offline.js';
import {
  baseVersionRequired,
  capabilityRequired,
  cloudNoteRef,
  displayPathOf,
  isCloudNoteId,
  noteRefRequired,
  requireCloudNoteId,
} from './contract.js';

// The Cloud vault adapter over the personal-vault API at /api/cloud.
// Cloud identity is the note UUID: `path` is display-only, so every ref-taking
// method refuses a path-only ref with note_ref_required before transport unless
// a UUID was explicitly registered for that display path. Every request is
// same-origin with credentials; each 401 response invokes onUnauthorized once
// and rethrows. Never falls back to Local.

const SAME_ORIGIN = { credentials: 'same-origin' };
const CLOUD_CLIENT_ID = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function getCloudClientId() {
  return CLOUD_CLIENT_ID;
}

function isOfflineNetworkError(err) {
  return Boolean(err instanceof ApiError && (err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504));
}

function isBrowserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function makeLocalDraftId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const rand = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  const r = rand() + rand() + rand() + rand();
  return `${r.slice(0, 8)}-${r.slice(8, 12)}-4${r.slice(13, 16)}-a${r.slice(17, 20)}-${r.slice(20, 32)}`;
}

function withClientHeader(options = {}) {
  const extraHeaders = options.headers || {};
  const headers = { ...extraHeaders, 'X-Monos-Client-Id': CLOUD_CLIENT_ID };
  return { ...SAME_ORIGIN, ...options, headers };
}

export function createCloudAdapter({ capabilities = [], onUnauthorized = null, userId = null } = {}) {
  const granted = new Set(capabilities);
  const MAX_NOTE_REF_ENTRIES = 5000;
  const pathToId = new Map();
  const idToPath = new Map();

  function requireCapability(name) {
    if (!granted.has(name)) throw capabilityRequired(name);
  }

  function registerNoteRef(ref) {
    if (!ref || typeof ref !== 'object') return;
    if (isCloudNoteId(ref.id) && ref.path) {
      const nextKey = displayPathOf(ref.path);
      const prevKey = idToPath.get(ref.id);
      if (prevKey && prevKey !== nextKey && pathToId.get(prevKey) === ref.id) {
        pathToId.delete(prevKey);
      }
      if (idToPath.has(ref.id)) idToPath.delete(ref.id);
      idToPath.set(ref.id, nextKey);
      if (pathToId.has(nextKey)) pathToId.delete(nextKey);
      pathToId.set(nextKey, ref.id);
      while (idToPath.size > MAX_NOTE_REF_ENTRIES) {
        const oldestId = idToPath.keys().next().value;
        const oldestPath = idToPath.get(oldestId);
        idToPath.delete(oldestId);
        if (oldestPath && pathToId.get(oldestPath) === oldestId) pathToId.delete(oldestPath);
      }
    }
  }

  function evictNoteRef(pathOrId) {
    if (!pathOrId) return;
    if (typeof pathOrId === 'string' && isCloudNoteId(pathOrId)) {
      const prev = idToPath.get(pathOrId);
      if (prev && pathToId.get(prev) === pathOrId) pathToId.delete(prev);
      idToPath.delete(pathOrId);
      return;
    }
    const key = displayPathOf(typeof pathOrId === 'string' ? pathOrId : String(pathOrId.path || ''));
    if (!key) return;
    const id = pathToId.get(key);
    pathToId.delete(key);
    if (id && idToPath.get(id) === key) idToPath.delete(id);
  }

  function resolveNoteId(refOrPath) {
    if (!refOrPath) return null;
    if (typeof refOrPath === 'string') {
      if (isCloudNoteId(refOrPath)) return refOrPath;
      return pathToId.get(displayPathOf(refOrPath)) || null;
    }
    if (isCloudNoteId(refOrPath.id)) {
      registerNoteRef(refOrPath);
      return refOrPath.id;
    }
    if (refOrPath.path) return pathToId.get(displayPathOf(refOrPath.path)) || null;
    return null;
  }

  async function call(transport) {
    try {
      return await transport();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && typeof onUnauthorized === 'function') {
        onUnauthorized();
      }
      throw err;
    }
  }

  function cloudGet(path, params, options = {}) {
    const isTree = typeof path === 'string' && (path === '/api/cloud/tree' || path.startsWith('/api/cloud/tree/'));
    const isCacheableMeta = typeof path === 'string' && (
      path === '/api/cloud/tags/stats'
      || path === '/api/cloud/categories'
      || path === '/api/cloud/directories'
    );
    const cacheKey = (isTree || isCacheableMeta) ? `${path}?${JSON.stringify(params || {})}` : '';
    const cacheStamp = getCacheEpoch();
    return call(async () => {
      if ((isTree || isCacheableMeta) && userId && isBrowserOffline()) {
        const cached = isTree
          ? await getCachedTree(userId, cacheKey)
          : await getCachedApiJson(userId, cacheKey);
        if (cached) { setCloudOffline(true); return cached; }
      }
      try {
        const data = await get(path, params, { ...SAME_ORIGIN, retries: 2, ...options });
        setCloudOffline(false);
        if (isTree && userId) void cacheTree(userId, cacheKey, data, cacheStamp);
        else if (isCacheableMeta && userId) void cacheApiJson(userId, cacheKey, data, cacheStamp);
        return data;
      } catch (err) {
        if ((isTree || isCacheableMeta) && userId && isOfflineNetworkError(err)) {
          const cached = isTree
            ? await getCachedTree(userId, cacheKey)
            : await getCachedApiJson(userId, cacheKey);
          if (cached) { setCloudOffline(true); return cached; }
        }
        throw err;
      }
    });
  }

  function cloudPost(path, body, options = {}) {
    return call(async () => {
      const data = await post(path, body, withClientHeader(options));
      setCloudOffline(false);
      return data;
    });
  }

  function cloudPut(path, body, options = {}) {
    return call(async () => {
      const data = await put(path, body, withClientHeader(options));
      setCloudOffline(false);
      return data;
    });
  }

  function cloudPatch(path, body, options = {}) {
    return call(async () => {
      const data = await patch(path, body, withClientHeader(options));
      setCloudOffline(false);
      return data;
    });
  }

  function cloudDel(path, options = {}) {
    return call(async () => {
      const data = await del(path, withClientHeader(options));
      setCloudOffline(false);
      return data;
    });
  }

  async function cloudFetchRaw(url, init = {}) {
    const { timeoutMs = 30_000, signal: callerSignal, ...rest } = init;
    let controller = null;
    let timer = null;
    let onAbort = null;
    let attemptSignal = callerSignal;
    if (!callerSignal && timeoutMs > 0 && typeof AbortController === 'function') {
      controller = new AbortController();
      timer = setTimeout(() => controller.abort(), timeoutMs);
      attemptSignal = controller.signal;
    } else if (callerSignal && timeoutMs > 0 && typeof AbortController === 'function') {
      controller = new AbortController();
      onAbort = () => controller.abort(callerSignal.reason);
      callerSignal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => controller.abort(), timeoutMs);
      attemptSignal = controller.signal;
    }
    let response;
    try {
      response = await fetch(url, { credentials: 'same-origin', ...rest, ...(attemptSignal ? { signal: attemptSignal } : {}) });
    } finally {
      if (timer) clearTimeout(timer);
      if (callerSignal && onAbort) callerSignal.removeEventListener('abort', onAbort);
    }
    setCloudOffline(false);
    if (response.status === 401 && typeof onUnauthorized === 'function') {
      onUnauthorized();
    }
    return response;
  }

  const e2eeNoteIds = new Set();
  // Notes sealed with a server password and open only for this session: their text never goes to disk here.
  const serverLockedIds = new Set();
  // Queue entries whose text this tab wrote or showed. A later successful save contains them, so it may withdraw them;
  // an entry from another tab stays and surfaces as a conflict.
  const ownQueuedWrites = new Map();

  function snapshotOf(note, decryptedOverride = null) {
    const ref = cloudNoteRef(note);
    registerNoteRef(ref);
    const isE2ee = Boolean(note?.e2ee || isClientE2eeNote(note?.ciphertext || note?.content));
    if (isE2ee) e2eeNoteIds.add(ref.id);
    else e2eeNoteIds.delete(ref.id);
    if (note?.locked && !isE2ee) serverLockedIds.add(ref.id);
    else serverLockedIds.delete(ref.id);
    const locked = decryptedOverride !== null ? false : Boolean(note?.locked);
    const unlocked = decryptedOverride !== null ? true : Boolean(note?.unlocked);
    const readable = decryptedOverride !== null || !locked || unlocked;
    const rawContent = decryptedOverride !== null ? decryptedOverride : (readable ? (note?.content ?? '') : '');
    const frontmatter = readable ? parseFrontmatter(rawContent) : { title: '', category: '', tags: [], pinned: false };
    return {
      ref,
      content: rawContent,
      info: {
        path: ref.path,
        name: ref.name,
        color: note?.color ?? null,
        modified: note?.updatedAt ?? null,
        created: note?.createdAt ?? null,
        metadata: {
          title: frontmatter.title || null,
          date: note?.date ?? null,
          category: frontmatter.category || null,
          tags: frontmatter.tags,
          pinned: Boolean(frontmatter.pinned),
          favorite: Boolean(note?.favorite),
        },
        properties: Array.isArray(note?.properties) ? note.properties : [],
        locked,
        unlocked,
        ...(isE2ee ? { e2ee: true, ciphertext: note?.ciphertext || '' } : {}),
        ...(Array.isArray(note?.sharedWith) && note.sharedWith.length > 0 ? { sharedWith: note.sharedWith } : {}),
        openCommentsCount: Number(note?.openCommentsCount || 0),
      },
    };
  }

  function overlayPendingWrite(snapshot, pending) {
    if (!snapshot || !pending) return snapshot;
    const rawContent = String(pending.content ?? '');
    const fm = parseFrontmatter(rawContent);
    const modified = new Date(pending.updatedAt || Date.now()).toISOString();
    return {
      ...snapshot,
      content: rawContent,
      ref: {
        ...snapshot.ref,
        ...(fm.title ? { name: fm.title } : {}),
        ...(fm.tags.length > 0 ? { tags: fm.tags } : {}),
        modified,
        ...(pending.op === 'create' ? { offlineDraft: true } : {}),
      },
      info: {
        ...snapshot.info,
        modified,
        metadata: {
          ...(snapshot.info?.metadata || {}),
          title: fm.title || snapshot.info?.metadata?.title || null,
          category: fm.category || snapshot.info?.metadata?.category || null,
          tags: fm.tags.length > 0 ? fm.tags : (snapshot.info?.metadata?.tags || []),
          pinned: Boolean(fm.pinned ?? snapshot.info?.metadata?.pinned),
        },
      },
    };
  }

  async function readOfflineNoteSnapshot(id) {
    if (!userId) return null;
    const [cached, pending] = await Promise.all([
      getCachedNote(userId, id),
      getPendingOfflineWrite(userId, id),
    ]);
    if (pending && isClientE2eeNote(pending.content)) {
      e2eeNoteIds.add(id);
      const pass = getActiveE2eePassphrase();
      const baseRef = cached?.ref || deriveRefFromSnapshot(id, { content: '', info: { locked: true, e2ee: true } }, {
        portablePath: pending.portablePath || `${id}.md`,
        offlineDraft: pending.op === 'create',
        modified: new Date(pending.updatedAt || Date.now()).toISOString(),
      });
      if (pass) {
        try {
          const decrypted = await decryptE2eeNote(pending.content, pass);
          const fm = parseFrontmatter(decrypted);
          return {
            ref: { ...baseRef, name: fm.title || baseRef.name, locked: true, e2ee: true, unlocked: true, ...(pending.op === 'create' ? { offlineDraft: true } : {}) },
            content: decrypted,
            info: {
              path: baseRef.path,
              name: fm.title || baseRef.name,
              color: null,
              modified: new Date(pending.updatedAt || Date.now()).toISOString(),
              created: baseRef.createdAt || baseRef.modified,
              metadata: { title: fm.title || null, date: null, category: fm.category || null, tags: fm.tags, pinned: Boolean(fm.pinned), favorite: false },
              properties: [],
              locked: true,
              unlocked: true,
              e2ee: true,
              openCommentsCount: 0,
            },
          };
        } catch {
          // Leave locked when passphrase doesn't match
        }
      }
      return {
        ref: { ...baseRef, locked: true, e2ee: true, unlocked: false, ...(pending.op === 'create' ? { offlineDraft: true } : {}) },
        content: '',
        info: {
          path: baseRef.path,
          name: baseRef.name,
          color: null,
          modified: new Date(pending.updatedAt || Date.now()).toISOString(),
          created: baseRef.createdAt || baseRef.modified,
          metadata: { title: null, date: null, category: null, tags: [], pinned: false, favorite: false },
          properties: [],
          locked: true,
          unlocked: false,
          e2ee: true,
          openCommentsCount: 0,
        },
      };
    }
    if (cached) {
      if (pending?.op === 'update') ownQueuedWrites.set(id, pending.updatedAt);
      return overlayPendingWrite(cached, pending);
    }
    if (pending?.op === 'create') {
      const ref = deriveRefFromSnapshot(id, { content: pending.content }, {
        portablePath: pending.portablePath,
        offlineDraft: true,
        modified: new Date(pending.updatedAt || Date.now()).toISOString(),
      });
      const fm = parseFrontmatter(String(pending.content ?? ''));
      return {
        ref,
        content: String(pending.content ?? ''),
        info: {
          path: ref.path,
          name: ref.name,
          color: null,
          modified: ref.modified,
          created: ref.createdAt,
          metadata: { title: fm.title || null, date: null, category: fm.category || null, tags: fm.tags, pinned: Boolean(fm.pinned), favorite: false },
          properties: [],
          locked: false,
          unlocked: false,
          openCommentsCount: 0,
        },
      };
    }
    return null;
  }

  async function readNoteById(id) {
    const cacheStamp = getCacheEpoch();
    if (userId) {
      const isDraft = await hasPendingOfflineCreate(userId, id);
      if (isDraft) {
        const draftSnap = await readOfflineNoteSnapshot(id);
        if (draftSnap) {
          registerNoteRef(draftSnap.ref);
          return draftSnap;
        }
      }
      if (isBrowserOffline()) {
        const offlineSnap = await readOfflineNoteSnapshot(id);
        if (offlineSnap) {
          setCloudOffline(true);
          if (offlineSnap.ref) registerNoteRef(offlineSnap.ref);
          return offlineSnap;
        }
      }
    }
    try {
      const data = await get(`/api/cloud/notes/${encodeURIComponent(id)}`, undefined, { ...SAME_ORIGIN, retries: 2 });
      setCloudOffline(false);
      const note = data?.note;
      let decrypted = null;
      if (note?.e2ee && note?.ciphertext) {
        const pass = getActiveE2eePassphrase();
        if (pass) {
          try { decrypted = await decryptE2eeNote(note.ciphertext, pass); } catch { /* leave locked */ }
        }
      }
      const snapshot = snapshotOf(note, decrypted);
      if (userId && !note?.e2ee && !snapshot.info.locked) void cacheNote(userId, id, snapshot, cacheStamp);
      else if (userId && (note?.e2ee || snapshot.info.locked)) void removeCachedNote(userId, id);
      if (userId) {
        const pending = await getPendingOfflineWrite(userId, id);
        if (pending && pending.op === 'update' && pending.baseVersion === snapshot.ref.version) {
          ownQueuedWrites.set(id, pending.updatedAt);
          return overlayPendingWrite(snapshot, pending);
        }
      }
      return snapshot;
    } catch (err) {
      if (userId && isOfflineNetworkError(err)) {
        const offlineSnap = await readOfflineNoteSnapshot(id);
        if (offlineSnap) {
          setCloudOffline(true);
          if (offlineSnap.ref) registerNoteRef(offlineSnap.ref);
          return offlineSnap;
        }
      }
      throw err;
    }
  }

  async function readOfflineList(listOpts, cacheKey) {
    if (!userId) return null;
    const dynamic = await listCachedNotesFallback(userId, listOpts);
    if (dynamic) {
      for (const ref of dynamic.notes || []) registerNoteRef(ref);
      return dynamic;
    }
    const cached = await getCachedNoteList(userId, cacheKey);
    if (cached) {
      for (const ref of cached.notes || []) registerNoteRef(ref);
      return cached;
    }
    return null;
  }

  async function mergePendingDraftsIntoList(payload, { offset = 0, folder = '', direct = false, tag = '', favorite = false } = {}) {
    if (!userId || offset > 0 || favorite) return payload;
    const drafts = await listPendingOfflineCreates(userId);
    if (!drafts.length) return payload;
    const existingIds = new Set((payload.notes || []).map((n) => n?.id));
    const draftRefs = [];
    for (const draft of drafts) {
      if (existingIds.has(draft.localId)) continue;
      const ref = deriveRefFromSnapshot(draft.localId, { content: draft.content }, {
        portablePath: draft.portablePath,
        offlineDraft: true,
        modified: new Date(draft.updatedAt || Date.now()).toISOString(),
      });
      if (tag && !ref.tags.map((t) => String(t).toLowerCase()).includes(String(tag).toLowerCase())) continue;
      if (folder || direct) {
        const cleanFolder = String(folder || '').replace(/^notes\/?/, '').replace(/^\/+|\/+$/g, '');
        const dir = ref.portablePath.includes('/') ? ref.portablePath.slice(0, ref.portablePath.lastIndexOf('/')) : '';
        if (direct ? dir !== cleanFolder : (cleanFolder && dir !== cleanFolder && !dir.startsWith(`${cleanFolder}/`))) continue;
      }
      registerNoteRef(ref);
      draftRefs.push(ref);
    }
    if (!draftRefs.length) return payload;
    return {
      ...payload,
      notes: [...draftRefs, ...(payload.notes || [])],
      total: Number(payload.total || 0) + draftRefs.length,
    };
  }

  async function listNotes({ limit, offset = 0, sort, tag, favorite, folder, direct } = {}) {
    requireCapability('notes.list');
    return call(async () => {
      const query = { limit, offset };
      // Only forward sort/tag/favorite/folder/direct when full parity tags.list is granted;
      // the minimal 4-capability slice keeps exact limit/offset requests.
      if (granted.has('tags.list')) {
        const cloudSort = sort === 'modified' ? 'recent' : sort;
        if (cloudSort && cloudSort !== 'recent') query.sort = cloudSort;
        if (tag) query.tag = tag;
        if (favorite) query.favorite = '1';
        if (folder) query.folder = folder;
        if (direct) query.direct = '1';
      }
      const listOpts = { limit, offset, sort, tag, favorite, folder, direct };
      const cacheKey = JSON.stringify(query);
      const cacheStamp = getCacheEpoch();
      if (userId && isBrowserOffline()) {
        const offline = await readOfflineList(listOpts, cacheKey);
        if (offline) { setCloudOffline(true); return offline; }
      }
      try {
        const data = await get('/api/cloud/notes', query, { ...SAME_ORIGIN, retries: 2 });
        setCloudOffline(false);
        const pendingDeletes = userId ? await listPendingOfflineDeletes(userId) : new Set();
        const notes = (Array.isArray(data?.notes) ? data.notes : [])
          .filter((dto) => !pendingDeletes.has(dto?.id))
          .map((dto) => {
            const ref = cloudNoteRef(dto);
            registerNoteRef(ref);
            return ref;
          });
        const removedCount = (Array.isArray(data?.notes) ? data.notes.length : 0) - notes.length;
        const payload = { notes, total: Math.max(0, (Number(data?.total) || 0) - removedCount), hasMore: Boolean(data?.hasMore) };
        if (userId) void cacheNoteList(userId, cacheKey, payload, cacheStamp);
        return mergePendingDraftsIntoList(payload, { offset, folder, direct, tag, favorite });
      } catch (err) {
        if (userId && isOfflineNetworkError(err)) {
          const offline = await readOfflineList(listOpts, cacheKey);
          if (offline) { setCloudOffline(true); return offline; }
        }
        throw err;
      }
    });
  }

  async function openRoute(routeKey) {
    requireCapability('notes.read');
    const id = requireCloudNoteId(routeKey);
    const snapshot = await call(() => readNoteById(id));
    return { ref: snapshot.ref, snapshot };
  }

  async function readNote(ref) {
    requireCapability('notes.read');
    const id = requireCloudNoteId(ref);
    return call(() => readNoteById(id));
  }

  async function createNote({ title, category = '', tags = [], content = '', openIfExists = false } = {}) {
    requireCapability('notes.create');
    const cleanTitle = String(title ?? '').trim();
    const body = upsertFrontmatter(content, { title: cleanTitle, category, tags, pinned: false });
    const portablePath = category ? `${category}/${cleanTitle}.md` : `${cleanTitle}.md`;
    if (openIfExists) {
      return call(async () => {
        const pass = getActiveE2eePassphrase();
        const autoEnc = Boolean(getStore(e2eeSession)?.autoEncrypt && pass);
        if (autoEnc && !isClientE2eeNote(body)) {
          const encryptedBody = await encryptE2eeNote(body, pass);
          if (userId && isBrowserOffline()) {
            return queueOfflineNoteCreate({ portablePath, content: encryptedBody, e2ee: true });
          }
          try {
            const data = await post('/api/cloud/notes', { path: portablePath, content: encryptedBody }, withClientHeader());
            setCloudOffline(false);
            const ref = cloudNoteRef(data?.note);
            e2eeNoteIds.add(ref.id);
            registerNoteRef(ref);
            return ref;
          } catch (err) {
            if (userId && isOfflineNetworkError(err)) {
              return queueOfflineNoteCreate({ portablePath, content: encryptedBody, e2ee: true });
            }
            if (!(err instanceof ApiError && err.status === 409)) throw err;
            const resolved = await get('/api/cloud/notes/resolve-link', { name: portablePath }, SAME_ORIGIN);
            if (resolved?.found && resolved?.id) {
              const existing = await get(`/api/cloud/notes/${encodeURIComponent(resolved.id)}`, undefined, SAME_ORIGIN);
              const ref = cloudNoteRef(existing?.note);
              registerNoteRef(ref);
              return ref;
            }
            throw err;
          }
        }
        try {
          const data = await post('/api/cloud/notes', { title: cleanTitle, category, tags, content, openIfExists: true }, withClientHeader());
          setCloudOffline(false);
          const ref = cloudNoteRef(data?.note);
          registerNoteRef(ref);
          if (userId && data?.note && !data.note.e2ee && !data.note.locked) {
            void cacheNote(userId, ref.id, snapshotOf(data.note));
          }
          return ref;
        } catch (err) {
          if (userId && isOfflineNetworkError(err)) {
            return queueOfflineNoteCreate({ portablePath, content: body });
          }
          throw err;
        }
      });
    }
    return createNoteAt({ portablePath, content: body });
  }

  async function queueOfflineNoteCreate({ portablePath, content, e2ee = false }) {
    const localId = makeLocalDraftId();
    const nowIso = new Date().toISOString();
    const cleanContent = String(content ?? '');
    const isE2ee = Boolean(e2ee || isClientE2eeNote(cleanContent));
    const fm = isE2ee ? { title: '', category: '', tags: [], pinned: false } : parseFrontmatter(cleanContent);
    const entry = await enqueueOfflineCreate(userId, { localId, portablePath, content: cleanContent, e2ee: isE2ee });
    const ref = deriveRefFromSnapshot(localId, {
      content: isE2ee ? '' : cleanContent,
      info: isE2ee ? { locked: true, e2ee: true } : undefined,
    }, {
      portablePath: entry?.portablePath || portablePath,
      offlineDraft: true,
      modified: nowIso,
    });
    if (isE2ee) {
      e2eeNoteIds.add(localId);
      ref.locked = true;
      ref.e2ee = true;
      ref.excerpt = '';
    } else {
      const snapshot = {
        ref,
        content: cleanContent,
        info: {
          path: ref.path,
          name: ref.name,
          color: null,
          modified: nowIso,
          created: nowIso,
          metadata: { title: fm.title || null, date: null, category: fm.category || null, tags: fm.tags, pinned: Boolean(fm.pinned), favorite: false },
          properties: [],
          locked: false,
          unlocked: false,
          openCommentsCount: 0,
        },
      };
      await cacheNote(userId, localId, snapshot);
    }
    registerNoteRef(ref);
    setCloudOffline(true);
    return { ...ref, offlineQueued: true, offlineDraft: true };
  }

  async function createNoteAt({ portablePath, content, allowOfflineQueue = true, idempotencyKey = '' } = {}) {
    requireCapability('notes.create');
    return call(async () => {
      const pass = getActiveE2eePassphrase();
      const autoEnc = Boolean(getStore(e2eeSession)?.autoEncrypt && pass);
      const wireContent = autoEnc && !isClientE2eeNote(content)
        ? await encryptE2eeNote(content, pass)
        : content;
      const isE2ee = Boolean(autoEnc || isClientE2eeNote(wireContent));
      if (allowOfflineQueue && userId && isBrowserOffline()) {
        return queueOfflineNoteCreate({ portablePath, content: wireContent, e2ee: isE2ee });
      }
      const reqOptions = idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {};
      try {
        const data = await post('/api/cloud/notes', { path: portablePath, content: wireContent }, withClientHeader(reqOptions));
        setCloudOffline(false);
        const ref = cloudNoteRef(data?.note);
        if (isE2ee) {
          e2eeNoteIds.add(ref.id);
          ref.e2ee = true;
        }
        registerNoteRef(ref);
        if (userId && data?.note && !isE2ee && !data.note.e2ee && !data.note.locked) {
          void cacheNote(userId, ref.id, snapshotOf(data.note));
        }
        return ref;
      } catch (err) {
        if (allowOfflineQueue && userId && isOfflineNetworkError(err)) {
          return queueOfflineNoteCreate({ portablePath, content: wireContent, e2ee: isE2ee });
        }
        throw err;
      }
    });
  }

  async function updateNote(ref, { content, baseVersion, keepalive = false, allowOfflineQueue = true } = {}) {
    requireCapability('notes.update');
    const id = requireCloudNoteId(ref);
    if (baseVersion === null || baseVersion === undefined || baseVersion === '') {
      if (!(allowOfflineQueue && userId && (await hasPendingOfflineCreate(userId, id)))) {
        throw baseVersionRequired();
      }
    }
    return call(async () => {
      if (allowOfflineQueue && userId && (await hasPendingOfflineCreate(userId, id))) {
        const pendingCreate = await getPendingOfflineWrite(userId, id);
        const isE2eeDraft = Boolean(e2eeNoteIds.has(id) || pendingCreate?.e2ee || isClientE2eeNote(pendingCreate?.content));
        const passDraft = getActiveE2eePassphrase();
        if (isE2eeDraft && !isClientE2eeNote(content) && !passDraft) {
          const err = new Error('Unlock E2EE passphrase before saving');
          err.code = 'passphrase_required';
          err.status = 423;
          throw err;
        }
        const draftWireContent = isE2eeDraft && passDraft && !isClientE2eeNote(content)
          ? await encryptE2eeNote(content, passDraft)
          : content;
        const nowIso = new Date().toISOString();
        await enqueueOfflineWrite(userId, { noteId: id, content: draftWireContent, baseVersion: baseVersion || '' });
        if (!isE2eeDraft && !isClientE2eeNote(draftWireContent)) {
          const existingSnap = await readOfflineNoteSnapshot(id);
          if (existingSnap) {
            await cacheNote(userId, id, overlayPendingWrite(existingSnap, { op: 'create', content: draftWireContent, updatedAt: Date.now() }));
          }
        } else {
          await removeCachedNote(userId, id);
        }
        const nextRef = typeof ref === 'object'
          ? { ...ref, version: baseVersion || ref.version || '', modified: nowIso, offlineDraft: true }
          : { id, version: baseVersion || '', modified: nowIso, offlineDraft: true };
        return { ref: nextRef, version: nextRef.version, modified: nowIso, offlineQueued: true };
      }

      const pass = getActiveE2eePassphrase();
      if (e2eeNoteIds.has(id) && !isClientE2eeNote(content) && !pass) {
        const err = new Error('Unlock E2EE passphrase before saving');
        err.code = 'passphrase_required';
        err.status = 423;
        throw err;
      }
      const shouldEncrypt = e2eeNoteIds.has(id) && pass && !isClientE2eeNote(content);
      const wireContent = shouldEncrypt ? await encryptE2eeNote(content, pass) : content;
      const cacheStamp = getCacheEpoch();
      const queueLocally = async () => {
        setCloudOffline(true);
        if (serverLockedIds.has(id) && !isClientE2eeNote(wireContent)) {
          const err = new Error('A locked note cannot be saved offline');
          err.code = 'locked_offline';
          err.body = { code: 'locked_offline' };
          err.status = 0;
          throw err;
        }
        const nowIso = new Date().toISOString();
        const cached = await getCachedNote(userId, id);
        const queued = await enqueueOfflineWrite(userId, {
          noteId: id,
          content: wireContent,
          baseVersion,
          path: (typeof ref === 'object' && (ref.portablePath || ref.path)) || cached?.ref?.portablePath || '',
          title: (typeof ref === 'object' && ref.name) || cached?.ref?.name || '',
        });
        if (queued) ownQueuedWrites.set(id, queued.updatedAt);
        if (!shouldEncrypt && !e2eeNoteIds.has(id) && cached && !cached.info?.locked && !cached.info?.e2ee) {
          await cacheNote(userId, id, overlayPendingWrite(cached, { op: 'update', content, baseVersion, updatedAt: Date.now() }));
        }
        const nextRef = typeof ref === 'object'
          ? { ...ref, version: baseVersion, modified: nowIso }
          : { id, version: baseVersion, modified: nowIso };
        return { ref: nextRef, version: baseVersion, modified: nowIso, offlineQueued: true };
      };

      if (allowOfflineQueue && userId && isBrowserOffline()) {
        return queueLocally();
      }
      try {
        const data = await put(
          `/api/cloud/notes/${encodeURIComponent(id)}`,
          { content: wireContent, baseVersion },
          withClientHeader(keepalive ? { keepalive: true } : {}),
        );
        setCloudOffline(false);
        const note = data?.note;
        const nextRef = cloudNoteRef(note);
        registerNoteRef(nextRef);
        if (userId && allowOfflineQueue && ownQueuedWrites.has(id)) {
          await withdrawOfflineWrite(userId, id, ownQueuedWrites.get(id));
          ownQueuedWrites.delete(id);
        }
        if (userId && note && !note.e2ee && !note.locked && !shouldEncrypt) {
          void cacheNote(userId, id, snapshotOf(note), cacheStamp);
        } else if (userId && note && (note.e2ee || note.locked || shouldEncrypt)) {
          void removeCachedNote(userId, id);
        }
        return { ref: nextRef, version: note?.version ?? null, modified: note?.updatedAt ?? null };
      } catch (err) {
        if (allowOfflineQueue && userId && isOfflineNetworkError(err)) {
          return queueLocally();
        }
        throw err;
      }
    });
  }

  async function deleteNote(refOrPath, { permanent = false, allowOfflineQueue = true } = {}) {
    const id = requireResolvedId(refOrPath);
    const queueDel = async () => {
      await enqueueOfflineDelete(userId, { noteId: id, permanent });
      evictNoteRef(id);
      if (typeof refOrPath === 'string') evictNoteRef(refOrPath);
      else if (refOrPath?.path) evictNoteRef(refOrPath.path);
      setCloudOffline(true);
      return { ok: true, id, permanent: Boolean(permanent), offlineQueued: true };
    };
    return call(async () => {
      if (allowOfflineQueue && userId && (isBrowserOffline() || (await hasPendingOfflineCreate(userId, id)))) {
        return queueDel();
      }
      try {
        const query = permanent ? '?permanent=1' : '';
        const res = await del(`/api/cloud/notes/${encodeURIComponent(id)}${query}`, withClientHeader());
        setCloudOffline(false);
        evictNoteRef(id);
        if (userId) void removeCachedNote(userId, id);
        return res;
      } catch (err) {
        if (allowOfflineQueue && userId && isOfflineNetworkError(err)) {
          return queueDel();
        }
        throw err;
      }
    });
  }

  async function renameNote(refOrPath, newName, { allowOfflineQueue = true } = {}) {
    requireCapability('notes.rename');
    const id = requireResolvedId(refOrPath);
    const oldPath = typeof refOrPath === 'string' ? (idToPath.get(id) || refOrPath) : String(refOrPath?.path || idToPath.get(id) || '');
    const queueRen = async () => {
      const entry = await enqueueOfflineRename(userId, { noteId: id, newName, oldPath });
      const nextDisplayPath = entry?.nextDisplayPath || `notes/${entry?.nextPortablePath || oldPath.replace(/^notes\/?/, '')}`;
      evictNoteRef(oldPath);
      registerNoteRef({ id, path: nextDisplayPath });
      setCloudOffline(true);
      return {
        id,
        path: nextDisplayPath,
        oldPath,
        newPath: nextDisplayPath,
        updated_links: 0,
        offlineQueued: true,
      };
    };
    return call(async () => {
      if (allowOfflineQueue && userId && (isBrowserOffline() || (await hasPendingOfflineCreate(userId, id)))) {
        return queueRen();
      }
      try {
        const res = await post(`/api/cloud/notes/${encodeURIComponent(id)}/rename`, { newName }, withClientHeader());
        setCloudOffline(false);
        const nextPath = res?.note?.path ? `notes/${res.note.path}` : oldPath;
        if (res?.note?.id && res?.note?.path) {
          evictNoteRef(oldPath);
          registerNoteRef({ id: res.note.id, path: res.note.path });
        }
        return {
          ...res,
          id: res?.note?.id ?? id,
          path: nextPath,
          oldPath,
          newPath: nextPath,
          updated_links: res?.updatedLinks ?? 0,
        };
      } catch (err) {
        if (allowOfflineQueue && userId && isOfflineNetworkError(err)) {
          return queueRen();
        }
        throw err;
      }
    });
  }

  async function moveNote(refOrPath, targetPath, { allowOfflineQueue = true } = {}) {
    requireCapability('notes.move');
    const id = requireResolvedId(refOrPath);
    const oldPath = typeof refOrPath === 'string' ? (idToPath.get(id) || refOrPath) : String(refOrPath?.path || idToPath.get(id) || '');
    const queueMv = async () => {
      const entry = await enqueueOfflineMove(userId, { noteId: id, target: targetPath, oldPath });
      const nextDisplayPath = entry?.nextDisplayPath || `notes/${entry?.nextPortablePath || oldPath.replace(/^notes\/?/, '')}`;
      evictNoteRef(oldPath);
      registerNoteRef({ id, path: nextDisplayPath });
      setCloudOffline(true);
      return {
        id,
        path: nextDisplayPath,
        oldPath,
        newPath: nextDisplayPath,
        updated_links: 0,
        offlineQueued: true,
      };
    };
    return call(async () => {
      if (allowOfflineQueue && userId && (isBrowserOffline() || (await hasPendingOfflineCreate(userId, id)))) {
        return queueMv();
      }
      try {
        const res = await post(`/api/cloud/notes/${encodeURIComponent(id)}/move`, { target: targetPath }, withClientHeader());
        setCloudOffline(false);
        const nextPath = res?.note?.path ? `notes/${res.note.path}` : oldPath;
        if (res?.note?.id && res?.note?.path) {
          evictNoteRef(oldPath);
          registerNoteRef({ id: res.note.id, path: res.note.path });
        }
        return {
          ...res,
          id: res?.note?.id ?? id,
          path: nextPath,
          oldPath,
          newPath: nextPath,
          updated_links: res?.updatedLinks ?? 0,
        };
      } catch (err) {
        if (allowOfflineQueue && userId && isOfflineNetworkError(err)) {
          return queueMv();
        }
        throw err;
      }
    });
  }

  async function uploadNoteAttachment(refOrPath, file, name = file?.name, { allowOfflineQueue = true } = {}) {
    requireCapability('attachments');
    const id = requireResolvedId(refOrPath);
    const attName = String(name || file?.name || `file-${Date.now()}`);
    const queueAtt = async () => {
      const notePath = typeof refOrPath === 'string'
        ? (idToPath.get(id) || refOrPath)
        : String(refOrPath?.path || idToPath.get(id) || '');
      const cleanNote = notePath.replace(/^notes\/?/, '');
      const dirIdx = cleanNote.lastIndexOf('/');
      const dir = dirIdx === -1 ? '' : cleanNote.slice(0, dirIdx);
      const attLocalId = makeLocalDraftId();
      // The server renames a taken name, and the text already points at this one: a unique name needs no renaming.
      const queuedName = attName.replace(/(\.[^.]+(?:\.e2ee)?)?$/i, (ext) => `-${attLocalId.slice(0, 8)}${ext}`);
      const relativePath = `_attachments/${queuedName}`;
      const displayPath = dir ? `notes/${dir}/${relativePath}` : `notes/${relativePath}`;
      await enqueueOfflineAttachment(userId, {
        attLocalId,
        noteId: id,
        name: queuedName,
        mime: file?.type || 'application/octet-stream',
        blob: file,
        displayPath,
        relativePath,
      });
      setCloudOffline(true);
      return {
        id: attLocalId,
        path: displayPath,
        relativePath,
        name: queuedName,
        size: Number(file?.size || 0),
        mime: file?.type || 'application/octet-stream',
        url: `/api/cloud/attachments/raw?path=${encodeURIComponent(displayPath)}`,
        offlineQueued: true,
      };
    };
    return call(async () => {
      if (allowOfflineQueue && userId && (isBrowserOffline() || (await hasPendingOfflineCreate(userId, id)))) {
        return queueAtt();
      }
      const form = new FormData();
      if (attName) form.append('name', attName);
      form.append('file', file, attName);
      let response;
      try {
        response = await cloudFetchRaw(`/api/cloud/attachments?noteId=${encodeURIComponent(id)}`, {
          method: 'POST',
          body: form,
        });
      } catch (err) {
        if (allowOfflineQueue && userId) return queueAtt();
        throw err;
      }
      if (allowOfflineQueue && userId && (response.status === 502 || response.status === 503 || response.status === 504)) {
        return queueAtt();
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new ApiError(response.status, data, data.detail || `HTTP ${response.status}`);
      setCloudOffline(false);
      return data;
    });
  }

  function untrackE2eeNote(id) {
    if (id) e2eeNoteIds.delete(String(id));
  }

  function requireResolvedId(refOrPath) {
    const id = resolveNoteId(refOrPath);
    if (!id) throw noteRefRequired();
    return id;
  }

  return {
    listNotes,
    openRoute,
    readNote,
    createNote,
    createNoteAt,
    updateNote,
    deleteNote,
    renameNote,
    moveNote,
    uploadNoteAttachment,
    registerNoteRef,
    evictNoteRef,
    untrackE2eeNote,
    resolveNoteId,
    requireResolvedId,
    requireCapability,
    cloudGet,
    cloudPost,
    cloudPut,
    cloudPatch,
    cloudDel,
    cloudFetchRaw,
  };
}
