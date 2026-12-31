import { and, asc, desc, eq, like, notInArray, or, sql } from 'drizzle-orm';
import { CloudError } from '../../errors.js';
import {
  attachments,
  attachmentTrash,
  folderConfigs,
  folderPublicShares,
  folders,
  folderShares,
  noteComments,
  noteIndex,
  notes,
  noteShares,
  noteUserShares,
  noteVersions,
  trashedNotes,
  vaults,
} from '../schema.js';
import { assertNow, mapAttachment, mapNote, mapTrashedNote } from './helpers.js';

const MAX_NOTE_VERSIONS = 200;

export function createVaultNotesRepository(db) {
  async function ensureParentFolders(tx, vaultId, notePath) {
    const parts = notePath.split('/');
    if (parts.length <= 1) return;
    const values = [];
    for (let i = 1; i < parts.length; i += 1) {
      values.push({ vaultId, path: parts.slice(0, i).join('/') });
    }
    await tx.insert(folders).values(values).onConflictDoNothing();
  }

  async function recordVersion(tx, vaultId, noteId, version, createdAt, summary = '') {
    await tx.insert(noteVersions).values({ vaultId, noteId, version, createdAt, summary });
    const keep = await tx
      .select({ seq: noteVersions.seq })
      .from(noteVersions)
      .where(and(eq(noteVersions.vaultId, vaultId), eq(noteVersions.noteId, noteId)))
      .orderBy(desc(noteVersions.seq))
      .limit(MAX_NOTE_VERSIONS);
    if (keep.length < MAX_NOTE_VERSIONS) return [];
    const prunedRows = await tx
      .delete(noteVersions)
      .where(and(
        eq(noteVersions.vaultId, vaultId),
        eq(noteVersions.noteId, noteId),
        notInArray(noteVersions.seq, keep.map((k) => k.seq)),
      ))
      .returning({ version: noteVersions.version });
    return prunedRows.map((r) => r.version);
  }

  async function trashNoteInsideTx(tx, vaultId, noteId, now) {
    const [row] = await tx
      .select()
      .from(notes)
      .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
      .limit(1);
    if (!row) return null;
    await tx.delete(notes).where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)));
    await tx.delete(noteShares).where(and(eq(noteShares.vaultId, vaultId), eq(noteShares.noteId, noteId)));
    await tx.delete(noteIndex).where(and(eq(noteIndex.vaultId, vaultId), eq(noteIndex.noteId, noteId)));
    await tx
      .insert(trashedNotes)
      .values({
        id: row.id,
        vaultId,
        originalPath: row.path,
        currentVersion: row.currentVersion,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        deletedAt: now,
        color: row.color ?? null,
        lastOpened: row.lastOpened ?? null,
      })
      .onConflictDoUpdate({
        target: trashedNotes.id,
        set: {
          vaultId,
          originalPath: row.path,
          currentVersion: row.currentVersion,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          deletedAt: now,
          color: row.color ?? null,
          lastOpened: row.lastOpened ?? null,
        },
      });
    return {
      id: row.id,
      vaultId,
      path: row.path,
      originalPath: row.path,
      currentVersion: row.currentVersion,
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
      deletedAt: now,
      color: row.color ?? null,
      lastOpened: row.lastOpened === null || row.lastOpened === undefined ? null : Number(row.lastOpened),
    };
  }

  async function cleanupNoteDependents(tx, vaultId, noteId, { deletePublicShare = false } = {}) {
    if (deletePublicShare) {
      await tx.delete(noteShares).where(and(eq(noteShares.vaultId, vaultId), eq(noteShares.noteId, noteId)));
    }
    await tx.delete(noteUserShares).where(and(eq(noteUserShares.ownerVaultId, vaultId), eq(noteUserShares.noteId, noteId)));
    await tx.delete(noteComments).where(and(eq(noteComments.vaultId, vaultId), eq(noteComments.noteId, noteId)));
    await tx.delete(noteIndex).where(and(eq(noteIndex.vaultId, vaultId), eq(noteIndex.noteId, noteId)));
    await tx.delete(noteVersions).where(and(eq(noteVersions.vaultId, vaultId), eq(noteVersions.noteId, noteId)));
  }

  return {
    async ensureVault({ userId, vaultId }) {
      return db.transaction(async (tx) => {
        const [existing] = await tx.select().from(vaults).where(eq(vaults.userId, userId)).limit(1);
        if (existing) return { id: existing.id, userId: existing.userId };
        const [idTaken] = await tx.select().from(vaults).where(eq(vaults.id, vaultId)).limit(1);
        if (idTaken) throw new CloudError(409, 'vault_id_conflict', 'Vault id already belongs to another user');
        const [inserted] = await tx
          .insert(vaults)
          .values({ id: vaultId, userId })
          .onConflictDoNothing({ target: vaults.userId })
          .returning();
        if (inserted) return { id: inserted.id, userId: inserted.userId };
        const [raced] = await tx.select().from(vaults).where(eq(vaults.userId, userId)).limit(1);
        if (raced) return { id: raced.id, userId: raced.userId };
        throw new CloudError(409, 'vault_id_conflict', 'Vault id already belongs to another user');
      });
    },

    async listNotes({ vaultId, limit, offset }) {
      const [rows, [countRow]] = await Promise.all([
        db
          .select()
          .from(notes)
          .where(eq(notes.vaultId, vaultId))
          .orderBy(desc(notes.updatedAt), asc(notes.id))
          .limit(limit)
          .offset(offset),
        db.select({ cnt: sql`count(*)::int` }).from(notes).where(eq(notes.vaultId, vaultId)),
      ]);
      return { notes: rows.map(mapNote), total: Number(countRow?.cnt ?? 0) };
    },

    async listAllNotes({ vaultId }) {
      const rows = await db.select().from(notes).where(eq(notes.vaultId, vaultId));
      return rows.map(mapNote);
    },

    async findNote({ vaultId, noteId }) {
      const [row] = await db
        .select()
        .from(notes)
        .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
        .limit(1);
      return mapNote(row);
    },

    async findNoteByPath({ vaultId, path }) {
      const [row] = await db
        .select()
        .from(notes)
        .where(and(eq(notes.vaultId, vaultId), eq(notes.path, path)))
        .limit(1);
      return mapNote(row);
    },

    async insertNote({ vaultId, noteId, path, currentVersion, now, summary = 'created' }) {
      assertNow(now);
      return db.transaction(async (tx) => {
        const [existingByPath] = await tx
          .select()
          .from(notes)
          .where(and(eq(notes.vaultId, vaultId), eq(notes.path, path)))
          .limit(1);
        if (existingByPath) return { status: 'exists', note: mapNote(existingByPath) };
        const [existingById] = await tx.select({ id: notes.id }).from(notes).where(eq(notes.id, noteId)).limit(1);
        if (existingById) throw new CloudError(409, 'note_id_conflict', 'Note id already exists in this vault');
        const [inserted] = await tx
          .insert(notes)
          .values({
            id: noteId,
            vaultId,
            path,
            currentVersion,
            createdAt: now,
            updatedAt: now,
            color: null,
            lastOpened: null,
          })
          .onConflictDoNothing({ target: [notes.vaultId, notes.path] })
          .returning();
        if (!inserted) {
          const [raced] = await tx
            .select()
            .from(notes)
            .where(and(eq(notes.vaultId, vaultId), eq(notes.path, path)))
            .limit(1);
          if (raced) return { status: 'exists', note: mapNote(raced) };
          throw new CloudError(409, 'note_id_conflict', 'Note id already exists in this vault');
        }
        await ensureParentFolders(tx, vaultId, path);
        await recordVersion(tx, vaultId, noteId, currentVersion, now, summary);
        return { status: 'created', note: mapNote(inserted) };
      });
    },

    async compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now, summary = 'edited' }) {
      assertNow(now);
      return db.transaction(async (tx) => {
        const [updated] = await tx
          .update(notes)
          .set({ currentVersion: nextVersion, updatedAt: now })
          .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId), eq(notes.currentVersion, baseVersion)))
          .returning();
        if (!updated) {
          const [existing] = await tx
            .select()
            .from(notes)
            .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
            .limit(1);
          if (!existing) return { status: 'missing' };
          return { status: 'conflict', note: mapNote(existing) };
        }
        const prunedVersions = await recordVersion(tx, vaultId, noteId, nextVersion, now, summary);
        return { status: 'updated', note: mapNote(updated), prunedVersions };
      });
    },

    async updateNotePath({ vaultId, noteId, newPath, now }) {
      assertNow(now);
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(notes)
          .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
          .limit(1);
        if (!existing) return { status: 'missing' };
        const [taken] = await tx
          .select({ id: notes.id })
          .from(notes)
          .where(and(eq(notes.vaultId, vaultId), eq(notes.path, newPath)))
          .limit(1);
        if (taken && taken.id !== noteId) return { status: 'exists' };
        const oldPath = existing.path;
        const [updated] = await tx
          .update(notes)
          .set({ path: newPath, updatedAt: now })
          .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
          .returning();
        await tx.update(noteIndex).set({ path: newPath }).where(and(eq(noteIndex.vaultId, vaultId), eq(noteIndex.noteId, noteId)));
        await ensureParentFolders(tx, vaultId, newPath);
        const [cfg] = await tx
          .select()
          .from(folderConfigs)
          .where(and(eq(folderConfigs.vaultId, vaultId), eq(folderConfigs.path, oldPath)))
          .limit(1);
        if (cfg) {
          await tx.delete(folderConfigs).where(and(eq(folderConfigs.vaultId, vaultId), eq(folderConfigs.path, oldPath)));
          await tx
            .insert(folderConfigs)
            .values({ vaultId, path: newPath, icon: cfg.icon ?? null, color: cfg.color ?? null })
            .onConflictDoUpdate({
              target: [folderConfigs.vaultId, folderConfigs.path],
              set: { icon: cfg.icon ?? null, color: cfg.color ?? null },
            });
        }
        return { status: 'updated', note: mapNote(updated), oldPath };
      });
    },

    async setNoteColor({ vaultId, noteId, color }) {
      const nextColor = color || null;
      const [updated] = await db
        .update(notes)
        .set({ color: nextColor })
        .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
        .returning();
      return updated ? { ...mapNote(updated), color: nextColor } : null;
    },

    async touchNote({ vaultId, noteId, now }) {
      assertNow(now);
      const [updated] = await db
        .update(notes)
        .set({ lastOpened: now })
        .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
        .returning();
      return updated ? { ...mapNote(updated), lastOpened: now } : null;
    },

    async getNoteExtras({ vaultId, noteId }) {
      const [row] = await db
        .select({ color: notes.color, lastOpened: notes.lastOpened })
        .from(notes)
        .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
        .limit(1);
      return {
        color: row?.color ?? null,
        lastOpened: row?.lastOpened === null || row?.lastOpened === undefined ? null : Number(row.lastOpened),
      };
    },

    async listNoteVersions({ vaultId, noteId }) {
      const rows = await db
        .select({ version: noteVersions.version, createdAt: noteVersions.createdAt, summary: noteVersions.summary })
        .from(noteVersions)
        .where(and(eq(noteVersions.vaultId, vaultId), eq(noteVersions.noteId, noteId)))
        .orderBy(desc(noteVersions.seq))
        .limit(MAX_NOTE_VERSIONS);
      return rows.map((row) => ({
        version: row.version,
        createdAt: Number(row.createdAt),
        summary: row.summary,
      }));
    },

    async trashNote({ vaultId, noteId, now }) {
      assertNow(now);
      return db.transaction((tx) => trashNoteInsideTx(tx, vaultId, noteId, now));
    },

    async listTrashedNotes({ vaultId, limit = 200 }) {
      const rows = await db
        .select()
        .from(trashedNotes)
        .where(eq(trashedNotes.vaultId, vaultId))
        .orderBy(desc(trashedNotes.deletedAt), asc(trashedNotes.id))
        .limit(limit);
      return rows.map(mapTrashedNote);
    },

    async findTrashedNote({ vaultId, noteId }) {
      const [row] = await db
        .select()
        .from(trashedNotes)
        .where(and(eq(trashedNotes.vaultId, vaultId), eq(trashedNotes.id, noteId)))
        .limit(1);
      return mapTrashedNote(row);
    },

    async restoreTrashedNote({ vaultId, noteId, targetPath, now }) {
      assertNow(now);
      return db.transaction(async (tx) => {
        const [trashed] = await tx
          .select()
          .from(trashedNotes)
          .where(and(eq(trashedNotes.vaultId, vaultId), eq(trashedNotes.id, noteId)))
          .limit(1);
        if (!trashed) return { status: 'missing' };
        const [conflict] = await tx
          .select({ id: notes.id })
          .from(notes)
          .where(and(eq(notes.vaultId, vaultId), eq(notes.path, targetPath)))
          .limit(1);
        if (conflict) return { status: 'exists' };
        await tx.delete(trashedNotes).where(and(eq(trashedNotes.vaultId, vaultId), eq(trashedNotes.id, noteId)));
        await tx.insert(notes).values({
          id: trashed.id,
          vaultId,
          path: targetPath,
          currentVersion: trashed.currentVersion,
          createdAt: trashed.createdAt,
          updatedAt: now,
          color: trashed.color ?? null,
          lastOpened: trashed.lastOpened ?? null,
        });
        await ensureParentFolders(tx, vaultId, targetPath);
        return {
          status: 'restored',
          note: {
            id: trashed.id,
            vaultId,
            path: targetPath,
            currentVersion: trashed.currentVersion,
            createdAt: Number(trashed.createdAt),
            updatedAt: now,
            lastOpened: trashed.lastOpened === null || trashed.lastOpened === undefined ? null : Number(trashed.lastOpened),
            color: trashed.color ?? null,
          },
        };
      });
    },

    async deleteNotePermanently({ vaultId, noteId }) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(notes)
          .where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)))
          .limit(1);
        if (!existing) return null;
        const verRows = await tx
          .select({ version: noteVersions.version })
          .from(noteVersions)
          .where(and(eq(noteVersions.vaultId, vaultId), eq(noteVersions.noteId, noteId)));
        await tx.delete(notes).where(and(eq(notes.vaultId, vaultId), eq(notes.id, noteId)));
        await cleanupNoteDependents(tx, vaultId, noteId, { deletePublicShare: true });
        return {
          note: mapNote(existing),
          versions: [...new Set([existing.currentVersion, ...verRows.map((v) => v.version)])],
        };
      });
    },

    async deleteTrashedNotePermanently({ vaultId, noteId }) {
      return db.transaction(async (tx) => {
        const [trashed] = await tx
          .select()
          .from(trashedNotes)
          .where(and(eq(trashedNotes.vaultId, vaultId), eq(trashedNotes.id, noteId)))
          .limit(1);
        if (!trashed) return null;
        const verRows = await tx
          .select({ version: noteVersions.version })
          .from(noteVersions)
          .where(and(eq(noteVersions.vaultId, vaultId), eq(noteVersions.noteId, noteId)));
        await tx.delete(trashedNotes).where(and(eq(trashedNotes.vaultId, vaultId), eq(trashedNotes.id, noteId)));
        await cleanupNoteDependents(tx, vaultId, noteId);
        return {
          note: mapTrashedNote(trashed),
          versions: [...new Set([trashed.currentVersion, ...verRows.map((v) => v.version)])],
        };
      });
    },

    async listFolders({ vaultId }) {
      const [folderRows, noteRows] = await Promise.all([
        db.select({ path: folders.path }).from(folders).where(eq(folders.vaultId, vaultId)),
        db.select({ path: notes.path }).from(notes).where(eq(notes.vaultId, vaultId)),
      ]);
      const set = new Set(folderRows.map((r) => r.path));
      for (const note of noteRows) {
        const parts = note.path.split('/');
        for (let i = 1; i < parts.length; i += 1) {
          set.add(parts.slice(0, i).join('/'));
        }
      }
      return [...set].sort((a, b) => a.localeCompare(b));
    },

    async createFolder({ vaultId, path }) {
      const parts = path.split('/');
      const values = [];
      for (let i = 1; i <= parts.length; i += 1) {
        values.push({ vaultId, path: parts.slice(0, i).join('/') });
      }
      if (values.length > 0) await db.insert(folders).values(values).onConflictDoNothing();
      return path;
    },

    async renameFolder({ vaultId, oldPath, newPath, now }) {
      assertNow(now);
      const prefix = `${oldPath}/`;
      const newPrefix = `${newPath}/`;
      return db.transaction(async (tx) => {
        const allNotes = await tx.select().from(notes).where(eq(notes.vaultId, vaultId));
        const byPath = new Map(allNotes.map((n) => [n.path, n]));
        const renames = [];
        for (const note of allNotes) {
          if (note.path.startsWith(prefix)) {
            const target = `${newPrefix}${note.path.slice(prefix.length)}`;
            const conflict = byPath.get(target);
            if (conflict && conflict.id !== note.id) {
              throw new CloudError(409, 'note_exists', 'A note already exists at the destination path');
            }
            renames.push({ id: note.id, oldPath: note.path, newPath: target });
          }
        }
        for (const r of renames) {
          await tx
            .update(notes)
            .set({ path: `__renaming__/${r.id}`, updatedAt: now })
            .where(and(eq(notes.vaultId, vaultId), eq(notes.id, r.id)));
        }
        for (const r of renames) {
          await tx
            .update(notes)
            .set({ path: r.newPath, updatedAt: now })
            .where(and(eq(notes.vaultId, vaultId), eq(notes.id, r.id)));
          await tx
            .update(noteIndex)
            .set({ path: r.newPath })
            .where(and(eq(noteIndex.vaultId, vaultId), eq(noteIndex.noteId, r.id)));
        }

        const existingFolders = (await tx.select({ path: folders.path }).from(folders).where(eq(folders.vaultId, vaultId))).map((f) => f.path);
        const nextFolders = new Set();
        for (const f of existingFolders) {
          if (f === oldPath) nextFolders.add(newPath);
          else if (f.startsWith(prefix)) nextFolders.add(`${newPrefix}${f.slice(prefix.length)}`);
          else nextFolders.add(f);
        }
        nextFolders.add(newPath);
        await tx.delete(folders).where(eq(folders.vaultId, vaultId));
        await tx.insert(folders).values([...nextFolders].map((p) => ({ vaultId, path: p }))).onConflictDoNothing();

        const configs = await tx.select().from(folderConfigs).where(eq(folderConfigs.vaultId, vaultId));
        for (const cfg of configs) {
          if (cfg.path === oldPath || cfg.path.startsWith(prefix)) {
            await tx.delete(folderConfigs).where(and(eq(folderConfigs.vaultId, vaultId), eq(folderConfigs.path, cfg.path)));
          }
        }
        for (const cfg of configs) {
          if (cfg.path === oldPath) {
            await tx
              .insert(folderConfigs)
              .values({ vaultId, path: newPath, icon: cfg.icon ?? null, color: cfg.color ?? null })
              .onConflictDoUpdate({ target: [folderConfigs.vaultId, folderConfigs.path], set: { icon: cfg.icon ?? null, color: cfg.color ?? null } });
          } else if (cfg.path.startsWith(prefix)) {
            const targetCfg = `${newPrefix}${cfg.path.slice(prefix.length)}`;
            await tx
              .insert(folderConfigs)
              .values({ vaultId, path: targetCfg, icon: cfg.icon ?? null, color: cfg.color ?? null })
              .onConflictDoUpdate({ target: [folderConfigs.vaultId, folderConfigs.path], set: { icon: cfg.icon ?? null, color: cfg.color ?? null } });
          }
        }

        const fShares = await tx.select().from(folderShares).where(eq(folderShares.ownerVaultId, vaultId));
        for (const s of fShares) {
          if (s.folderPath === oldPath) {
            await tx.update(folderShares).set({ folderPath: newPath }).where(eq(folderShares.id, s.id));
          } else if (s.folderPath.startsWith(prefix)) {
            await tx.update(folderShares).set({ folderPath: `${newPrefix}${s.folderPath.slice(prefix.length)}` }).where(eq(folderShares.id, s.id));
          }
        }

        const pShares = await tx.select().from(folderPublicShares).where(eq(folderPublicShares.vaultId, vaultId));
        for (const ps of pShares) {
          if (ps.folderPath === oldPath) {
            await tx.update(folderPublicShares).set({ folderPath: newPath }).where(eq(folderPublicShares.token, ps.token));
          } else if (ps.folderPath.startsWith(prefix)) {
            await tx.update(folderPublicShares).set({ folderPath: `${newPrefix}${ps.folderPath.slice(prefix.length)}` }).where(eq(folderPublicShares.token, ps.token));
          }
        }

        const allAtts = await tx.select().from(attachments).where(eq(attachments.vaultId, vaultId));
        for (const att of allAtts) {
          if (att.path.startsWith(prefix)) {
            const nextAttPath = `${newPrefix}${att.path.slice(prefix.length)}`;
            const nextMeta = { ...mapAttachment(att), path: nextAttPath, modified: now };
            await tx
              .update(attachments)
              .set({ path: nextAttPath, updatedAt: now, metaJson: JSON.stringify(nextMeta) })
              .where(and(eq(attachments.vaultId, vaultId), eq(attachments.id, att.id)));
          }
        }
        return renames;
      });
    },

    async deleteFolder({ vaultId, path, now }) {
      assertNow(now);
      const prefix = `${path}/`;
      return db.transaction(async (tx) => {
        const trashed = [];
        const allNotes = await tx.select().from(notes).where(eq(notes.vaultId, vaultId));
        for (const note of allNotes) {
          if (note.path.startsWith(prefix)) {
            const t = await trashNoteInsideTx(tx, vaultId, note.id, now);
            if (t) trashed.push(t);
          }
        }
        const allFolders = await tx.select({ path: folders.path }).from(folders).where(eq(folders.vaultId, vaultId));
        for (const f of allFolders) {
          if (f.path === path || f.path.startsWith(prefix)) {
            await tx.delete(folders).where(and(eq(folders.vaultId, vaultId), eq(folders.path, f.path)));
          }
        }
        const allCfgs = await tx.select({ path: folderConfigs.path }).from(folderConfigs).where(eq(folderConfigs.vaultId, vaultId));
        for (const cfg of allCfgs) {
          if (cfg.path === path || cfg.path.startsWith(prefix)) {
            await tx.delete(folderConfigs).where(and(eq(folderConfigs.vaultId, vaultId), eq(folderConfigs.path, cfg.path)));
          }
        }
        await tx
          .delete(folderShares)
          .where(and(eq(folderShares.ownerVaultId, vaultId), or(eq(folderShares.folderPath, path), like(folderShares.folderPath, `${prefix}%`))));
        await tx
          .delete(folderPublicShares)
          .where(and(eq(folderPublicShares.vaultId, vaultId), or(eq(folderPublicShares.folderPath, path), like(folderPublicShares.folderPath, `${prefix}%`))));

        const movedAtts = [];
        const allAtts = await tx.select().from(attachments).where(eq(attachments.vaultId, vaultId));
        for (const att of allAtts) {
          if (att.path.startsWith(prefix)) {
            await tx.delete(attachments).where(and(eq(attachments.vaultId, vaultId), eq(attachments.id, att.id)));
            movedAtts.push({ ...mapAttachment(att), deletedAt: now });
          }
        }
        if (movedAtts.length > 0) {
          await tx.insert(attachmentTrash).values({
            vaultId,
            batchId: `folder-${now}-${Math.random().toString(36).slice(2, 8)}`,
            deletedAt: now,
            itemsJson: JSON.stringify(movedAtts),
          });
        }
        return trashed;
      });
    },

    async getFolderConfigs({ vaultId }) {
      const rows = await db.select().from(folderConfigs).where(eq(folderConfigs.vaultId, vaultId));
      const map = new Map();
      for (const row of rows) {
        map.set(row.path, { icon: row.icon ?? null, color: row.color ?? null });
      }
      return map;
    },

    async setFolderConfig({ vaultId, path, icon, color }) {
      return db.transaction(async (tx) => {
        const [prev] = await tx
          .select()
          .from(folderConfigs)
          .where(and(eq(folderConfigs.vaultId, vaultId), eq(folderConfigs.path, path)))
          .limit(1);
        const next = {
          icon: icon !== undefined ? (icon || null) : (prev?.icon ?? null),
          color: color !== undefined ? (color || null) : (prev?.color ?? null),
        };
        if (!next.icon && !next.color) {
          await tx.delete(folderConfigs).where(and(eq(folderConfigs.vaultId, vaultId), eq(folderConfigs.path, path)));
        } else {
          await tx
            .insert(folderConfigs)
            .values({ vaultId, path, icon: next.icon, color: next.color })
            .onConflictDoUpdate({
              target: [folderConfigs.vaultId, folderConfigs.path],
              set: { icon: next.icon, color: next.color },
            });
        }
        return next;
      });
    },
  };
}
