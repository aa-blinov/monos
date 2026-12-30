import { CloudError } from '../errors.js';
import { assertValidEpochMs } from '../auth/time.js';
import { bindValue } from './sqlite-db.js';
import { escapeLikePattern, hydrateNoteFromIndexRow, quoteFtsTerm } from '../vault/indexer.js';

function assertNow(now) {
  return assertValidEpochMs(now, 'invalid_epoch', 'now must be a nonnegative safe-integer epoch milliseconds');
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function mapNote(row) {
  if (!row) return null;
  return {
    id: row.id,
    vaultId: row.vault_id,
    path: row.path,
    currentVersion: row.current_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTrashedNote(row) {
  if (!row) return null;
  return {
    id: row.id,
    vaultId: row.vault_id,
    path: row.original_path,
    originalPath: row.original_path,
    currentVersion: row.current_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    color: row.color ?? null,
    lastOpened: row.last_opened ?? null,
  };
}

function mapAttachment(row) {
  if (!row) return null;
  let meta = {};
  try {
    meta = JSON.parse(row.meta_json || '{}');
  } catch {
    meta = {};
  }
  return {
    ...meta,
    id: row.id,
    path: row.path,
    name: row.name,
    blobId: row.blob_id,
    size: row.size,
    mime: row.mime,
    modified: meta.modified ?? row.updated_at,
  };
}

export function createSqliteVaultRepository(handle) {
  const { db, runInTransaction } = handle;
  // Unlocked note keys are strictly ephemeral in-memory state: never persisted
  // to SQLite and automatically cleared on logout, recovery, or restart.
  const lockSessions = new Map();

  const stmtFindVaultByUser = db.prepare('SELECT id, user_id FROM vaults WHERE user_id = ?');
  const stmtFindVaultById = db.prepare('SELECT id, user_id FROM vaults WHERE id = ?');
  const stmtInsertVault = db.prepare('INSERT INTO vaults (id, user_id) VALUES (?, ?)');

  const stmtListNotes = db.prepare(
    'SELECT id, vault_id, path, current_version, created_at, updated_at FROM notes WHERE vault_id = ? ORDER BY updated_at DESC, id ASC LIMIT ? OFFSET ?',
  );
  const stmtCountNotes = db.prepare('SELECT COUNT(*) AS cnt FROM notes WHERE vault_id = ?');
  const stmtListAllNotes = db.prepare(
    'SELECT id, vault_id, path, current_version, created_at, updated_at FROM notes WHERE vault_id = ?',
  );
  const stmtFindNote = db.prepare(
    'SELECT id, vault_id, path, current_version, created_at, updated_at, color, last_opened FROM notes WHERE vault_id = ? AND id = ?',
  );
  const stmtFindNoteByIdAny = db.prepare('SELECT id FROM notes WHERE id = ?');
  const stmtFindNoteByPath = db.prepare(
    'SELECT id, vault_id, path, current_version, created_at, updated_at FROM notes WHERE vault_id = ? AND path = ?',
  );
  const stmtInsertNote = db.prepare(
    'INSERT INTO notes (id, vault_id, path, current_version, created_at, updated_at, color, last_opened) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const stmtUpdateNoteVersion = db.prepare(
    'UPDATE notes SET current_version = ?, updated_at = ? WHERE vault_id = ? AND id = ? AND current_version = ?',
  );
  const stmtUpdateNotePath = db.prepare(
    'UPDATE notes SET path = ?, updated_at = ? WHERE vault_id = ? AND id = ?',
  );
  const stmtSetNoteColor = db.prepare('UPDATE notes SET color = ? WHERE vault_id = ? AND id = ?');
  const stmtTouchNote = db.prepare('UPDATE notes SET last_opened = ? WHERE vault_id = ? AND id = ?');
  const stmtDeleteNote = db.prepare('DELETE FROM notes WHERE vault_id = ? AND id = ?');

  const stmtInsertVersion = db.prepare(
    'INSERT INTO note_versions (vault_id, note_id, version, created_at, summary) VALUES (?, ?, ?, ?, ?)',
  );
  const stmtListVersions = db.prepare(
    'SELECT version, created_at, summary FROM note_versions WHERE vault_id = ? AND note_id = ? ORDER BY seq DESC LIMIT 200',
  );
  const stmtSelectPrunedVersions = db.prepare(
    'SELECT version FROM note_versions WHERE vault_id = ? AND note_id = ? AND seq NOT IN (SELECT seq FROM note_versions WHERE vault_id = ? AND note_id = ? ORDER BY seq DESC LIMIT 200)',
  );
  const stmtPruneVersions = db.prepare(
    'DELETE FROM note_versions WHERE vault_id = ? AND note_id = ? AND seq NOT IN (SELECT seq FROM note_versions WHERE vault_id = ? AND note_id = ? ORDER BY seq DESC LIMIT 200)',
  );
  const stmtDeleteVersionsForNote = db.prepare('DELETE FROM note_versions WHERE vault_id = ? AND note_id = ?');

  const stmtUpsertNoteIndex = db.prepare(`
    INSERT INTO note_index (note_id, vault_id, path, title, category, tags_json, props_json, pinned, favorite, locked, date, excerpt, links_json, attachment_refs_json, indexed_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(note_id) DO UPDATE SET
      path = excluded.path,
      title = excluded.title,
      category = excluded.category,
      tags_json = excluded.tags_json,
      props_json = excluded.props_json,
      pinned = excluded.pinned,
      favorite = excluded.favorite,
      locked = excluded.locked,
      date = excluded.date,
      excerpt = excluded.excerpt,
      links_json = excluded.links_json,
      attachment_refs_json = excluded.attachment_refs_json,
      indexed_version = excluded.indexed_version
  `);
  const stmtDeleteNoteIndex = db.prepare('DELETE FROM note_index WHERE vault_id = ? AND note_id = ?');
  const stmtUpdateNoteIndexPath = db.prepare('UPDATE note_index SET path = ? WHERE vault_id = ? AND note_id = ?');
  const stmtDeleteFtsByNote = db.prepare('DELETE FROM notes_fts WHERE vault_id = ? AND note_id = ?');
  const stmtInsertFts = db.prepare('INSERT INTO notes_fts (note_id, vault_id, path, title, tags, body) VALUES (?, ?, ?, ?, ?, ?)');
  const stmtUpdateFtsPath = db.prepare('UPDATE notes_fts SET path = ? WHERE vault_id = ? AND note_id = ?');
  const stmtListNoteIndex = db.prepare('SELECT * FROM note_index WHERE vault_id = ?');
  const stmtListStaleNotes = db.prepare(`
    SELECT n.id, n.vault_id, n.path, n.current_version, n.created_at, n.updated_at, n.color, n.last_opened
    FROM notes n
    LEFT JOIN note_index i ON i.note_id = n.id
    WHERE n.vault_id = ? AND (i.note_id IS NULL OR i.indexed_version != n.current_version OR i.path != n.path)
  `);
  const stmtListAllNotesWithExtras = db.prepare(
    'SELECT id, vault_id, path, current_version, created_at, updated_at, color, last_opened FROM notes WHERE vault_id = ?',
  );
  const stmtListOrphanIndexIds = db.prepare(`
    SELECT i.note_id FROM note_index i
    LEFT JOIN notes n ON n.id = i.note_id AND n.vault_id = i.vault_id
    WHERE i.vault_id = ? AND n.id IS NULL
  `);

  const stmtInsertTrashed = db.prepare(
    'INSERT OR REPLACE INTO trashed_notes (id, vault_id, original_path, current_version, created_at, updated_at, deleted_at, color, last_opened) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const stmtListTrashed = db.prepare(
    'SELECT * FROM trashed_notes WHERE vault_id = ? ORDER BY deleted_at DESC, id ASC LIMIT ?',
  );
  const stmtFindTrashed = db.prepare('SELECT * FROM trashed_notes WHERE vault_id = ? AND id = ?');
  const stmtDeleteTrashed = db.prepare('DELETE FROM trashed_notes WHERE vault_id = ? AND id = ?');

  const stmtInsertFolder = db.prepare('INSERT OR IGNORE INTO folders (vault_id, path) VALUES (?, ?)');
  const stmtListFolders = db.prepare('SELECT path FROM folders WHERE vault_id = ?');
  const stmtDeleteFolder = db.prepare('DELETE FROM folders WHERE vault_id = ? AND path = ?');

  const stmtGetFolderConfigs = db.prepare('SELECT path, icon, color FROM folder_configs WHERE vault_id = ?');
  const stmtGetFolderConfig = db.prepare('SELECT icon, color FROM folder_configs WHERE vault_id = ? AND path = ?');
  const stmtUpsertFolderConfig = db.prepare(
    'INSERT INTO folder_configs (vault_id, path, icon, color) VALUES (?, ?, ?, ?) ON CONFLICT(vault_id, path) DO UPDATE SET icon = excluded.icon, color = excluded.color',
  );
  const stmtDeleteFolderConfig = db.prepare('DELETE FROM folder_configs WHERE vault_id = ? AND path = ?');

  const stmtFindAttachmentById = db.prepare('SELECT * FROM attachments WHERE vault_id = ? AND id = ?');
  const stmtFindAttachmentByPath = db.prepare('SELECT * FROM attachments WHERE vault_id = ? AND path = ?');
  const stmtListAttachments = db.prepare('SELECT * FROM attachments WHERE vault_id = ? ORDER BY path ASC');
  const stmtInsertAttachment = db.prepare(
    'INSERT INTO attachments (id, vault_id, path, name, blob_id, size, mime, created_at, updated_at, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const stmtUpdateAttachment = db.prepare(
    'UPDATE attachments SET path = ?, name = ?, updated_at = ?, meta_json = ? WHERE vault_id = ? AND id = ?',
  );
  const stmtDeleteAttachment = db.prepare('DELETE FROM attachments WHERE vault_id = ? AND id = ?');

  const stmtInsertAttachmentTrash = db.prepare(
    'INSERT OR REPLACE INTO attachment_trash (vault_id, batch_id, deleted_at, items_json) VALUES (?, ?, ?, ?)',
  );
  const stmtListAttachmentTrash = db.prepare(
    'SELECT batch_id, deleted_at, items_json FROM attachment_trash WHERE vault_id = ? ORDER BY deleted_at DESC',
  );
  const stmtFindAttachmentTrash = db.prepare(
    'SELECT batch_id, deleted_at, items_json FROM attachment_trash WHERE vault_id = ? AND batch_id = ?',
  );
  const stmtUpdateAttachmentTrash = db.prepare(
    'UPDATE attachment_trash SET items_json = ? WHERE vault_id = ? AND batch_id = ?',
  );
  const stmtDeleteAttachmentTrash = db.prepare(
    'DELETE FROM attachment_trash WHERE vault_id = ? AND batch_id = ?',
  );

  const stmtGetKv = db.prepare('SELECT value_json FROM vault_kv WHERE vault_id = ? AND key = ?');
  const stmtSetKv = db.prepare(
    'INSERT INTO vault_kv (vault_id, key, value_json) VALUES (?, ?, ?) ON CONFLICT(vault_id, key) DO UPDATE SET value_json = excluded.value_json',
  );

  function ensureParentFolders(vaultId, notePath) {
    const parts = notePath.split('/');
    if (parts.length <= 1) return;
    for (let i = 1; i < parts.length; i += 1) {
      stmtInsertFolder.run(vaultId, parts.slice(0, i).join('/'));
    }
  }

  function recordVersion(vaultId, noteId, version, createdAt, summary = '') {
    stmtInsertVersion.run(vaultId, noteId, version, createdAt, summary);
    const pruned = stmtSelectPrunedVersions.all(vaultId, noteId, vaultId, noteId).map((r) => r.version);
    if (pruned.length > 0) stmtPruneVersions.run(vaultId, noteId, vaultId, noteId);
    return pruned;
  }

  function deleteIndexRows(vaultId, noteId) {
    stmtDeleteNoteIndex.run(vaultId, noteId);
    stmtDeleteFtsByNote.run(vaultId, noteId);
  }

  function readKv(vaultId, key, fallback) {
    const row = stmtGetKv.get(vaultId, key);
    if (!row) return clone(fallback);
    try {
      return JSON.parse(row.value_json);
    } catch {
      return clone(fallback);
    }
  }

  function writeKv(vaultId, key, value) {
    const copy = clone(value);
    stmtSetKv.run(vaultId, key, JSON.stringify(copy));
    return copy;
  }

  function trashNoteInsideTx(vaultId, noteId, now) {
    const row = stmtFindNote.get(vaultId, noteId);
    if (!row) return null;
    stmtDeleteNote.run(vaultId, noteId);
    deleteIndexRows(vaultId, noteId);
    stmtInsertTrashed.run(
      row.id,
      vaultId,
      row.path,
      row.current_version,
      row.created_at,
      row.updated_at,
      now,
      bindValue(row.color),
      bindValue(row.last_opened),
    );
    return {
      id: row.id,
      vaultId,
      path: row.path,
      originalPath: row.path,
      currentVersion: row.current_version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: now,
      color: row.color ?? null,
      lastOpened: row.last_opened ?? null,
    };
  }

  return {
    isMemoryAdapter: false,
    supportsIndex: true,

    ensureVault({ userId, vaultId }) {
      return runInTransaction(() => {
        const existing = stmtFindVaultByUser.get(userId);
        if (existing) return { id: existing.id, userId: existing.user_id };
        if (stmtFindVaultById.get(vaultId)) {
          throw new CloudError(409, 'vault_id_conflict', 'Vault id already belongs to another user');
        }
        stmtInsertVault.run(vaultId, userId);
        return { id: vaultId, userId };
      });
    },

    listNotes({ vaultId, limit, offset }) {
      const notes = stmtListNotes.all(vaultId, limit, offset).map(mapNote);
      const total = Number(stmtCountNotes.get(vaultId)?.cnt ?? 0);
      return { notes, total };
    },

    listAllNotes({ vaultId }) {
      return stmtListAllNotes.all(vaultId).map(mapNote);
    },

    findNote({ vaultId, noteId }) {
      return mapNote(stmtFindNote.get(vaultId, noteId));
    },

    findNoteByPath({ vaultId, path }) {
      return mapNote(stmtFindNoteByPath.get(vaultId, path));
    },

    insertNote({ vaultId, noteId, path, currentVersion, now, summary = 'created' }) {
      assertNow(now);
      return runInTransaction(() => {
        const existingByPath = stmtFindNoteByPath.get(vaultId, path);
        if (existingByPath) return { status: 'exists', note: mapNote(existingByPath) };
        if (stmtFindNote.get(vaultId, noteId) || stmtFindNoteByIdAny.get(noteId)) {
          throw new CloudError(409, 'note_id_conflict', 'Note id already exists in this vault');
        }
        stmtInsertNote.run(noteId, vaultId, path, currentVersion, now, now, null, null);
        ensureParentFolders(vaultId, path);
        recordVersion(vaultId, noteId, currentVersion, now, summary);
        return { status: 'created', note: { id: noteId, vaultId, path, currentVersion, createdAt: now, updatedAt: now } };
      });
    },

    compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now, summary = 'edited' }) {
      assertNow(now);
      return runInTransaction(() => {
        const existing = stmtFindNote.get(vaultId, noteId);
        if (!existing) return { status: 'missing' };
        if (existing.current_version !== baseVersion) {
          return { status: 'conflict', note: mapNote(existing) };
        }
        stmtUpdateNoteVersion.run(nextVersion, now, vaultId, noteId, baseVersion);
        const prunedVersions = recordVersion(vaultId, noteId, nextVersion, now, summary);
        return { status: 'updated', note: mapNote(stmtFindNote.get(vaultId, noteId)), prunedVersions };
      });
    },

    updateNotePath({ vaultId, noteId, newPath, now }) {
      assertNow(now);
      return runInTransaction(() => {
        const existing = stmtFindNote.get(vaultId, noteId);
        if (!existing) return { status: 'missing' };
        const taken = stmtFindNoteByPath.get(vaultId, newPath);
        if (taken && taken.id !== noteId) return { status: 'exists' };
        const oldPath = existing.path;
        stmtUpdateNotePath.run(newPath, now, vaultId, noteId);
        stmtUpdateNoteIndexPath.run(newPath, vaultId, noteId);
        stmtUpdateFtsPath.run(newPath, vaultId, noteId);
        ensureParentFolders(vaultId, newPath);
        const cfg = stmtGetFolderConfig.get(vaultId, oldPath);
        if (cfg) {
          stmtDeleteFolderConfig.run(vaultId, oldPath);
          stmtUpsertFolderConfig.run(vaultId, newPath, bindValue(cfg.icon), bindValue(cfg.color));
        }
        return { status: 'updated', note: mapNote(stmtFindNote.get(vaultId, noteId)), oldPath };
      });
    },

    setNoteColor({ vaultId, noteId, color }) {
      return runInTransaction(() => {
        const existing = stmtFindNote.get(vaultId, noteId);
        if (!existing) return null;
        stmtSetNoteColor.run(bindValue(color || null), vaultId, noteId);
        return { ...mapNote(existing), color: color || null };
      });
    },

    touchNote({ vaultId, noteId, now }) {
      assertNow(now);
      return runInTransaction(() => {
        const existing = stmtFindNote.get(vaultId, noteId);
        if (!existing) return null;
        stmtTouchNote.run(now, vaultId, noteId);
        return { ...mapNote(existing), lastOpened: now };
      });
    },

    getNoteExtras({ vaultId, noteId }) {
      const row = stmtFindNote.get(vaultId, noteId);
      return {
        color: row?.color ?? null,
        lastOpened: row?.last_opened ?? null,
      };
    },

    listNoteVersions({ vaultId, noteId }) {
      return stmtListVersions.all(vaultId, noteId).map((row) => ({
        version: row.version,
        createdAt: row.created_at,
        summary: row.summary,
      }));
    },

    trashNote({ vaultId, noteId, now }) {
      assertNow(now);
      return runInTransaction(() => trashNoteInsideTx(vaultId, noteId, now));
    },

    listTrashedNotes({ vaultId, limit = 200 }) {
      return stmtListTrashed.all(vaultId, limit).map(mapTrashedNote);
    },

    findTrashedNote({ vaultId, noteId }) {
      return mapTrashedNote(stmtFindTrashed.get(vaultId, noteId));
    },

    restoreTrashedNote({ vaultId, noteId, targetPath, now }) {
      assertNow(now);
      return runInTransaction(() => {
        const trashed = stmtFindTrashed.get(vaultId, noteId);
        if (!trashed) return { status: 'missing' };
        if (stmtFindNoteByPath.get(vaultId, targetPath)) return { status: 'exists' };
        stmtDeleteTrashed.run(vaultId, noteId);
        stmtInsertNote.run(
          trashed.id,
          vaultId,
          targetPath,
          trashed.current_version,
          trashed.created_at,
          now,
          bindValue(trashed.color),
          bindValue(trashed.last_opened),
        );
        ensureParentFolders(vaultId, targetPath);
        return {
          status: 'restored',
          note: {
            id: trashed.id,
            vaultId,
            path: targetPath,
            currentVersion: trashed.current_version,
            createdAt: trashed.created_at,
            updatedAt: now,
            lastOpened: trashed.last_opened ?? null,
            color: trashed.color ?? null,
          },
        };
      });
    },

    deleteNotePermanently({ vaultId, noteId }) {
      return runInTransaction(() => {
        const existing = stmtFindNote.get(vaultId, noteId);
        if (!existing) return null;
        const versions = stmtListVersions.all(vaultId, noteId).map((v) => v.version);
        stmtDeleteNote.run(vaultId, noteId);
        deleteIndexRows(vaultId, noteId);
        stmtDeleteVersionsForNote.run(vaultId, noteId);
        return { note: mapNote(existing), versions: [...new Set([existing.current_version, ...versions])] };
      });
    },

    deleteTrashedNotePermanently({ vaultId, noteId }) {
      return runInTransaction(() => {
        const trashed = stmtFindTrashed.get(vaultId, noteId);
        if (!trashed) return null;
        const versions = stmtListVersions.all(vaultId, noteId).map((v) => v.version);
        stmtDeleteTrashed.run(vaultId, noteId);
        deleteIndexRows(vaultId, noteId);
        stmtDeleteVersionsForNote.run(vaultId, noteId);
        return { note: mapTrashedNote(trashed), versions: [...new Set([trashed.current_version, ...versions])] };
      });
    },

    listFolders({ vaultId }) {
      const folders = new Set(stmtListFolders.all(vaultId).map((r) => r.path));
      for (const note of stmtListAllNotes.all(vaultId)) {
        const parts = note.path.split('/');
        for (let i = 1; i < parts.length; i += 1) {
          folders.add(parts.slice(0, i).join('/'));
        }
      }
      return [...folders].sort((a, b) => a.localeCompare(b));
    },

    createFolder({ vaultId, path }) {
      runInTransaction(() => {
        const parts = path.split('/');
        for (let i = 1; i <= parts.length; i += 1) {
          stmtInsertFolder.run(vaultId, parts.slice(0, i).join('/'));
        }
      });
      return path;
    },

    renameFolder({ vaultId, oldPath, newPath, now }) {
      assertNow(now);
      const prefix = `${oldPath}/`;
      const newPrefix = `${newPath}/`;
      return runInTransaction(() => {
        const allNotes = stmtListAllNotes.all(vaultId);
        const renames = [];
        for (const note of allNotes) {
          if (note.path.startsWith(prefix)) {
            const target = `${newPrefix}${note.path.slice(prefix.length)}`;
            const conflict = stmtFindNoteByPath.get(vaultId, target);
            if (conflict && conflict.id !== note.id) {
              throw new CloudError(409, 'note_exists', 'A note already exists at the destination path');
            }
            renames.push({ id: note.id, oldPath: note.path, newPath: target });
          }
        }
        // Move through temporary paths first so swapping/overlapping names never trip UNIQUE(vault_id, path).
        for (const r of renames) {
          stmtUpdateNotePath.run(`__renaming__/${r.id}`, now, vaultId, r.id);
        }
        for (const r of renames) {
          stmtUpdateNotePath.run(r.newPath, now, vaultId, r.id);
          stmtUpdateNoteIndexPath.run(r.newPath, vaultId, r.id);
          stmtUpdateFtsPath.run(r.newPath, vaultId, r.id);
        }

        const existingFolders = stmtListFolders.all(vaultId).map((f) => f.path);
        const nextFolders = new Set();
        for (const f of existingFolders) {
          if (f === oldPath) nextFolders.add(newPath);
          else if (f.startsWith(prefix)) nextFolders.add(`${newPrefix}${f.slice(prefix.length)}`);
          else nextFolders.add(f);
        }
        nextFolders.add(newPath);
        for (const f of existingFolders) stmtDeleteFolder.run(vaultId, f);
        for (const f of nextFolders) stmtInsertFolder.run(vaultId, f);

        const configs = stmtGetFolderConfigs.all(vaultId);
        for (const cfg of configs) {
          if (cfg.path === oldPath || cfg.path.startsWith(prefix)) {
            stmtDeleteFolderConfig.run(vaultId, cfg.path);
          }
        }
        for (const cfg of configs) {
          if (cfg.path === oldPath) {
            stmtUpsertFolderConfig.run(vaultId, newPath, bindValue(cfg.icon), bindValue(cfg.color));
          } else if (cfg.path.startsWith(prefix)) {
            stmtUpsertFolderConfig.run(vaultId, `${newPrefix}${cfg.path.slice(prefix.length)}`, bindValue(cfg.icon), bindValue(cfg.color));
          }
        }
        return renames;
      });
    },

    deleteFolder({ vaultId, path, now }) {
      assertNow(now);
      const prefix = `${path}/`;
      return runInTransaction(() => {
        const trashed = [];
        for (const note of stmtListAllNotes.all(vaultId)) {
          if (note.path.startsWith(prefix)) {
            const t = trashNoteInsideTx(vaultId, note.id, now);
            if (t) trashed.push(t);
          }
        }
        for (const f of stmtListFolders.all(vaultId).map((r) => r.path)) {
          if (f === path || f.startsWith(prefix)) stmtDeleteFolder.run(vaultId, f);
        }
        stmtDeleteFolderConfig.run(vaultId, path);
        return trashed;
      });
    },

    getFolderConfigs({ vaultId }) {
      const map = new Map();
      for (const row of stmtGetFolderConfigs.all(vaultId)) {
        map.set(row.path, { icon: row.icon ?? null, color: row.color ?? null });
      }
      return map;
    },

    setFolderConfig({ vaultId, path, icon, color }) {
      return runInTransaction(() => {
        const prev = stmtGetFolderConfig.get(vaultId, path) || { icon: null, color: null };
        const next = {
          icon: icon !== undefined ? (icon || null) : (prev.icon ?? null),
          color: color !== undefined ? (color || null) : (prev.color ?? null),
        };
        if (!next.icon && !next.color) stmtDeleteFolderConfig.run(vaultId, path);
        else stmtUpsertFolderConfig.run(vaultId, path, bindValue(next.icon), bindValue(next.color));
        return next;
      });
    },

    insertAttachment({ vaultId, attachment }) {
      return runInTransaction(() => {
        const existing = stmtFindAttachmentByPath.get(vaultId, attachment.path);
        if (existing) return { status: 'exists', attachment: mapAttachment(existing) };
        const now = Date.now();
        const modified = attachment.modified ?? now;
        const meta = { ...attachment, modified };
        stmtInsertAttachment.run(
          attachment.id,
          vaultId,
          attachment.path,
          attachment.name,
          attachment.blobId,
          Number(attachment.size ?? 0),
          String(attachment.mime ?? 'application/octet-stream'),
          Number(attachment.createdAt ?? now),
          Number(modified),
          JSON.stringify(meta),
        );
        return { status: 'created', attachment: { ...meta } };
      });
    },

    findAttachment({ vaultId, attachmentId }) {
      return mapAttachment(stmtFindAttachmentById.get(vaultId, attachmentId));
    },

    findAttachmentByPath({ vaultId, path }) {
      return mapAttachment(stmtFindAttachmentByPath.get(vaultId, path));
    },

    listAttachments({ vaultId }) {
      return stmtListAttachments.all(vaultId).map(mapAttachment);
    },

    updateAttachmentPath({ vaultId, attachmentId, newPath, newName, now }) {
      assertNow(now);
      return runInTransaction(() => {
        const row = stmtFindAttachmentById.get(vaultId, attachmentId);
        if (!row) return { status: 'missing' };
        const existing = stmtFindAttachmentByPath.get(vaultId, newPath);
        if (existing && existing.id !== attachmentId) return { status: 'exists' };
        const oldPath = row.path;
        const nextMeta = { ...mapAttachment(row), path: newPath, name: newName, modified: now };
        stmtUpdateAttachment.run(newPath, newName, now, JSON.stringify(nextMeta), vaultId, attachmentId);
        return { status: 'updated', attachment: nextMeta, oldPath };
      });
    },

    trashAttachments({ vaultId, paths, batchId, now }) {
      assertNow(now);
      return runInTransaction(() => {
        const moved = [];
        for (const p of paths) {
          const row = stmtFindAttachmentByPath.get(vaultId, p);
          if (!row) continue;
          stmtDeleteAttachment.run(vaultId, row.id);
          moved.push({ ...mapAttachment(row), deletedAt: now });
        }
        if (moved.length > 0) {
          stmtInsertAttachmentTrash.run(vaultId, batchId, now, JSON.stringify(moved));
        }
        return moved.map((m) => ({ ...m }));
      });
    },

    listAttachmentTrash({ vaultId }) {
      return stmtListAttachmentTrash.all(vaultId).map((row) => ({
        batchId: row.batch_id,
        deletedAt: row.deleted_at,
        items: JSON.parse(row.items_json || '[]'),
      }));
    },

    restoreAttachmentBatch({ vaultId, batchId, paths = null }) {
      return runInTransaction(() => {
        const rows = batchId
          ? [stmtFindAttachmentTrash.get(vaultId, batchId)].filter(Boolean)
          : stmtListAttachmentTrash.all(vaultId);
        const pathSet = paths ? new Set(paths) : null;
        const restored = [];
        for (const row of rows) {
          const items = JSON.parse(row.items_json || '[]');
          const remaining = [];
          for (const item of items) {
            if (pathSet && !pathSet.has(item.path)) {
              remaining.push(item);
              continue;
            }
            if (!stmtFindAttachmentByPath.get(vaultId, item.path)) {
              const clean = { ...item };
              delete clean.deletedAt;
              const ts = Number(clean.modified ?? Date.now());
              stmtInsertAttachment.run(
                clean.id,
                vaultId,
                clean.path,
                clean.name,
                clean.blobId,
                Number(clean.size ?? 0),
                String(clean.mime ?? 'application/octet-stream'),
                Number(clean.createdAt ?? ts),
                ts,
                JSON.stringify(clean),
              );
              restored.push(clean);
            } else {
              remaining.push(item);
            }
          }
          if (remaining.length === 0) stmtDeleteAttachmentTrash.run(vaultId, row.batch_id);
          else stmtUpdateAttachmentTrash.run(JSON.stringify(remaining), vaultId, row.batch_id);
        }
        return restored;
      });
    },

    getTemplates({ vaultId }) {
      return readKv(vaultId, 'templates', { customTemplates: [], hiddenLibraryTemplateIds: [] });
    },

    setTemplates({ vaultId, data }) {
      return writeKv(vaultId, 'templates', data);
    },

    getSavedSearches({ vaultId }) {
      return readKv(vaultId, 'savedSearches', []);
    },

    setSavedSearches({ vaultId, data }) {
      return writeKv(vaultId, 'savedSearches', data);
    },

    getPreferences({ vaultId }) {
      return readKv(vaultId, 'preferences', {});
    },

    setPreferences({ vaultId, data }) {
      return runInTransaction(() => {
        const next = { ...readKv(vaultId, 'preferences', {}), ...clone(data) };
        return writeKv(vaultId, 'preferences', next);
      });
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

    upsertNoteIndex({ vaultId, entry }) {
      runInTransaction(() => {
        stmtUpsertNoteIndex.run(
          entry.noteId,
          vaultId,
          entry.path,
          entry.title,
          entry.category,
          JSON.stringify(entry.tags || []),
          JSON.stringify(entry.props || []),
          entry.pinned ? 1 : 0,
          entry.favorite ? 1 : 0,
          entry.locked ? 1 : 0,
          bindValue(entry.date ?? null),
          entry.excerpt || '',
          JSON.stringify(entry.links || []),
          JSON.stringify(entry.attachmentRefs || []),
          entry.indexedVersion,
        );
        stmtDeleteFtsByNote.run(vaultId, entry.noteId);
        stmtInsertFts.run(
          entry.noteId,
          vaultId,
          entry.path,
          entry.ftsTitle || '',
          entry.ftsTags || '',
          entry.ftsBody || '',
        );
      });
    },

    deleteNoteIndex({ vaultId, noteId }) {
      runInTransaction(() => deleteIndexRows(vaultId, noteId));
    },

    listStaleNotes({ vaultId }) {
      return stmtListStaleNotes.all(vaultId).map((row) => ({
        ...mapNote(row),
        color: row.color ?? null,
        lastOpened: row.last_opened ?? null,
      }));
    },

    pruneOrphanIndexEntries({ vaultId }) {
      runInTransaction(() => {
        for (const row of stmtListOrphanIndexIds.all(vaultId)) {
          deleteIndexRows(vaultId, row.note_id);
        }
      });
    },

    listIndexedNotes({ vaultId }) {
      const indexRows = new Map(stmtListNoteIndex.all(vaultId).map((r) => [r.note_id, r]));
      const noteRows = stmtListAllNotesWithExtras.all(vaultId);
      const out = [];
      for (const n of noteRows) {
        const idxRow = indexRows.get(n.id);
        if (!idxRow) continue;
        out.push(hydrateNoteFromIndexRow(idxRow, {
          ...mapNote(n),
          color: n.color ?? null,
          lastOpened: n.last_opened ?? null,
        }));
      }
      return out;
    },

    searchFtsNoteIds({ vaultId, terms }) {
      if (!Array.isArray(terms) || terms.length === 0) return null;
      const trigramTerms = terms.filter((t) => t.length >= 3);
      const shortTerms = terms.filter((t) => t.length > 0 && t.length < 3);

      let matched = null;
      if (trigramTerms.length > 0) {
        const ftsQuery = trigramTerms.map(quoteFtsTerm).join(' AND ');
        const rows = db.prepare('SELECT note_id FROM notes_fts WHERE vault_id = ? AND notes_fts MATCH ?').all(vaultId, ftsQuery);
        matched = new Set(rows.map((r) => r.note_id));
      }
      for (const term of shortTerms) {
        const like = `%${escapeLikePattern(term)}%`;
        const rows = db.prepare(
          "SELECT note_id FROM notes_fts WHERE vault_id = ? AND (path LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')",
        ).all(vaultId, like, like, like, like);
        const ids = new Set(rows.map((r) => r.note_id));
        matched = matched === null ? ids : new Set([...matched].filter((id) => ids.has(id)));
      }
      return matched ? [...matched] : null;
    },

    listReferencedVersionsAndBlobs() {
      const versionSet = new Set();
      for (const r of db.prepare('SELECT vault_id, note_id, version FROM note_versions').all()) {
        versionSet.add(`${r.vault_id}/${r.note_id}/${r.version}`);
      }
      for (const r of db.prepare('SELECT vault_id, id, current_version FROM notes').all()) {
        versionSet.add(`${r.vault_id}/${r.id}/${r.current_version}`);
      }
      for (const r of db.prepare('SELECT vault_id, id, current_version FROM trashed_notes').all()) {
        versionSet.add(`${r.vault_id}/${r.id}/${r.current_version}`);
      }
      const blobSet = new Set();
      for (const r of db.prepare('SELECT vault_id, blob_id FROM attachments').all()) {
        blobSet.add(`${r.vault_id}/${r.blob_id}`);
      }
      for (const r of db.prepare('SELECT vault_id, items_json FROM attachment_trash').all()) {
        try {
          for (const item of JSON.parse(r.items_json || '[]')) {
            if (item?.blobId) blobSet.add(`${r.vault_id}/${item.blobId}`);
          }
        } catch { /* ignore malformed row */ }
      }
      return {
        isVersionReferenced: ({ vaultId, noteId, version }) => versionSet.has(`${vaultId}/${noteId}/${version}`),
        isBlobReferenced: ({ vaultId, blobId }) => blobSet.has(`${vaultId}/${blobId}`),
      };
    },

    purgeExpiredAttachmentTrash({ cutoffMs }) {
      return runInTransaction(() => {
        const rows = db.prepare('SELECT vault_id, batch_id, items_json FROM attachment_trash WHERE deleted_at < ?').all(cutoffMs);
        const removedBlobIds = [];
        for (const row of rows) {
          try {
            for (const item of JSON.parse(row.items_json || '[]')) {
              if (item?.blobId) removedBlobIds.push({ vaultId: row.vault_id, blobId: item.blobId });
            }
          } catch { /* ignore */ }
          stmtDeleteAttachmentTrash.run(row.vault_id, row.batch_id);
        }
        return removedBlobIds;
      });
    },
  };
}
