import { CloudError } from '../src/errors.js';
import { assertValidEpochMs } from '../src/auth/time.js';

function assertNow(now) {
  return assertValidEpochMs(now, 'invalid_epoch', 'now must be a nonnegative safe-integer epoch milliseconds');
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// Implements the extended VaultRepository contract in closure-owned memory.
// Every multi-step operation is synchronous with no intervening await so
// check-and-write invariants remain atomic within this instance.
export function createMemoryVaultRepository() {
  const vaultsById = new Map();
  const vaultIdByUserId = new Map();
  const notesByVaultId = new Map(); // vaultId -> Map<noteId, NoteRecord>
  const noteIdByPathByVaultId = new Map(); // vaultId -> Map<path, noteId>
  const versionsByNoteByVaultId = new Map(); // vaultId -> Map<noteId, Array<{ version, createdAt, summary }>>
  const trashedNotesByVaultId = new Map(); // vaultId -> Map<noteId, TrashedNoteRecord>
  const foldersByVaultId = new Map(); // vaultId -> Set<folderPath>
  const folderConfigsByVaultId = new Map(); // vaultId -> Map<path, { icon, color }>
  const attachmentsByVaultId = new Map(); // vaultId -> Map<attachmentId, AttachmentRecord>
  const attachmentIdByPathByVaultId = new Map(); // vaultId -> Map<path, attachmentId>
  const attachmentTrashByVaultId = new Map(); // vaultId -> Map<batchId, { batchId, deletedAt, items: [] }>
  const templatesByVaultId = new Map();
  const savedSearchesByVaultId = new Map();
  const preferencesByVaultId = new Map();
  const colorsByVaultId = new Map(); // vaultId -> Map<noteId, string|null>
  const lastOpenedByVaultId = new Map(); // vaultId -> Map<noteId, number|null>
  const lockSessions = new Map(); // `${sessionKey}:${vaultId}:${noteId}` -> { userId, sessionKey, vaultId, noteId, lockSession }
  const appKv = new Map();
  const vaultKvByVaultId = new Map();
  const pushSubs = new Map(); // endpoint -> sub
  const sentReminders = new Set();
  const noteSharesByToken = new Map();
  const noteSharesByNoteId = new Map();
  const folderShares = new Map();
  const noteUserShares = new Map();
  const notificationsById = new Map();
  const noteCommentsById = new Map();
  const folderPublicSharesByToken = new Map();
  const folderPublicSharesByKey = new Map(); // `${vaultId}:${folderPath}` -> token
  const inboundEmailByUser = new Map();
  const attachmentTextByKey = new Map();

  function mapOf(outer, key) {
    let inner = outer.get(key);
    if (!inner) { inner = new Map(); outer.set(key, inner); }
    return inner;
  }

  function setOf(outer, key) {
    let inner = outer.get(key);
    if (!inner) { inner = new Set(); outer.set(key, inner); }
    return inner;
  }

  function ensureParentFolders(vaultId, notePath) {
    const parts = notePath.split('/');
    if (parts.length <= 1) return;
    const folders = setOf(foldersByVaultId, vaultId);
    for (let i = 1; i < parts.length; i += 1) {
      folders.add(parts.slice(0, i).join('/'));
    }
  }

  function recordVersion(vaultId, noteId, version, createdAt, summary = '') {
    const noteVersions = mapOf(versionsByNoteByVaultId, vaultId);
    let list = noteVersions.get(noteId);
    if (!list) { list = []; noteVersions.set(noteId, list); }
    list.unshift({ version, createdAt, summary });
    if (list.length > 200) {
      const pruned = list.slice(200).map((item) => item.version);
      list.length = 200;
      return pruned;
    }
    return [];
  }

  return {
    isMemoryAdapter: true,

    ensureVault({ userId, vaultId }) {
      const existingVaultId = vaultIdByUserId.get(userId);
      if (existingVaultId !== undefined) return { ...vaultsById.get(existingVaultId) };
      if (vaultsById.has(vaultId)) {
        throw new CloudError(409, 'vault_id_conflict', 'Vault id already belongs to another user');
      }
      const vault = { id: vaultId, userId };
      vaultsById.set(vaultId, vault);
      vaultIdByUserId.set(userId, vaultId);
      return { ...vault };
    },

    listNotes({ vaultId, limit, offset }) {
      const notes = notesByVaultId.get(vaultId);
      const all = notes ? [...notes.values()] : [];
      all.sort((a, b) => {
        if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      const total = all.length;
      return { notes: all.slice(offset, offset + limit).map((note) => ({ ...note })), total };
    },

    listAllNotes({ vaultId }) {
      const notes = notesByVaultId.get(vaultId);
      return notes ? [...notes.values()].map((note) => ({ ...note })) : [];
    },

    findNote({ vaultId, noteId }) {
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      return note ? { ...note } : null;
    },

    findNoteByPath({ vaultId, path }) {
      const noteId = noteIdByPathByVaultId.get(vaultId)?.get(path);
      if (noteId === undefined) return null;
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      return note ? { ...note } : null;
    },

    insertNote({ vaultId, noteId, path, currentVersion, now, summary = 'created' }) {
      assertNow(now);
      let notes = notesByVaultId.get(vaultId);
      let pathIndex = noteIdByPathByVaultId.get(vaultId);
      const existingNoteId = pathIndex?.get(path);
      if (existingNoteId !== undefined) {
        return { status: 'exists', note: { ...notes.get(existingNoteId) } };
      }
      if (notes?.has(noteId)) {
        throw new CloudError(409, 'note_id_conflict', 'Note id already exists in this vault');
      }
      if (!notes) {
        notes = new Map();
        pathIndex = new Map();
        notesByVaultId.set(vaultId, notes);
        noteIdByPathByVaultId.set(vaultId, pathIndex);
      }
      const note = { id: noteId, vaultId, path, currentVersion, createdAt: now, updatedAt: now };
      notes.set(noteId, note);
      pathIndex.set(path, noteId);
      ensureParentFolders(vaultId, path);
      recordVersion(vaultId, noteId, currentVersion, now, summary);
      return { status: 'created', note: { ...note } };
    },

    compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now, summary = 'edited' }) {
      assertNow(now);
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      if (!note) return { status: 'missing' };
      if (note.currentVersion !== baseVersion) {
        return { status: 'conflict', note: { ...note } };
      }
      note.currentVersion = nextVersion;
      note.updatedAt = now;
      const prunedVersions = recordVersion(vaultId, noteId, nextVersion, now, summary);
      return { status: 'updated', note: { ...note }, prunedVersions };
    },

    updateNotePath({ vaultId, noteId, newPath, now }) {
      assertNow(now);
      const notes = notesByVaultId.get(vaultId);
      const pathIndex = noteIdByPathByVaultId.get(vaultId);
      const note = notes?.get(noteId);
      if (!note) return { status: 'missing' };
      const takenId = pathIndex?.get(newPath);
      if (takenId !== undefined && takenId !== noteId) return { status: 'exists' };
      const oldPath = note.path;
      pathIndex.delete(oldPath);
      note.path = newPath;
      note.updatedAt = now;
      pathIndex.set(newPath, noteId);
      ensureParentFolders(vaultId, newPath);
      const configs = folderConfigsByVaultId.get(vaultId);
      if (configs?.has(oldPath)) {
        const cfg = configs.get(oldPath);
        configs.delete(oldPath);
        configs.set(newPath, cfg);
      }
      return { status: 'updated', note: { ...note }, oldPath };
    },

    setNoteColor({ vaultId, noteId, color }) {
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      if (!note) return null;
      const map = mapOf(colorsByVaultId, vaultId);
      if (color) map.set(noteId, color);
      else map.delete(noteId);
      return { ...note, color: color || null };
    },

    touchNote({ vaultId, noteId, now }) {
      assertNow(now);
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      if (!note) return null;
      mapOf(lastOpenedByVaultId, vaultId).set(noteId, now);
      return { ...note, lastOpened: now };
    },

    getNoteExtras({ vaultId, noteId }) {
      return {
        color: colorsByVaultId.get(vaultId)?.get(noteId) ?? null,
        lastOpened: lastOpenedByVaultId.get(vaultId)?.get(noteId) ?? null,
      };
    },

    listNoteVersions({ vaultId, noteId }) {
      const list = versionsByNoteByVaultId.get(vaultId)?.get(noteId);
      return list ? list.map((item) => ({ ...item })) : [];
    },

    trashNote({ vaultId, noteId, now }) {
      assertNow(now);
      const notes = notesByVaultId.get(vaultId);
      const pathIndex = noteIdByPathByVaultId.get(vaultId);
      const note = notes?.get(noteId);
      if (!note) return null;
      notes.delete(noteId);
      pathIndex.delete(note.path);
      const share = noteSharesByNoteId.get(noteId);
      if (share) { noteSharesByNoteId.delete(noteId); noteSharesByToken.delete(share.token); }
      const trashed = { ...note, originalPath: note.path, deletedAt: now };
      mapOf(trashedNotesByVaultId, vaultId).set(noteId, trashed);
      return { ...trashed };
    },

    listTrashedNotes({ vaultId, limit = 200 }) {
      const map = trashedNotesByVaultId.get(vaultId);
      if (!map) return [];
      return [...map.values()]
        .sort((a, b) => b.deletedAt - a.deletedAt || a.id.localeCompare(b.id))
        .slice(0, limit)
        .map((n) => ({ ...n }));
    },

    findTrashedNote({ vaultId, noteId }) {
      const item = trashedNotesByVaultId.get(vaultId)?.get(noteId);
      return item ? { ...item } : null;
    },

    restoreTrashedNote({ vaultId, noteId, targetPath, now }) {
      assertNow(now);
      const trashedMap = trashedNotesByVaultId.get(vaultId);
      const trashed = trashedMap?.get(noteId);
      if (!trashed) return { status: 'missing' };
      const notes = mapOf(notesByVaultId, vaultId);
      const pathIndex = mapOf(noteIdByPathByVaultId, vaultId);
      if (pathIndex.has(targetPath)) return { status: 'exists' };
      trashedMap.delete(noteId);
      const restored = {
        id: trashed.id,
        vaultId,
        path: targetPath,
        currentVersion: trashed.currentVersion,
        createdAt: trashed.createdAt,
        updatedAt: now,
        lastOpened: trashed.lastOpened ?? null,
        color: trashed.color ?? null,
      };
      notes.set(restored.id, restored);
      pathIndex.set(targetPath, restored.id);
      ensureParentFolders(vaultId, targetPath);
      return { status: 'restored', note: { ...restored } };
    },

    deleteNotePermanently({ vaultId, noteId }) {
      const notes = notesByVaultId.get(vaultId);
      const note = notes?.get(noteId);
      if (!note) return null;
      notes.delete(noteId);
      noteIdByPathByVaultId.get(vaultId)?.delete(note.path);
      const share = noteSharesByNoteId.get(noteId);
      if (share) { noteSharesByNoteId.delete(noteId); noteSharesByToken.delete(share.token); }
      for (const [sid, s] of [...noteUserShares.entries()]) {
        if (s.ownerVaultId === vaultId && s.noteId === noteId) noteUserShares.delete(sid);
      }
      for (const [cid, c] of [...noteCommentsById.entries()]) {
        if (c.vaultId === vaultId && c.noteId === noteId) noteCommentsById.delete(cid);
      }
      const versions = versionsByNoteByVaultId.get(vaultId)?.get(noteId) || [];
      versionsByNoteByVaultId.get(vaultId)?.delete(noteId);
      return { note: { ...note }, versions: versions.map((v) => v.version) };
    },

    deleteTrashedNotePermanently({ vaultId, noteId }) {
      const trashedMap = trashedNotesByVaultId.get(vaultId);
      const trashed = trashedMap?.get(noteId);
      if (!trashed) return null;
      trashedMap.delete(noteId);
      for (const [sid, s] of [...noteUserShares.entries()]) {
        if (s.ownerVaultId === vaultId && s.noteId === noteId) noteUserShares.delete(sid);
      }
      for (const [cid, c] of [...noteCommentsById.entries()]) {
        if (c.vaultId === vaultId && c.noteId === noteId) noteCommentsById.delete(cid);
      }
      const versions = versionsByNoteByVaultId.get(vaultId)?.get(noteId) || [];
      versionsByNoteByVaultId.get(vaultId)?.delete(noteId);
      return { note: { ...trashed }, versions: versions.map((v) => v.version) };
    },

    listFolders({ vaultId }) {
      const folders = new Set(foldersByVaultId.get(vaultId) || []);
      for (const note of notesByVaultId.get(vaultId)?.values() || []) {
        const parts = note.path.split('/');
        for (let i = 1; i < parts.length; i += 1) {
          folders.add(parts.slice(0, i).join('/'));
        }
      }
      return [...folders].sort((a, b) => a.localeCompare(b));
    },

    createFolder({ vaultId, path }) {
      const parts = path.split('/');
      const folders = setOf(foldersByVaultId, vaultId);
      for (let i = 1; i <= parts.length; i += 1) {
        folders.add(parts.slice(0, i).join('/'));
      }
      return path;
    },

    renameFolder({ vaultId, oldPath, newPath, now }) {
      assertNow(now);
      const folders = setOf(foldersByVaultId, vaultId);
      const notes = notesByVaultId.get(vaultId);
      const pathIndex = noteIdByPathByVaultId.get(vaultId);
      const prefix = `${oldPath}/`;
      const newPrefix = `${newPath}/`;

      const renames = [];
      for (const note of notes?.values() || []) {
        if (note.path.startsWith(prefix)) {
          const target = `${newPrefix}${note.path.slice(prefix.length)}`;
          const conflict = pathIndex.get(target);
          if (conflict !== undefined && conflict !== note.id) {
            throw new CloudError(409, 'note_exists', 'A note already exists at the destination path');
          }
          renames.push({ note, oldPath: note.path, newPath: target });
        }
      }

      for (const { note, oldPath: o, newPath: n } of renames) {
        pathIndex.delete(o);
        note.path = n;
        note.updatedAt = now;
        pathIndex.set(n, note.id);
      }

      const nextFolders = new Set();
      for (const f of folders) {
        if (f === oldPath) nextFolders.add(newPath);
        else if (f.startsWith(prefix)) nextFolders.add(`${newPrefix}${f.slice(prefix.length)}`);
        else nextFolders.add(f);
      }
      nextFolders.add(newPath);
      foldersByVaultId.set(vaultId, nextFolders);

      const configs = folderConfigsByVaultId.get(vaultId);
      if (configs) {
        const nextConfigs = new Map();
        for (const [k, v] of configs.entries()) {
          if (k === oldPath) nextConfigs.set(newPath, v);
          else if (k.startsWith(prefix)) nextConfigs.set(`${newPrefix}${k.slice(prefix.length)}`, v);
          else nextConfigs.set(k, v);
        }
        folderConfigsByVaultId.set(vaultId, nextConfigs);
      }

      for (const s of folderShares.values()) {
        if (s.ownerVaultId === vaultId) {
          if (s.folderPath === oldPath) s.folderPath = newPath;
          else if (s.folderPath.startsWith(prefix)) s.folderPath = `${newPrefix}${s.folderPath.slice(prefix.length)}`;
        }
      }
      for (const ps of folderPublicSharesByToken.values()) {
        if (ps.vaultId === vaultId) {
          const oldKey = `${vaultId}:${ps.folderPath}`;
          if (ps.folderPath === oldPath) {
            folderPublicSharesByKey.delete(oldKey);
            ps.folderPath = newPath;
            folderPublicSharesByKey.set(`${vaultId}:${newPath}`, ps.token);
          } else if (ps.folderPath.startsWith(prefix)) {
            folderPublicSharesByKey.delete(oldKey);
            ps.folderPath = `${newPrefix}${ps.folderPath.slice(prefix.length)}`;
            folderPublicSharesByKey.set(`${vaultId}:${ps.folderPath}`, ps.token);
          }
        }
      }
      const atts = attachmentsByVaultId.get(vaultId);
      const attIndex = attachmentIdByPathByVaultId.get(vaultId);
      if (atts && attIndex) {
        for (const att of [...atts.values()]) {
          if (att.path.startsWith(prefix)) {
            const nextAttPath = `${newPrefix}${att.path.slice(prefix.length)}`;
            attIndex.delete(att.path);
            att.path = nextAttPath;
            att.modified = now;
            attIndex.set(nextAttPath, att.id);
          }
        }
      }

      return renames.map(({ note, oldPath: o, newPath: n }) => ({ id: note.id, oldPath: o, newPath: n }));
    },

    deleteFolder({ vaultId, path, now }) {
      assertNow(now);
      const folders = foldersByVaultId.get(vaultId);
      const notes = notesByVaultId.get(vaultId);
      const prefix = `${path}/`;
      const trashed = [];
      for (const note of [...(notes?.values() || [])]) {
        if (note.path.startsWith(prefix)) {
          const t = this.trashNote({ vaultId, noteId: note.id, now });
          if (t) trashed.push(t);
        }
      }
      if (folders) {
        for (const f of [...folders]) {
          if (f === path || f.startsWith(prefix)) folders.delete(f);
        }
      }
      const configs = folderConfigsByVaultId.get(vaultId);
      if (configs) {
        for (const k of [...configs.keys()]) {
          if (k === path || k.startsWith(prefix)) configs.delete(k);
        }
      }
      for (const [id, s] of [...folderShares.entries()]) {
        if (s.ownerVaultId === vaultId && (s.folderPath === path || s.folderPath.startsWith(prefix))) {
          folderShares.delete(id);
        }
      }
      for (const [tok, ps] of [...folderPublicSharesByToken.entries()]) {
        if (ps.vaultId === vaultId && (ps.folderPath === path || ps.folderPath.startsWith(prefix))) {
          folderPublicSharesByToken.delete(tok);
          folderPublicSharesByKey.delete(`${vaultId}:${ps.folderPath}`);
        }
      }
      const atts = attachmentsByVaultId.get(vaultId);
      const attIndex = attachmentIdByPathByVaultId.get(vaultId);
      if (atts && attIndex) {
        const moved = [];
        for (const att of [...atts.values()]) {
          if (att.path.startsWith(prefix)) {
            atts.delete(att.id);
            attIndex.delete(att.path);
            moved.push({ ...att, deletedAt: now });
          }
        }
        if (moved.length > 0) {
          mapOf(attachmentTrashByVaultId, vaultId).set(`folder-${now}-${Math.random().toString(36).slice(2, 8)}`, { batchId: `folder-${now}`, deletedAt: now, items: moved });
        }
      }
      return trashed;
    },

    getFolderConfigs({ vaultId }) {
      const map = folderConfigsByVaultId.get(vaultId);
      return map ? new Map([...map.entries()].map(([k, v]) => [k, { ...v }])) : new Map();
    },

    setFolderConfig({ vaultId, path, icon, color }) {
      const map = mapOf(folderConfigsByVaultId, vaultId);
      const prev = map.get(path) || { icon: null, color: null };
      const next = {
        icon: icon !== undefined ? (icon || null) : prev.icon,
        color: color !== undefined ? (color || null) : prev.color,
      };
      if (!next.icon && !next.color) map.delete(path);
      else map.set(path, next);
      return { ...next };
    },

    insertAttachment({ vaultId, attachment }) {
      const map = mapOf(attachmentsByVaultId, vaultId);
      const pathIndex = mapOf(attachmentIdByPathByVaultId, vaultId);
      if (pathIndex.has(attachment.path)) {
        return { status: 'exists', attachment: { ...map.get(pathIndex.get(attachment.path)) } };
      }
      const copy = { ...attachment };
      map.set(copy.id, copy);
      pathIndex.set(copy.path, copy.id);
      return { status: 'created', attachment: { ...copy } };
    },

    findAttachment({ vaultId, attachmentId }) {
      const item = attachmentsByVaultId.get(vaultId)?.get(attachmentId);
      return item ? { ...item } : null;
    },

    findAttachmentByPath({ vaultId, path }) {
      const id = attachmentIdByPathByVaultId.get(vaultId)?.get(path);
      if (!id) return null;
      const item = attachmentsByVaultId.get(vaultId)?.get(id);
      return item ? { ...item } : null;
    },

    listAttachments({ vaultId }) {
      const map = attachmentsByVaultId.get(vaultId);
      return map ? [...map.values()].map((a) => ({ ...a })) : [];
    },

    updateAttachmentPath({ vaultId, attachmentId, newPath, newName, now }) {
      assertNow(now);
      const map = attachmentsByVaultId.get(vaultId);
      const pathIndex = attachmentIdByPathByVaultId.get(vaultId);
      const item = map?.get(attachmentId);
      if (!item) return { status: 'missing' };
      const existing = pathIndex.get(newPath);
      if (existing && existing !== attachmentId) return { status: 'exists' };
      const oldPath = item.path;
      pathIndex.delete(oldPath);
      item.path = newPath;
      item.name = newName;
      item.modified = now;
      pathIndex.set(newPath, attachmentId);
      return { status: 'updated', attachment: { ...item }, oldPath };
    },

    trashAttachments({ vaultId, paths, batchId, now }) {
      assertNow(now);
      const map = attachmentsByVaultId.get(vaultId);
      const pathIndex = attachmentIdByPathByVaultId.get(vaultId);
      if (!map || !pathIndex) return [];
      const moved = [];
      for (const p of paths) {
        const id = pathIndex.get(p);
        if (!id) continue;
        const item = map.get(id);
        map.delete(id);
        pathIndex.delete(p);
        moved.push({ ...item, deletedAt: now });
      }
      if (moved.length > 0) {
        mapOf(attachmentTrashByVaultId, vaultId).set(batchId, { batchId, deletedAt: now, items: moved });
      }
      return moved.map((m) => ({ ...m }));
    },

    listAttachmentTrash({ vaultId }) {
      const map = attachmentTrashByVaultId.get(vaultId);
      if (!map) return [];
      return [...map.values()]
        .sort((a, b) => b.deletedAt - a.deletedAt)
        .map((b) => ({ ...b, items: b.items.map((i) => ({ ...i })) }));
    },

    restoreAttachmentBatch({ vaultId, batchId, paths = null }) {
      const trashMap = attachmentTrashByVaultId.get(vaultId);
      if (!trashMap) return [];
      const batches = batchId ? [trashMap.get(batchId)].filter(Boolean) : [...trashMap.values()];
      const pathSet = paths ? new Set(paths) : null;
      const map = mapOf(attachmentsByVaultId, vaultId);
      const pathIndex = mapOf(attachmentIdByPathByVaultId, vaultId);
      const restored = [];

      for (const batch of batches) {
        const remaining = [];
        for (const item of batch.items) {
          if (pathSet && !pathSet.has(item.path)) {
            remaining.push(item);
            continue;
          }
          if (!pathIndex.has(item.path)) {
            const clean = { ...item };
            delete clean.deletedAt;
            map.set(clean.id, clean);
            pathIndex.set(clean.path, clean.id);
            restored.push({ ...clean });
          } else {
            remaining.push(item);
          }
        }
        if (remaining.length === 0) trashMap.delete(batch.batchId);
        else batch.items = remaining;
      }
      return restored;
    },

    getTemplates({ vaultId }) {
      const val = templatesByVaultId.get(vaultId);
      return val ? clone(val) : { customTemplates: [], hiddenLibraryTemplateIds: [] };
    },

    setTemplates({ vaultId, data }) {
      templatesByVaultId.set(vaultId, clone(data));
      return clone(data);
    },

    getSavedSearches({ vaultId }) {
      const val = savedSearchesByVaultId.get(vaultId);
      return val ? clone(val) : [];
    },

    setSavedSearches({ vaultId, data }) {
      savedSearchesByVaultId.set(vaultId, clone(data));
      return clone(data);
    },

    getPreferences({ vaultId }) {
      const val = preferencesByVaultId.get(vaultId);
      return val ? clone(val) : {};
    },

    setPreferences({ vaultId, data }) {
      const next = { ...(preferencesByVaultId.get(vaultId) || {}), ...clone(data) };
      preferencesByVaultId.set(vaultId, next);
      return clone(next);
    },

    setLockSession({ userId, sessionKey, vaultId, noteId, lockSession }) {
      lockSessions.set(`${sessionKey}:${vaultId}:${noteId}`, { userId, sessionKey, vaultId, noteId, lockSession });
    },

    getLockSession({ sessionKey, vaultId, noteId }) {
      return lockSessions.get(`${sessionKey}:${vaultId}:${noteId}`)?.lockSession || null;
    },

    deleteLockSession({ sessionKey, vaultId, noteId }) {
      lockSessions.delete(`${sessionKey}:${vaultId}:${noteId}`);
    },

    clearLockSessionsForSession({ sessionKey }) {
      for (const [k, v] of lockSessions.entries()) {
        if (v.sessionKey === sessionKey) lockSessions.delete(k);
      }
    },

    clearLockSessionsForUser({ userId }) {
      for (const [k, v] of lockSessions.entries()) {
        if (v.userId === userId) lockSessions.delete(k);
      }
    },

    listActiveLockSessionsForVault({ sessionKey, vaultId }) {
      const out = [];
      for (const v of lockSessions.values()) {
        if (v.sessionKey === sessionKey && v.vaultId === vaultId) out.push(v);
      }
      return out;
    },

    purgeExpiredAttachmentTrash({ cutoffMs }) {
      const removedBlobIds = [];
      for (const [vaultId, trashMap] of attachmentTrashByVaultId.entries()) {
        for (const [batchId, batch] of trashMap.entries()) {
          if (batch.deletedAt < cutoffMs) {
            for (const item of batch.items || []) {
              if (item.blobId) removedBlobIds.push({ vaultId, blobId: item.blobId });
            }
            trashMap.delete(batchId);
          }
        }
      }
      return removedBlobIds;
    },

    listAllVaults() {
      return [...vaultsById.values()].map((v) => ({ ...v }));
    },

    getAppKv(key, fallback = null) {
      return appKv.has(key) ? clone(appKv.get(key)) : fallback;
    },

    setAppKv(key, value) {
      appKv.set(key, clone(value));
      return clone(value);
    },

    getVaultKv({ vaultId, key }, fallback = null) {
      const map = vaultKvByVaultId.get(vaultId);
      if (!map || !map.has(key)) return fallback;
      return clone(map.get(key));
    },

    setVaultKv({ vaultId, key, value }) {
      mapOf(vaultKvByVaultId, vaultId).set(key, clone(value));
      return clone(value);
    },

    upsertPushSubscription({ id, userId, endpoint, p256dh, auth, userAgent = null, now }) {
      assertNow(now);
      const rec = { id, userId, endpoint, p256dh, auth, userAgent, createdAt: now };
      pushSubs.set(endpoint, rec);
      return { ...rec };
    },

    deletePushSubscription({ userId, endpoint }) {
      const existing = pushSubs.get(endpoint);
      if (!existing) return;
      if (!userId || existing.userId === userId) pushSubs.delete(endpoint);
    },

    listPushSubscriptionsForUser(userId) {
      return [...pushSubs.values()].filter((s) => s.userId === userId).map((s) => ({ ...s }));
    },

    hasSentReminder({ vaultId, noteId, dueValue }) {
      return sentReminders.has(`${vaultId}:${noteId}:${dueValue}`);
    },

    markReminderSent({ vaultId, noteId, dueValue }) {
      sentReminders.add(`${vaultId}:${noteId}:${dueValue}`);
    },

    upsertNoteShare({ token, vaultId, noteId, now, expiresAt = null, passwordHash = null, lang = 'ru' }) {
      assertNow(now);
      const safeLang = lang === 'en' ? 'en' : 'ru';
      const existing = noteSharesByNoteId.get(noteId);
      const finalToken = existing?.token || token;
      const rec = { token: finalToken, vaultId, noteId, createdAt: now, expiresAt, passwordHash, hasPassword: Boolean(passwordHash), lang: safeLang };
      noteSharesByNoteId.set(noteId, rec);
      noteSharesByToken.set(finalToken, rec);
      return { ...rec };
    },

    findNoteShareByNoteId({ vaultId, noteId }) {
      const rec = noteSharesByNoteId.get(noteId);
      return rec && rec.vaultId === vaultId ? { ...rec } : null;
    },

    findNoteShareByToken(token) {
      const rec = noteSharesByToken.get(token);
      return rec ? { ...rec } : null;
    },

    deleteNoteShareByNoteId({ vaultId, noteId }) {
      const rec = noteSharesByNoteId.get(noteId);
      if (rec && rec.vaultId === vaultId) {
        noteSharesByNoteId.delete(noteId);
        noteSharesByToken.delete(rec.token);
      }
    },

    upsertFolderShare({ id, ownerVaultId, ownerUserId, ownerEmail, folderPath, targetUserId, targetEmail, permission, now }) {
      assertNow(now);
      for (const existing of folderShares.values()) {
        if (existing.ownerVaultId === ownerVaultId && existing.folderPath === folderPath && existing.targetUserId === targetUserId) {
          existing.permission = permission;
          existing.ownerEmail = ownerEmail;
          existing.targetEmail = targetEmail;
          return { ...existing };
        }
      }
      const rec = { id, ownerVaultId, ownerUserId, ownerEmail, folderPath, targetUserId, targetEmail, permission, createdAt: now };
      folderShares.set(id, rec);
      return { ...rec };
    },

    updateFolderSharePermission({ shareId, ownerUserId, permission }) {
      const rec = folderShares.get(shareId);
      if (!rec || rec.ownerUserId !== ownerUserId) return null;
      rec.permission = permission;
      return { ...rec };
    },

    listOutgoingFolderShares(ownerUserId) {
      return [...folderShares.values()].filter((s) => s.ownerUserId === ownerUserId).map((s) => ({ ...s }));
    },

    listIncomingFolderShares(targetUserId) {
      return [...folderShares.values()].filter((s) => s.targetUserId === targetUserId).map((s) => ({ ...s }));
    },

    findFolderShareById(shareId) {
      const rec = folderShares.get(shareId);
      return rec ? { ...rec } : null;
    },

    deleteFolderShare({ shareId, userId }) {
      const rec = folderShares.get(shareId);
      if (!rec || (rec.ownerUserId !== userId && rec.targetUserId !== userId)) return false;
      folderShares.delete(shareId);
      return true;
    },

    listFolderSharesCoveringPath({ ownerVaultId, notePath }) {
      const p = String(notePath || '');
      return [...folderShares.values()]
        .filter((s) => s.ownerVaultId === ownerVaultId && p.startsWith(`${s.folderPath}/`))
        .map((s) => ({ ...s }));
    },

    upsertNoteUserShare({ id, ownerVaultId, ownerUserId, ownerEmail, noteId, targetUserId, targetEmail, permission, now }) {
      assertNow(now);
      for (const existing of noteUserShares.values()) {
        if (existing.ownerVaultId === ownerVaultId && existing.noteId === noteId && existing.targetUserId === targetUserId) {
          existing.permission = permission;
          existing.ownerEmail = ownerEmail;
          existing.targetEmail = targetEmail;
          return { ...existing };
        }
      }
      const rec = { id, ownerVaultId, ownerUserId, ownerEmail, noteId, targetUserId, targetEmail, permission, createdAt: now };
      noteUserShares.set(id, rec);
      return { ...rec };
    },

    updateNoteUserSharePermission({ shareId, ownerUserId, permission }) {
      const rec = noteUserShares.get(shareId);
      if (!rec || rec.ownerUserId !== ownerUserId) return null;
      rec.permission = permission;
      return { ...rec };
    },

    listOutgoingNoteUserShares(ownerUserId) {
      return [...noteUserShares.values()].filter((s) => s.ownerUserId === ownerUserId).sort((a, b) => b.createdAt - a.createdAt).map((s) => ({ ...s }));
    },

    listIncomingNoteUserShares(targetUserId) {
      return [...noteUserShares.values()].filter((s) => s.targetUserId === targetUserId).sort((a, b) => b.createdAt - a.createdAt).map((s) => ({ ...s }));
    },

    listNoteUserSharesForNote({ ownerVaultId, noteId }) {
      return [...noteUserShares.values()].filter((s) => s.ownerVaultId === ownerVaultId && s.noteId === noteId).sort((a, b) => b.createdAt - a.createdAt).map((s) => ({ ...s }));
    },

    findNoteUserShareById(shareId) {
      const rec = noteUserShares.get(shareId);
      return rec ? { ...rec } : null;
    },

    deleteNoteUserShare({ shareId, userId }) {
      const rec = noteUserShares.get(shareId);
      if (!rec || (rec.ownerUserId !== userId && rec.targetUserId !== userId)) return false;
      noteUserShares.delete(shareId);
      return true;
    },

    deleteNoteUserSharesForNote({ ownerVaultId, noteId }) {
      for (const [sid, s] of [...noteUserShares.entries()]) {
        if (s.ownerVaultId === ownerVaultId && s.noteId === noteId) noteUserShares.delete(sid);
      }
    },

    createNotification({
      id,
      userId,
      kind,
      actorEmail = '',
      noteId = null,
      noteTitle = '',
      shareId = null,
      noteShareId = null,
      folderPath = '',
      excerpt = '',
      now,
    }) {
      assertNow(now);
      const rec = {
        id,
        userId,
        kind: String(kind || ''),
        actorEmail: String(actorEmail || ''),
        noteId: noteId ?? null,
        noteTitle: String(noteTitle || ''),
        shareId: shareId ?? null,
        noteShareId: noteShareId ?? null,
        folderPath: String(folderPath || ''),
        excerpt: String(excerpt || ''),
        readAt: null,
        createdAt: now,
      };
      notificationsById.set(id, rec);
      return { ...rec };
    },

    listNotifications({ userId, unreadOnly = false, limit = 50 }) {
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      return [...notificationsById.values()]
        .filter((n) => n.userId === userId && (!unreadOnly || n.readAt === null))
        .sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, safeLimit)
        .map((n) => ({ ...n }));
    },

    countUnreadNotifications(userId) {
      let count = 0;
      for (const n of notificationsById.values()) {
        if (n.userId === userId && n.readAt === null) count += 1;
      }
      return count;
    },

    markNotificationRead({ userId, notificationId, now }) {
      assertNow(now);
      const rec = notificationsById.get(notificationId);
      if (!rec || rec.userId !== userId) return null;
      if (rec.readAt === null) rec.readAt = now;
      return { ...rec };
    },

    markAllNotificationsRead({ userId, now }) {
      assertNow(now);
      let count = 0;
      for (const rec of notificationsById.values()) {
        if (rec.userId === userId && rec.readAt === null) {
          rec.readAt = now;
          count += 1;
        }
      }
      return count;
    },

    listNoteComments({ vaultId, noteId }) {
      return [...noteCommentsById.values()]
        .filter((c) => c.vaultId === vaultId && c.noteId === noteId)
        .sort((a, b) => (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((c) => ({ ...c }));
    },

    findNoteCommentById({ vaultId, commentId }) {
      const c = noteCommentsById.get(commentId);
      return c && c.vaultId === vaultId ? { ...c } : null;
    },

    countOpenNoteComments({ vaultId, noteId }) {
      let count = 0;
      for (const c of noteCommentsById.values()) {
        if (c.vaultId === vaultId && c.noteId === noteId && !c.parentId && !c.resolvedAt) {
          count += 1;
        }
      }
      return count;
    },

    createNoteComment({ id, vaultId, noteId, parentId = null, authorUserId, authorEmail, quote = '', body, now }) {
      assertNow(now);
      const rec = {
        id, vaultId, noteId, parentId: parentId ?? null,
        authorUserId, authorEmail, quote: String(quote || ''), body: String(body || ''),
        resolvedAt: null, resolvedBy: null, createdAt: now, updatedAt: now,
      };
      noteCommentsById.set(id, rec);
      return { ...rec };
    },

    updateNoteComment({ vaultId, commentId, body, resolvedAt, resolvedBy, now }) {
      assertNow(now);
      const existing = noteCommentsById.get(commentId);
      if (!existing || existing.vaultId !== vaultId) return null;
      if (body !== undefined) existing.body = String(body);
      if (resolvedAt !== undefined) existing.resolvedAt = resolvedAt;
      if (resolvedBy !== undefined) existing.resolvedBy = resolvedBy;
      existing.updatedAt = now;
      return { ...existing };
    },

    deleteNoteComment({ vaultId, commentId }) {
      const existing = noteCommentsById.get(commentId);
      if (!existing || existing.vaultId !== vaultId) return false;
      for (const [cid, c] of [...noteCommentsById.entries()]) {
        if (c.vaultId === vaultId && c.parentId === commentId) noteCommentsById.delete(cid);
      }
      noteCommentsById.delete(commentId);
      return true;
    },

    upsertFolderPublicShare({ token, vaultId, folderPath, title = '', allowCopy = true, now, expiresAt = null, passwordHash = null, lang = 'ru', customDomain = null }) {
      assertNow(now);
      const safeLang = lang === 'en' ? 'en' : 'ru';
      const safeDomain = customDomain ? String(customDomain).trim().toLowerCase() : null;
      const key = `${vaultId}:${folderPath}`;
      const existingToken = folderPublicSharesByKey.get(key);
      const finalToken = existingToken || token;
      const rec = {
        token: finalToken, vaultId, folderPath, title: String(title || ''),
        allowCopy: Boolean(allowCopy), createdAt: now, expiresAt: expiresAt ?? null,
        passwordHash: passwordHash ?? null, hasPassword: Boolean(passwordHash),
        lang: safeLang, customDomain: safeDomain,
      };
      folderPublicSharesByToken.set(finalToken, rec);
      folderPublicSharesByKey.set(key, finalToken);
      return { ...rec };
    },

    findFolderPublicShareByPath({ vaultId, folderPath }) {
      const token = folderPublicSharesByKey.get(`${vaultId}:${folderPath}`);
      if (!token) return null;
      const rec = folderPublicSharesByToken.get(token);
      return rec ? { ...rec } : null;
    },

    findFolderPublicShareByToken(token) {
      const rec = folderPublicSharesByToken.get(token);
      return rec ? { ...rec } : null;
    },

    findFolderPublicShareByDomain(domain) {
      const clean = String(domain || '').trim().toLowerCase();
      if (!clean) return null;
      for (const rec of folderPublicSharesByToken.values()) {
        if (rec.customDomain && rec.customDomain.toLowerCase() === clean) return { ...rec };
      }
      return null;
    },

    listFolderPublicShares(vaultId) {
      return [...folderPublicSharesByToken.values()]
        .filter((s) => s.vaultId === vaultId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((s) => ({ ...s }));
    },

    deleteFolderPublicShareByPath({ vaultId, folderPath }) {
      const key = `${vaultId}:${folderPath}`;
      const token = folderPublicSharesByKey.get(key);
      if (!token) return false;
      folderPublicSharesByKey.delete(key);
      folderPublicSharesByToken.delete(token);
      return true;
    },

    getInboundEmailConfig(userId) {
      const rec = inboundEmailByUser.get(userId);
      return rec ? { ...rec } : null;
    },

    upsertInboundEmailConfig({ userId, tokenHash, tokenPrefix, folder, enabled, now }) {
      assertNow(now);
      const rec = { userId, tokenHash, tokenPrefix, folder, enabled: Boolean(enabled), createdAt: now, updatedAt: now };
      inboundEmailByUser.set(userId, rec);
      return { ...rec };
    },

    findInboundEmailByHash(tokenHash) {
      for (const rec of inboundEmailByUser.values()) {
        if (rec.tokenHash === tokenHash) return { ...rec };
      }
      return null;
    },

    upsertAttachmentText({ vaultId, blobId, text, status, now }) {
      assertNow(now);
      attachmentTextByKey.set(`${vaultId}:${blobId}`, { text: String(text || ''), status: String(status || 'ok'), updatedAt: now });
    },

    getAttachmentText({ vaultId, blobId }) {
      const rec = attachmentTextByKey.get(`${vaultId}:${blobId}`);
      return rec ? { ...rec } : null;
    },

    searchAttachmentFts({ vaultId, terms }) {
      if (!Array.isArray(terms) || terms.length === 0) return [];
      const prefix = `${vaultId}:`;
      const out = [];
      for (const [k, v] of attachmentTextByKey.entries()) {
        if (!k.startsWith(prefix) || !v.text) continue;
        const lower = v.text.toLowerCase();
        if (terms.every((t) => lower.includes(String(t).toLowerCase()))) {
          out.push({ blobId: k.slice(prefix.length), text: v.text });
        }
      }
      return out;
    },

    listAttachmentTextStats(vaultId) {
      const prefix = `${vaultId}:`;
      let cnt = 0;
      for (const [k, v] of attachmentTextByKey.entries()) {
        if (k.startsWith(prefix) && v.status === 'ok') cnt += 1;
      }
      return { indexedCount: cnt };
    },
  };
}
