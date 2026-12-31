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
    INSERT INTO note_index (note_id, vault_id, path, title, category, tags_json, props_json, pinned, favorite, locked, date, due, todo, todo_completed, tasks_open, tasks_done, source_url, excerpt, links_json, attachment_refs_json, indexed_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      due = excluded.due,
      todo = excluded.todo,
      todo_completed = excluded.todo_completed,
      tasks_open = excluded.tasks_open,
      tasks_done = excluded.tasks_done,
      source_url = excluded.source_url,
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
    db.prepare('DELETE FROM note_shares WHERE vault_id = ? AND note_id = ?').run(vaultId, noteId);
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
        db.prepare('DELETE FROM note_shares WHERE vault_id = ? AND note_id = ?').run(vaultId, noteId);
        db.prepare('DELETE FROM note_user_shares WHERE owner_vault_id = ? AND note_id = ?').run(vaultId, noteId);
        db.prepare('DELETE FROM note_comments WHERE vault_id = ? AND note_id = ?').run(vaultId, noteId);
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
        db.prepare('DELETE FROM note_user_shares WHERE owner_vault_id = ? AND note_id = ?').run(vaultId, noteId);
        db.prepare('DELETE FROM note_comments WHERE vault_id = ? AND note_id = ?').run(vaultId, noteId);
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
        // Update shared folder paths and attachment paths under the renamed folder.
        const folderShares = db.prepare('SELECT id, folder_path FROM folder_shares WHERE owner_vault_id = ?').all(vaultId);
        const stmtUpdateShareFolder = db.prepare('UPDATE folder_shares SET folder_path = ? WHERE id = ?');
        for (const s of folderShares) {
          if (s.folder_path === oldPath) stmtUpdateShareFolder.run(newPath, s.id);
          else if (s.folder_path.startsWith(prefix)) stmtUpdateShareFolder.run(`${newPrefix}${s.folder_path.slice(prefix.length)}`, s.id);
        }
        const pubShares = db.prepare('SELECT token, folder_path FROM folder_public_shares WHERE vault_id = ?').all(vaultId);
        const stmtUpdatePubShare = db.prepare('UPDATE folder_public_shares SET folder_path = ? WHERE token = ?');
        for (const ps of pubShares) {
          if (ps.folder_path === oldPath) stmtUpdatePubShare.run(newPath, ps.token);
          else if (ps.folder_path.startsWith(prefix)) stmtUpdatePubShare.run(`${newPrefix}${ps.folder_path.slice(prefix.length)}`, ps.token);
        }
        for (const att of stmtListAttachments.all(vaultId)) {
          if (att.path.startsWith(prefix)) {
            const nextAttPath = `${newPrefix}${att.path.slice(prefix.length)}`;
            const nextMeta = { ...mapAttachment(att), path: nextAttPath, modified: now };
            stmtUpdateAttachment.run(nextAttPath, att.name, now, JSON.stringify(nextMeta), vaultId, att.id);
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
        for (const cfg of stmtGetFolderConfigs.all(vaultId)) {
          if (cfg.path === path || cfg.path.startsWith(prefix)) stmtDeleteFolderConfig.run(vaultId, cfg.path);
        }
        // Revoke shared-folder access so recreating the same folder path never leaks future notes.
        db.prepare('DELETE FROM folder_shares WHERE owner_vault_id = ? AND (folder_path = ? OR folder_path LIKE ?)').run(vaultId, path, `${path}/%`);
        db.prepare('DELETE FROM folder_public_shares WHERE vault_id = ? AND (folder_path = ? OR folder_path LIKE ?)').run(vaultId, path, `${path}/%`);
        // Trash attachments residing under the deleted folder.
        const movedAtts = [];
        for (const att of stmtListAttachments.all(vaultId)) {
          if (att.path.startsWith(prefix)) {
            stmtDeleteAttachment.run(vaultId, att.id);
            movedAtts.push({ ...mapAttachment(att), deletedAt: now });
          }
        }
        if (movedAtts.length > 0) {
          stmtInsertAttachmentTrash.run(vaultId, `folder-${now}-${Math.random().toString(36).slice(2, 8)}`, now, JSON.stringify(movedAtts));
        }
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
          bindValue(entry.due ?? null),
          entry.todo ? 1 : 0,
          entry.todoCompleted ? 1 : 0,
          Number(entry.tasksOpen ?? 0),
          Number(entry.tasksDone ?? 0),
          bindValue(entry.sourceUrl ?? null),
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

    listAllVaults() {
      return db.prepare('SELECT id, user_id FROM vaults').all().map((r) => ({ id: r.id, userId: r.user_id }));
    },

    // --- App KV (VAPID keys, etc.) ---
    getAppKv(key, fallback = null) {
      const row = db.prepare('SELECT value_json FROM app_kv WHERE key = ?').get(key);
      if (!row) return fallback;
      try { return JSON.parse(row.value_json); } catch { return fallback; }
    },

    setAppKv(key, value) {
      db.prepare('INSERT INTO app_kv (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(key, JSON.stringify(value));
      return value;
    },

    getVaultKv({ vaultId, key }, fallback = null) {
      const row = stmtGetKv.get(vaultId, key);
      if (!row) return fallback;
      try { return JSON.parse(row.value_json); } catch { return fallback; }
    },

    setVaultKv({ vaultId, key, value }) {
      stmtSetKv.run(vaultId, key, JSON.stringify(value));
      return value;
    },

    // --- Web Push Subscriptions & Sent Reminders ---
    upsertPushSubscription({ id, userId, endpoint, p256dh, auth, userAgent = null, now }) {
      assertNow(now);
      db.prepare(`
        INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET
          user_id = excluded.user_id,
          p256dh = excluded.p256dh,
          auth = excluded.auth,
          user_agent = excluded.user_agent
      `).run(id, userId, endpoint, p256dh, auth, bindValue(userAgent), now);
      return { id, userId, endpoint, p256dh, auth, userAgent, createdAt: now };
    },

    deletePushSubscription({ userId, endpoint }) {
      if (userId) {
        db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
      } else {
        db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
      }
    },

    listPushSubscriptionsForUser(userId) {
      return db.prepare('SELECT id, user_id, endpoint, p256dh, auth, user_agent, created_at FROM push_subscriptions WHERE user_id = ?').all(userId).map((r) => ({
        id: r.id, userId: r.user_id, endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth, userAgent: r.user_agent, createdAt: r.created_at,
      }));
    },

    hasSentReminder({ vaultId, noteId, dueValue }) {
      return Boolean(db.prepare('SELECT 1 FROM sent_reminders WHERE vault_id = ? AND note_id = ? AND due_value = ?').get(vaultId, noteId, dueValue));
    },

    markReminderSent({ vaultId, noteId, dueValue, now }) {
      assertNow(now);
      db.prepare('INSERT OR REPLACE INTO sent_reminders (vault_id, note_id, due_value, sent_at) VALUES (?, ?, ?, ?)').run(vaultId, noteId, dueValue, now);
    },

    // --- Public Note Shares ---
    upsertNoteShare({ token, vaultId, noteId, now, expiresAt = null, passwordHash = null, lang = 'ru' }) {
      assertNow(now);
      const safeLang = lang === 'en' ? 'en' : 'ru';
      return runInTransaction(() => {
        const existing = db.prepare('SELECT token FROM note_shares WHERE vault_id = ? AND note_id = ?').get(vaultId, noteId);
        const finalToken = existing?.token || token;
        db.prepare(`
          INSERT INTO note_shares (token, vault_id, note_id, created_at, expires_at, password_hash, lang)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(note_id) DO UPDATE SET
            expires_at = excluded.expires_at,
            password_hash = excluded.password_hash,
            lang = excluded.lang
        `).run(finalToken, vaultId, noteId, now, bindValue(expiresAt), bindValue(passwordHash), safeLang);
        return {
          token: finalToken,
          vaultId,
          noteId,
          createdAt: now,
          expiresAt,
          passwordHash,
          hasPassword: Boolean(passwordHash),
          lang: safeLang,
        };
      });
    },

    findNoteShareByNoteId({ vaultId, noteId }) {
      const r = db.prepare('SELECT token, vault_id, note_id, created_at, expires_at, password_hash, lang FROM note_shares WHERE vault_id = ? AND note_id = ?').get(vaultId, noteId);
      if (!r) return null;
      return { token: r.token, vaultId: r.vault_id, noteId: r.note_id, createdAt: r.created_at, expiresAt: r.expires_at, passwordHash: r.password_hash, hasPassword: Boolean(r.password_hash), lang: r.lang === 'en' ? 'en' : 'ru' };
    },

    findNoteShareByToken(token) {
      const r = db.prepare('SELECT token, vault_id, note_id, created_at, expires_at, password_hash, lang FROM note_shares WHERE token = ?').get(token);
      if (!r) return null;
      return { token: r.token, vaultId: r.vault_id, noteId: r.note_id, createdAt: r.created_at, expiresAt: r.expires_at, passwordHash: r.password_hash, hasPassword: Boolean(r.password_hash), lang: r.lang === 'en' ? 'en' : 'ru' };
    },

    deleteNoteShareByNoteId({ vaultId, noteId }) {
      db.prepare('DELETE FROM note_shares WHERE vault_id = ? AND note_id = ?').run(vaultId, noteId);
    },

    // --- Shared Folders Between Users ---
    upsertFolderShare({ id, ownerVaultId, ownerUserId, ownerEmail, folderPath, targetUserId, targetEmail, permission, now }) {
      assertNow(now);
      db.prepare(`
        INSERT INTO folder_shares (id, owner_vault_id, owner_user_id, owner_email, folder_path, target_user_id, target_email, permission, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(owner_vault_id, folder_path, target_user_id) DO UPDATE SET
          permission = excluded.permission,
          owner_email = excluded.owner_email,
          target_email = excluded.target_email
      `).run(id, ownerVaultId, ownerUserId, ownerEmail, folderPath, targetUserId, targetEmail, permission, now);
      const r = db.prepare('SELECT * FROM folder_shares WHERE owner_vault_id = ? AND folder_path = ? AND target_user_id = ?').get(ownerVaultId, folderPath, targetUserId);
      return {
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        folderPath: r.folder_path, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      };
    },

    updateFolderSharePermission({ shareId, ownerUserId, permission }) {
      const info = db.prepare('UPDATE folder_shares SET permission = ? WHERE id = ? AND owner_user_id = ?').run(permission, shareId, ownerUserId);
      if (Number(info.changes ?? 0) === 0) return null;
      const r = db.prepare('SELECT * FROM folder_shares WHERE id = ?').get(shareId);
      if (!r) return null;
      return {
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        folderPath: r.folder_path, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      };
    },

    listOutgoingFolderShares(ownerUserId) {
      return db.prepare('SELECT * FROM folder_shares WHERE owner_user_id = ? ORDER BY created_at DESC').all(ownerUserId).map((r) => ({
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        folderPath: r.folder_path, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      }));
    },

    listIncomingFolderShares(targetUserId) {
      return db.prepare('SELECT * FROM folder_shares WHERE target_user_id = ? ORDER BY created_at DESC').all(targetUserId).map((r) => ({
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        folderPath: r.folder_path, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      }));
    },

    findFolderShareById(shareId) {
      const r = db.prepare('SELECT * FROM folder_shares WHERE id = ?').get(shareId);
      if (!r) return null;
      return {
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        folderPath: r.folder_path, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      };
    },

    deleteFolderShare({ shareId, userId }) {
      const info = db.prepare('DELETE FROM folder_shares WHERE id = ? AND (owner_user_id = ? OR target_user_id = ?)').run(shareId, userId, userId);
      return Number(info.changes ?? 0) > 0;
    },

    listFolderSharesCoveringPath({ ownerVaultId, notePath }) {
      const p = String(notePath || '');
      return db.prepare('SELECT * FROM folder_shares WHERE owner_vault_id = ? ORDER BY created_at DESC').all(ownerVaultId)
        .filter((r) => p.startsWith(`${r.folder_path}/`))
        .map((r) => ({
          id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
          folderPath: r.folder_path, targetUserId: r.target_user_id, targetEmail: r.target_email,
          permission: r.permission, createdAt: r.created_at,
        }));
    },

    // --- Shared Individual Notes Between Users ---
    upsertNoteUserShare({ id, ownerVaultId, ownerUserId, ownerEmail, noteId, targetUserId, targetEmail, permission, now }) {
      assertNow(now);
      db.prepare(`
        INSERT INTO note_user_shares (id, owner_vault_id, owner_user_id, owner_email, note_id, target_user_id, target_email, permission, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(owner_vault_id, note_id, target_user_id) DO UPDATE SET
          permission = excluded.permission,
          owner_email = excluded.owner_email,
          target_email = excluded.target_email
      `).run(id, ownerVaultId, ownerUserId, ownerEmail, noteId, targetUserId, targetEmail, permission, now);
      const r = db.prepare('SELECT * FROM note_user_shares WHERE owner_vault_id = ? AND note_id = ? AND target_user_id = ?').get(ownerVaultId, noteId, targetUserId);
      return {
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        noteId: r.note_id, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      };
    },

    updateNoteUserSharePermission({ shareId, ownerUserId, permission }) {
      const info = db.prepare('UPDATE note_user_shares SET permission = ? WHERE id = ? AND owner_user_id = ?').run(permission, shareId, ownerUserId);
      if (Number(info.changes ?? 0) === 0) return null;
      const r = db.prepare('SELECT * FROM note_user_shares WHERE id = ?').get(shareId);
      if (!r) return null;
      return {
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        noteId: r.note_id, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      };
    },

    listOutgoingNoteUserShares(ownerUserId) {
      return db.prepare('SELECT * FROM note_user_shares WHERE owner_user_id = ? ORDER BY created_at DESC').all(ownerUserId).map((r) => ({
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        noteId: r.note_id, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      }));
    },

    listIncomingNoteUserShares(targetUserId) {
      return db.prepare('SELECT * FROM note_user_shares WHERE target_user_id = ? ORDER BY created_at DESC').all(targetUserId).map((r) => ({
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        noteId: r.note_id, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      }));
    },

    listNoteUserSharesForNote({ ownerVaultId, noteId }) {
      return db.prepare('SELECT * FROM note_user_shares WHERE owner_vault_id = ? AND note_id = ? ORDER BY created_at DESC').all(ownerVaultId, noteId).map((r) => ({
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        noteId: r.note_id, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      }));
    },

    findNoteUserShareById(shareId) {
      const r = db.prepare('SELECT * FROM note_user_shares WHERE id = ?').get(shareId);
      if (!r) return null;
      return {
        id: r.id, ownerVaultId: r.owner_vault_id, ownerUserId: r.owner_user_id, ownerEmail: r.owner_email,
        noteId: r.note_id, targetUserId: r.target_user_id, targetEmail: r.target_email,
        permission: r.permission, createdAt: r.created_at,
      };
    },

    deleteNoteUserShare({ shareId, userId }) {
      const info = db.prepare('DELETE FROM note_user_shares WHERE id = ? AND (owner_user_id = ? OR target_user_id = ?)').run(shareId, userId, userId);
      return Number(info.changes ?? 0) > 0;
    },

    deleteNoteUserSharesForNote({ ownerVaultId, noteId }) {
      db.prepare('DELETE FROM note_user_shares WHERE owner_vault_id = ? AND note_id = ?').run(ownerVaultId, noteId);
    },

    // --- Notifications (Inbox) ---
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
      db.prepare(`
        INSERT INTO notifications (
          id, user_id, kind, actor_email, note_id, note_title, share_id, note_share_id, folder_path, excerpt, read_at, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      `).run(
        id,
        userId,
        String(kind || ''),
        String(actorEmail || ''),
        bindValue(noteId ?? null),
        String(noteTitle || ''),
        bindValue(shareId ?? null),
        bindValue(noteShareId ?? null),
        String(folderPath || ''),
        String(excerpt || ''),
        now,
      );
      return {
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
    },

    listNotifications({ userId, unreadOnly = false, limit = 50 }) {
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const rows = unreadOnly
        ? db.prepare('SELECT * FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC, id ASC LIMIT ?').all(userId, safeLimit)
        : db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id ASC LIMIT ?').all(userId, safeLimit);
      return rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        kind: r.kind,
        actorEmail: r.actor_email || '',
        noteId: r.note_id ?? null,
        noteTitle: r.note_title || '',
        shareId: r.share_id ?? null,
        noteShareId: r.note_share_id ?? null,
        folderPath: r.folder_path || '',
        excerpt: r.excerpt || '',
        readAt: r.read_at ?? null,
        createdAt: r.created_at,
      }));
    },

    countUnreadNotifications(userId) {
      const row = db.prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId);
      return Number(row?.cnt ?? 0);
    },

    markNotificationRead({ userId, notificationId, now }) {
      assertNow(now);
      const existing = db.prepare('SELECT * FROM notifications WHERE user_id = ? AND id = ?').get(userId, notificationId);
      if (!existing) return null;
      const readAt = existing.read_at ?? now;
      if (existing.read_at === null || existing.read_at === undefined) {
        db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND id = ?').run(readAt, userId, notificationId);
      }
      return {
        id: existing.id,
        userId: existing.user_id,
        kind: existing.kind,
        actorEmail: existing.actor_email || '',
        noteId: existing.note_id ?? null,
        noteTitle: existing.note_title || '',
        shareId: existing.share_id ?? null,
        noteShareId: existing.note_share_id ?? null,
        folderPath: existing.folder_path || '',
        excerpt: existing.excerpt || '',
        readAt,
        createdAt: existing.created_at,
      };
    },

    markAllNotificationsRead({ userId, now }) {
      assertNow(now);
      const info = db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now, userId);
      return Number(info.changes ?? 0);
    },

    // --- Threaded Note Comments ---
    listNoteComments({ vaultId, noteId }) {
      return db.prepare('SELECT * FROM note_comments WHERE vault_id = ? AND note_id = ? ORDER BY created_at ASC, id ASC').all(vaultId, noteId).map((r) => ({
        id: r.id, vaultId: r.vault_id, noteId: r.note_id, parentId: r.parent_id ?? null,
        authorUserId: r.author_user_id, authorEmail: r.author_email, quote: r.quote || '', body: r.body,
        resolvedAt: r.resolved_at ?? null, resolvedBy: r.resolved_by ?? null,
        createdAt: r.created_at, updatedAt: r.updated_at,
      }));
    },

    findNoteCommentById({ vaultId, commentId }) {
      const r = db.prepare('SELECT * FROM note_comments WHERE vault_id = ? AND id = ?').get(vaultId, commentId);
      if (!r) return null;
      return {
        id: r.id, vaultId: r.vault_id, noteId: r.note_id, parentId: r.parent_id ?? null,
        authorUserId: r.author_user_id, authorEmail: r.author_email, quote: r.quote || '', body: r.body,
        resolvedAt: r.resolved_at ?? null, resolvedBy: r.resolved_by ?? null,
        createdAt: r.created_at, updatedAt: r.updated_at,
      };
    },

    countOpenNoteComments({ vaultId, noteId }) {
      const row = db.prepare(
        'SELECT COUNT(*) AS cnt FROM note_comments WHERE vault_id = ? AND note_id = ? AND parent_id IS NULL AND resolved_at IS NULL',
      ).get(vaultId, noteId);
      return Number(row?.cnt ?? 0);
    },

    createNoteComment({ id, vaultId, noteId, parentId = null, authorUserId, authorEmail, quote = '', body, now }) {
      assertNow(now);
      db.prepare(`
        INSERT INTO note_comments (id, vault_id, note_id, parent_id, author_user_id, author_email, quote, body, resolved_at, resolved_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
      `).run(id, vaultId, noteId, bindValue(parentId), authorUserId, authorEmail, String(quote || ''), String(body || ''), now, now);
      return {
        id, vaultId, noteId, parentId: parentId ?? null,
        authorUserId, authorEmail, quote: String(quote || ''), body: String(body || ''),
        resolvedAt: null, resolvedBy: null, createdAt: now, updatedAt: now,
      };
    },

    updateNoteComment({ vaultId, commentId, body, resolvedAt, resolvedBy, now }) {
      assertNow(now);
      const existing = db.prepare('SELECT * FROM note_comments WHERE vault_id = ? AND id = ?').get(vaultId, commentId);
      if (!existing) return null;
      const nextBody = body !== undefined ? String(body) : existing.body;
      const nextResolvedAt = resolvedAt !== undefined ? resolvedAt : existing.resolved_at;
      const nextResolvedBy = resolvedBy !== undefined ? resolvedBy : existing.resolved_by;
      db.prepare(`
        UPDATE note_comments SET body = ?, resolved_at = ?, resolved_by = ?, updated_at = ?
        WHERE vault_id = ? AND id = ?
      `).run(nextBody, bindValue(nextResolvedAt), bindValue(nextResolvedBy), now, vaultId, commentId);
      return {
        id: existing.id, vaultId: existing.vault_id, noteId: existing.note_id, parentId: existing.parent_id ?? null,
        authorUserId: existing.author_user_id, authorEmail: existing.author_email, quote: existing.quote || '', body: nextBody,
        resolvedAt: nextResolvedAt ?? null, resolvedBy: nextResolvedBy ?? null, createdAt: existing.created_at, updatedAt: now,
      };
    },

    deleteNoteComment({ vaultId, commentId }) {
      return runInTransaction(() => {
        db.prepare('DELETE FROM note_comments WHERE vault_id = ? AND parent_id = ?').run(vaultId, commentId);
        const info = db.prepare('DELETE FROM note_comments WHERE vault_id = ? AND id = ?').run(vaultId, commentId);
        return Number(info.changes ?? 0) > 0;
      });
    },

    // --- Public Folder Mini-Sites ---
    upsertFolderPublicShare({ token, vaultId, folderPath, title = '', allowCopy = true, now, expiresAt = null, passwordHash = null, lang = 'ru', customDomain = null }) {
      assertNow(now);
      const safeLang = lang === 'en' ? 'en' : 'ru';
      const safeDomain = customDomain ? String(customDomain).trim().toLowerCase() : null;
      return runInTransaction(() => {
        const existing = db.prepare('SELECT token FROM folder_public_shares WHERE vault_id = ? AND folder_path = ?').get(vaultId, folderPath);
        const finalToken = existing?.token || token;
        db.prepare(`
          INSERT INTO folder_public_shares (token, vault_id, folder_path, title, allow_copy, created_at, expires_at, password_hash, lang, custom_domain)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(vault_id, folder_path) DO UPDATE SET
            title = excluded.title,
            allow_copy = excluded.allow_copy,
            expires_at = excluded.expires_at,
            password_hash = excluded.password_hash,
            lang = excluded.lang,
            custom_domain = excluded.custom_domain
        `).run(finalToken, vaultId, folderPath, String(title || ''), allowCopy ? 1 : 0, now, bindValue(expiresAt), bindValue(passwordHash), safeLang, bindValue(safeDomain));
        return {
          token: finalToken, vaultId, folderPath, title: String(title || ''),
          allowCopy: Boolean(allowCopy), createdAt: now, expiresAt: expiresAt ?? null,
          passwordHash: passwordHash ?? null, hasPassword: Boolean(passwordHash),
          lang: safeLang, customDomain: safeDomain,
        };
      });
    },

    findFolderPublicShareByPath({ vaultId, folderPath }) {
      const r = db.prepare('SELECT * FROM folder_public_shares WHERE vault_id = ? AND folder_path = ?').get(vaultId, folderPath);
      if (!r) return null;
      return {
        token: r.token, vaultId: r.vault_id, folderPath: r.folder_path, title: r.title || '',
        allowCopy: Boolean(r.allow_copy), createdAt: r.created_at, expiresAt: r.expires_at ?? null,
        passwordHash: r.password_hash ?? null, hasPassword: Boolean(r.password_hash),
        lang: r.lang === 'en' ? 'en' : 'ru', customDomain: r.custom_domain || null,
      };
    },

    findFolderPublicShareByToken(token) {
      const r = db.prepare('SELECT * FROM folder_public_shares WHERE token = ?').get(token);
      if (!r) return null;
      return {
        token: r.token, vaultId: r.vault_id, folderPath: r.folder_path, title: r.title || '',
        allowCopy: Boolean(r.allow_copy), createdAt: r.created_at, expiresAt: r.expires_at ?? null,
        passwordHash: r.password_hash ?? null, hasPassword: Boolean(r.password_hash),
        lang: r.lang === 'en' ? 'en' : 'ru', customDomain: r.custom_domain || null,
      };
    },

    findFolderPublicShareByDomain(domain) {
      const clean = String(domain || '').trim().toLowerCase();
      if (!clean) return null;
      const r = db.prepare('SELECT * FROM folder_public_shares WHERE custom_domain = ?').get(clean);
      if (!r) return null;
      return {
        token: r.token, vaultId: r.vault_id, folderPath: r.folder_path, title: r.title || '',
        allowCopy: Boolean(r.allow_copy), createdAt: r.created_at, expiresAt: r.expires_at ?? null,
        passwordHash: r.password_hash ?? null, hasPassword: Boolean(r.password_hash),
        lang: r.lang === 'en' ? 'en' : 'ru', customDomain: r.custom_domain || null,
      };
    },

    listFolderPublicShares(vaultId) {
      return db.prepare('SELECT * FROM folder_public_shares WHERE vault_id = ? ORDER BY created_at DESC').all(vaultId).map((r) => ({
        token: r.token, vaultId: r.vault_id, folderPath: r.folder_path, title: r.title || '',
        allowCopy: Boolean(r.allow_copy), createdAt: r.created_at, expiresAt: r.expires_at ?? null,
        passwordHash: r.password_hash ?? null, hasPassword: Boolean(r.password_hash),
        lang: r.lang === 'en' ? 'en' : 'ru', customDomain: r.custom_domain || null,
      }));
    },

    deleteFolderPublicShareByPath({ vaultId, folderPath }) {
      const info = db.prepare('DELETE FROM folder_public_shares WHERE vault_id = ? AND folder_path = ?').run(vaultId, folderPath);
      return Number(info.changes ?? 0) > 0;
    },

    // --- Inbound Email-to-Note Tokens ---
    getInboundEmailConfig(userId) {
      const r = db.prepare('SELECT * FROM inbound_email_tokens WHERE user_id = ?').get(userId);
      if (!r) return null;
      return {
        userId: r.user_id, tokenHash: r.token_hash, tokenPrefix: r.token_prefix,
        folder: r.folder, enabled: Boolean(r.enabled), createdAt: r.created_at, updatedAt: r.updated_at,
      };
    },

    upsertInboundEmailConfig({ userId, tokenHash, tokenPrefix, folder, enabled, now }) {
      assertNow(now);
      db.prepare(`
        INSERT INTO inbound_email_tokens (user_id, token_hash, token_prefix, folder, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          token_hash = excluded.token_hash,
          token_prefix = excluded.token_prefix,
          folder = excluded.folder,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `).run(userId, tokenHash, tokenPrefix, folder, enabled ? 1 : 0, now, now);
      return { userId, tokenHash, tokenPrefix, folder, enabled: Boolean(enabled), createdAt: now, updatedAt: now };
    },

    findInboundEmailByHash(tokenHash) {
      const r = db.prepare('SELECT * FROM inbound_email_tokens WHERE token_hash = ?').get(tokenHash);
      if (!r) return null;
      return {
        userId: r.user_id, tokenHash: r.token_hash, tokenPrefix: r.token_prefix,
        folder: r.folder, enabled: Boolean(r.enabled), createdAt: r.created_at, updatedAt: r.updated_at,
      };
    },

    // --- Attachment OCR / PDF Extraction FTS5 ---
    upsertAttachmentText({ vaultId, blobId, text, status, now }) {
      assertNow(now);
      runInTransaction(() => {
        db.prepare(`
          INSERT INTO attachment_text (vault_id, blob_id, extracted_text, status, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(vault_id, blob_id) DO UPDATE SET
            extracted_text = excluded.extracted_text,
            status = excluded.status,
            updated_at = excluded.updated_at
        `).run(vaultId, blobId, String(text || ''), String(status || 'ok'), now);
        db.prepare('DELETE FROM attachments_fts WHERE vault_id = ? AND blob_id = ?').run(vaultId, blobId);
        if (text) {
          db.prepare('INSERT INTO attachments_fts (blob_id, vault_id, text) VALUES (?, ?, ?)').run(blobId, vaultId, String(text));
        }
      });
    },

    getAttachmentText({ vaultId, blobId }) {
      const r = db.prepare('SELECT extracted_text, status, updated_at FROM attachment_text WHERE vault_id = ? AND blob_id = ?').get(vaultId, blobId);
      return r ? { text: r.extracted_text, status: r.status, updatedAt: r.updated_at } : null;
    },

    searchAttachmentFts({ vaultId, terms }) {
      if (!Array.isArray(terms) || terms.length === 0) return [];
      const trigramTerms = terms.filter((t) => t.length >= 3);
      const shortTerms = terms.filter((t) => t.length > 0 && t.length < 3);
      let matched = null;
      if (trigramTerms.length > 0) {
        const ftsQuery = trigramTerms.map(quoteFtsTerm).join(' AND ');
        const rows = db.prepare('SELECT blob_id FROM attachments_fts WHERE vault_id = ? AND attachments_fts MATCH ?').all(vaultId, ftsQuery);
        matched = new Set(rows.map((r) => r.blob_id));
      }
      for (const term of shortTerms) {
        const like = `%${escapeLikePattern(term)}%`;
        const rows = db.prepare("SELECT blob_id FROM attachments_fts WHERE vault_id = ? AND text LIKE ? ESCAPE '\\'").all(vaultId, like);
        const ids = new Set(rows.map((r) => r.blob_id));
        matched = matched === null ? ids : new Set([...matched].filter((id) => ids.has(id)));
      }
      if (!matched || matched.size === 0) return [];
      const out = [];
      for (const blobId of matched) {
        const row = db.prepare('SELECT extracted_text FROM attachment_text WHERE vault_id = ? AND blob_id = ?').get(vaultId, blobId);
        if (row) out.push({ blobId, text: row.extracted_text });
      }
      return out;
    },

    listAttachmentTextStats(vaultId) {
      const row = db.prepare("SELECT COUNT(*) AS cnt FROM attachment_text WHERE vault_id = ? AND status = 'ok'").get(vaultId);
      return { indexedCount: Number(row?.cnt ?? 0) };
    },
  };
}
