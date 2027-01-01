import { ApiError, del, get, patch, post, put } from '../api/client.js';
import { parseFrontmatter, upsertFrontmatter } from '../frontmatter.js';
import { get as getStore } from 'svelte/store';
import { decryptE2eeNote, e2eeSession, encryptE2eeNote, getActiveE2eePassphrase, isClientE2eeNote } from '../cloud/e2ee.js';
import {
  cacheNote,
  cacheNoteList,
  cacheTree,
  enqueueOfflineWrite,
  getCacheEpoch,
  getCachedNote,
  getCachedNoteList,
  getCachedTree,
  removeCachedNote,
  setCloudOffline,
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

function withClientHeader(options = {}) {
  const headers = { ...(options.headers || {}), 'X-Monos-Client-Id': CLOUD_CLIENT_ID };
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
    const cacheKey = isTree ? `${path}?${JSON.stringify(params || {})}` : '';
    const cacheStamp = getCacheEpoch();
    return call(async () => {
      try {
        const data = await get(path, params, { ...SAME_ORIGIN, retries: 2, ...options });
        setCloudOffline(false);
        if (isTree && userId) void cacheTree(userId, cacheKey, data, cacheStamp);
        return data;
      } catch (err) {
        if (isTree && userId && err instanceof ApiError && err.status === 0) {
          const cached = await getCachedTree(userId, cacheKey);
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

  function snapshotOf(note, decryptedOverride = null) {
    const ref = cloudNoteRef(note);
    registerNoteRef(ref);
    const isE2ee = Boolean(note?.e2ee || isClientE2eeNote(note?.ciphertext || note?.content));
    if (isE2ee) e2eeNoteIds.add(ref.id);
    else e2eeNoteIds.delete(ref.id);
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

  async function readNoteById(id) {
    const cacheStamp = getCacheEpoch();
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
      return snapshot;
    } catch (err) {
      if (userId && err instanceof ApiError && err.status === 0) {
        const cached = await getCachedNote(userId, id);
        if (cached) {
          setCloudOffline(true);
          if (cached.ref) registerNoteRef(cached.ref);
          return cached;
        }
      }
      throw err;
    }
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
      const cacheKey = JSON.stringify(query);
      const cacheStamp = getCacheEpoch();
      try {
        const data = await get('/api/cloud/notes', query, { ...SAME_ORIGIN, retries: 2 });
        setCloudOffline(false);
        const notes = (Array.isArray(data?.notes) ? data.notes : []).map((dto) => {
          const ref = cloudNoteRef(dto);
          registerNoteRef(ref);
          return ref;
        });
        const payload = { notes, total: Number(data?.total) || 0, hasMore: Boolean(data?.hasMore) };
        if (userId) void cacheNoteList(userId, cacheKey, payload, cacheStamp);
        return payload;
      } catch (err) {
        if (userId && err instanceof ApiError && err.status === 0) {
          const cached = await getCachedNoteList(userId, cacheKey);
          if (cached) {
            setCloudOffline(true);
            for (const ref of cached.notes || []) registerNoteRef(ref);
            return cached;
          }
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
          try {
            const encryptedBody = await encryptE2eeNote(body, pass);
            const data = await post('/api/cloud/notes', { path: portablePath, content: encryptedBody }, withClientHeader());
            setCloudOffline(false);
            const ref = cloudNoteRef(data?.note);
            e2eeNoteIds.add(ref.id);
            registerNoteRef(ref);
            return ref;
          } catch (err) {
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
        const data = await post('/api/cloud/notes', { title: cleanTitle, category, tags, content, openIfExists: true }, withClientHeader());
        setCloudOffline(false);
        const ref = cloudNoteRef(data?.note);
        registerNoteRef(ref);
        return ref;
      });
    }
    return createNoteAt({ portablePath, content: body });
  }

  async function createNoteAt({ portablePath, content } = {}) {
    requireCapability('notes.create');
    return call(async () => {
      const pass = getActiveE2eePassphrase();
      const autoEnc = Boolean(getStore(e2eeSession)?.autoEncrypt && pass);
      const wireContent = autoEnc && !isClientE2eeNote(content)
        ? await encryptE2eeNote(content, pass)
        : content;
      const data = await post('/api/cloud/notes', { path: portablePath, content: wireContent }, withClientHeader());
      setCloudOffline(false);
      const ref = cloudNoteRef(data?.note);
      if (autoEnc) e2eeNoteIds.add(ref.id);
      registerNoteRef(ref);
      return ref;
    });
  }

  async function updateNote(ref, { content, baseVersion, keepalive = false, allowOfflineQueue = true } = {}) {
    requireCapability('notes.update');
    const id = requireCloudNoteId(ref);
    if (baseVersion === null || baseVersion === undefined || baseVersion === '') {
      throw baseVersionRequired();
    }
    return call(async () => {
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
        if (userId && note && !note.e2ee && !note.locked && !shouldEncrypt) {
          void cacheNote(userId, id, snapshotOf(note), cacheStamp);
        } else if (userId && note && (note.e2ee || note.locked || shouldEncrypt)) {
          void removeCachedNote(userId, id);
        }
        return { ref: nextRef, version: note?.version ?? null, modified: note?.updatedAt ?? null };
      } catch (err) {
        if (allowOfflineQueue && userId && !keepalive && err instanceof ApiError && err.status === 0 && typeof navigator !== 'undefined' && navigator.onLine === false) {
          setCloudOffline(true);
          const nowIso = new Date().toISOString();
          await enqueueOfflineWrite(userId, { noteId: id, content: wireContent, baseVersion });
          if (!shouldEncrypt && !e2eeNoteIds.has(id)) {
            const cached = await getCachedNote(userId, id);
            if (cached && !cached.info?.locked && !cached.info?.e2ee) {
              await cacheNote(userId, id, { ...cached, content, info: { ...cached.info, modified: nowIso } });
            }
          }
          const nextRef = typeof ref === 'object' ? { ...ref, version: baseVersion, modified: nowIso } : { id, version: baseVersion, modified: nowIso };
          return { ref: nextRef, version: baseVersion, modified: nowIso, offlineQueued: true };
        }
        throw err;
      }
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
