import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { attachments, attachmentTrash, notes, noteVersions, trashedNotes } from '../schema.js';
import { assertNow, mapAttachment, safeJsonParse } from './helpers.js';

export function createVaultAttachmentsRepository(db) {
  return {
    async insertAttachment({ vaultId, attachment }) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(attachments)
          .where(and(eq(attachments.vaultId, vaultId), eq(attachments.path, attachment.path)))
          .limit(1);
        if (existing) return { status: 'exists', attachment: mapAttachment(existing) };
        const now = Date.now();
        const modified = attachment.modified ?? now;
        const meta = { ...attachment, modified };
        await tx.insert(attachments).values({
          id: attachment.id,
          vaultId,
          path: attachment.path,
          name: attachment.name,
          blobId: attachment.blobId,
          size: Number(attachment.size ?? 0),
          mime: String(attachment.mime ?? 'application/octet-stream'),
          createdAt: Number(attachment.createdAt ?? now),
          updatedAt: Number(modified),
          metaJson: JSON.stringify(meta),
        });
        return { status: 'created', attachment: { ...meta } };
      });
    },

    async findAttachmentByPath({ vaultId, path }) {
      const [row] = await db
        .select()
        .from(attachments)
        .where(and(eq(attachments.vaultId, vaultId), eq(attachments.path, path)))
        .limit(1);
      return mapAttachment(row);
    },

    async listAttachments({ vaultId }) {
      const rows = await db
        .select()
        .from(attachments)
        .where(eq(attachments.vaultId, vaultId))
        .orderBy(asc(attachments.path));
      return rows.map(mapAttachment);
    },

    async updateAttachmentPath({ vaultId, attachmentId, newPath, newName, now }) {
      assertNow(now);
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(attachments)
          .where(and(eq(attachments.vaultId, vaultId), eq(attachments.id, attachmentId)))
          .limit(1);
        if (!row) return { status: 'missing' };
        const [taken] = await tx
          .select({ id: attachments.id })
          .from(attachments)
          .where(and(eq(attachments.vaultId, vaultId), eq(attachments.path, newPath)))
          .limit(1);
        if (taken && taken.id !== attachmentId) return { status: 'exists' };
        const oldPath = row.path;
        const nextMeta = { ...mapAttachment(row), path: newPath, name: newName, modified: now };
        await tx
          .update(attachments)
          .set({ path: newPath, name: newName, updatedAt: now, metaJson: JSON.stringify(nextMeta) })
          .where(and(eq(attachments.vaultId, vaultId), eq(attachments.id, attachmentId)));
        return { status: 'updated', attachment: nextMeta, oldPath };
      });
    },

    async trashAttachments({ vaultId, paths, batchId, now }) {
      assertNow(now);
      return db.transaction(async (tx) => {
        const moved = [];
        for (const p of paths) {
          const [row] = await tx
            .select()
            .from(attachments)
            .where(and(eq(attachments.vaultId, vaultId), eq(attachments.path, p)))
            .limit(1);
          if (!row) continue;
          await tx.delete(attachments).where(and(eq(attachments.vaultId, vaultId), eq(attachments.id, row.id)));
          moved.push({ ...mapAttachment(row), deletedAt: now });
        }
        if (moved.length > 0) {
          await tx
            .insert(attachmentTrash)
            .values({ vaultId, batchId, deletedAt: now, itemsJson: JSON.stringify(moved) })
            .onConflictDoUpdate({
              target: [attachmentTrash.vaultId, attachmentTrash.batchId],
              set: { deletedAt: now, itemsJson: JSON.stringify(moved) },
            });
        }
        return moved.map((m) => ({ ...m }));
      });
    },

    async listAttachmentTrash({ vaultId }) {
      const rows = await db
        .select()
        .from(attachmentTrash)
        .where(eq(attachmentTrash.vaultId, vaultId))
        .orderBy(desc(attachmentTrash.deletedAt));
      return rows.map((row) => ({
        batchId: row.batchId,
        deletedAt: Number(row.deletedAt),
        items: safeJsonParse(row.itemsJson, []),
      }));
    },

    async restoreAttachmentBatch({ vaultId, batchId, paths = null }) {
      return db.transaction(async (tx) => {
        const rows = batchId
          ? await tx.select().from(attachmentTrash).where(and(eq(attachmentTrash.vaultId, vaultId), eq(attachmentTrash.batchId, batchId)))
          : await tx.select().from(attachmentTrash).where(eq(attachmentTrash.vaultId, vaultId)).orderBy(desc(attachmentTrash.deletedAt));
        const pathSet = paths ? new Set(paths) : null;
        const restored = [];
        for (const row of rows) {
          const items = safeJsonParse(row.itemsJson, []);
          const remaining = [];
          for (const item of items) {
            if (pathSet && !pathSet.has(item.path)) {
              remaining.push(item);
              continue;
            }
            const [exists] = await tx
              .select({ id: attachments.id })
              .from(attachments)
              .where(and(eq(attachments.vaultId, vaultId), eq(attachments.path, item.path)))
              .limit(1);
            if (!exists) {
              const clean = { ...item };
              delete clean.deletedAt;
              const ts = Number(clean.modified ?? Date.now());
              await tx.insert(attachments).values({
                id: clean.id,
                vaultId,
                path: clean.path,
                name: clean.name,
                blobId: clean.blobId,
                size: Number(clean.size ?? 0),
                mime: String(clean.mime ?? 'application/octet-stream'),
                createdAt: Number(clean.createdAt ?? ts),
                updatedAt: ts,
                metaJson: JSON.stringify(clean),
              });
              restored.push(clean);
            } else {
              remaining.push(item);
            }
          }
          if (remaining.length === 0) {
            await tx.delete(attachmentTrash).where(and(eq(attachmentTrash.vaultId, vaultId), eq(attachmentTrash.batchId, row.batchId)));
          } else {
            await tx
              .update(attachmentTrash)
              .set({ itemsJson: JSON.stringify(remaining) })
              .where(and(eq(attachmentTrash.vaultId, vaultId), eq(attachmentTrash.batchId, row.batchId)));
          }
        }
        return restored;
      });
    },

    async purgeExpiredAttachmentTrash({ cutoffMs }) {
      return db.transaction(async (tx) => {
        const rows = await tx.select().from(attachmentTrash).where(lt(attachmentTrash.deletedAt, cutoffMs));
        const removedBlobIds = [];
        for (const row of rows) {
          for (const item of safeJsonParse(row.itemsJson, [])) {
            if (item?.blobId) removedBlobIds.push({ vaultId: row.vaultId, blobId: item.blobId });
          }
          await tx.delete(attachmentTrash).where(and(eq(attachmentTrash.vaultId, row.vaultId), eq(attachmentTrash.batchId, row.batchId)));
        }
        return removedBlobIds;
      });
    },

    async listReferencedVersionsAndBlobs() {
      const [verRows, noteRows, trashRows, attRows, attTrashRows] = await Promise.all([
        db.select({ vaultId: noteVersions.vaultId, noteId: noteVersions.noteId, version: noteVersions.version }).from(noteVersions),
        db.select({ vaultId: notes.vaultId, id: notes.id, currentVersion: notes.currentVersion }).from(notes),
        db.select({ vaultId: trashedNotes.vaultId, id: trashedNotes.id, currentVersion: trashedNotes.currentVersion }).from(trashedNotes),
        db.select({ vaultId: attachments.vaultId, blobId: attachments.blobId }).from(attachments),
        db.select({ vaultId: attachmentTrash.vaultId, itemsJson: attachmentTrash.itemsJson }).from(attachmentTrash),
      ]);
      const versionSet = new Set();
      for (const r of verRows) versionSet.add(`${r.vaultId}/${r.noteId}/${r.version}`);
      for (const r of noteRows) versionSet.add(`${r.vaultId}/${r.id}/${r.currentVersion}`);
      for (const r of trashRows) versionSet.add(`${r.vaultId}/${r.id}/${r.currentVersion}`);
      const blobSet = new Set();
      for (const r of attRows) blobSet.add(`${r.vaultId}/${r.blobId}`);
      for (const r of attTrashRows) {
        for (const item of safeJsonParse(r.itemsJson, [])) {
          if (item?.blobId) blobSet.add(`${r.vaultId}/${item.blobId}`);
        }
      }
      return {
        isVersionReferenced: ({ vaultId, noteId, version }) => versionSet.has(`${vaultId}/${noteId}/${version}`),
        isBlobReferenced: ({ vaultId, blobId }) => blobSet.has(`${vaultId}/${blobId}`),
      };
    },
  };
}
