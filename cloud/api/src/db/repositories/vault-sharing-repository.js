import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import {
  folderPublicShares,
  folderShares,
  inboundEmailTokens,
  noteComments,
  noteShares,
  noteUserShares,
  notifications,
} from '../schema.js';
import {
  assertNow,
  mapComment,
  mapFolderPublicShare,
  mapInboundEmail,
  mapNoteShare,
  mapNotification,
} from './helpers.js';

function mapUserShare(r, targetProp) {
  if (!r) return null;
  return {
    id: r.id,
    ownerVaultId: r.ownerVaultId,
    ownerUserId: r.ownerUserId,
    ownerEmail: r.ownerEmail,
    [targetProp]: r[targetProp],
    targetUserId: r.targetUserId,
    targetEmail: r.targetEmail,
    permission: r.permission,
    createdAt: Number(r.createdAt),
  };
}

function createUserShareStore(db, table, targetProp) {
  return {
    async upsert({ id, ownerVaultId, ownerUserId, ownerEmail, targetValue, targetUserId, targetEmail, permission, now }) {
      assertNow(now);
      const [saved] = await db
        .insert(table)
        .values({
          id,
          ownerVaultId,
          ownerUserId,
          ownerEmail,
          [targetProp]: targetValue,
          targetUserId,
          targetEmail,
          permission,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [table.ownerVaultId, table[targetProp], table.targetUserId],
          set: { permission, ownerEmail, targetEmail },
        })
        .returning();
      return mapUserShare(saved, targetProp);
    },
    async updatePermission({ shareId, ownerUserId, permission }) {
      const [updated] = await db
        .update(table)
        .set({ permission })
        .where(and(eq(table.id, shareId), eq(table.ownerUserId, ownerUserId)))
        .returning();
      return mapUserShare(updated, targetProp);
    },
    async listOutgoing(ownerUserId) {
      const rows = await db.select().from(table).where(eq(table.ownerUserId, ownerUserId)).orderBy(desc(table.createdAt));
      return rows.map((r) => mapUserShare(r, targetProp));
    },
    async listIncoming(targetUserId) {
      const rows = await db.select().from(table).where(eq(table.targetUserId, targetUserId)).orderBy(desc(table.createdAt));
      return rows.map((r) => mapUserShare(r, targetProp));
    },
    async findById(shareId) {
      const [row] = await db.select().from(table).where(eq(table.id, shareId)).limit(1);
      return mapUserShare(row, targetProp);
    },
    async delete({ shareId, userId }) {
      const rows = await db
        .delete(table)
        .where(and(eq(table.id, shareId), or(eq(table.ownerUserId, userId), eq(table.targetUserId, userId))))
        .returning({ id: table.id });
      return rows.length > 0;
    },
  };
}

export function createVaultSharingRepository(db) {
  const folderShareStore = createUserShareStore(db, folderShares, 'folderPath');
  const noteShareStore = createUserShareStore(db, noteUserShares, 'noteId');

  return {
    // Public Note Shares
    async upsertNoteShare({ token, vaultId, noteId, now, expiresAt = null, passwordHash = null, lang = 'ru' }) {
      assertNow(now);
      const safeLang = lang === 'en' ? 'en' : 'ru';
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ token: noteShares.token })
          .from(noteShares)
          .where(and(eq(noteShares.vaultId, vaultId), eq(noteShares.noteId, noteId)))
          .limit(1);
        const finalToken = existing?.token || token;
        const [saved] = await tx
          .insert(noteShares)
          .values({
            token: finalToken,
            vaultId,
            noteId,
            createdAt: now,
            expiresAt: expiresAt ?? null,
            passwordHash: passwordHash ?? null,
            lang: safeLang,
          })
          .onConflictDoUpdate({
            target: noteShares.noteId,
            set: { expiresAt: expiresAt ?? null, passwordHash: passwordHash ?? null, lang: safeLang },
          })
          .returning();
        return mapNoteShare(saved);
      });
    },

    async findNoteShareByNoteId({ vaultId, noteId }) {
      const [row] = await db
        .select()
        .from(noteShares)
        .where(and(eq(noteShares.vaultId, vaultId), eq(noteShares.noteId, noteId)))
        .limit(1);
      return mapNoteShare(row);
    },

    async findNoteShareByToken(token) {
      const [row] = await db.select().from(noteShares).where(eq(noteShares.token, token)).limit(1);
      return mapNoteShare(row);
    },

    async deleteNoteShareByNoteId({ vaultId, noteId }) {
      await db.delete(noteShares).where(and(eq(noteShares.vaultId, vaultId), eq(noteShares.noteId, noteId)));
    },

    // Shared Folders Between Users
    upsertFolderShare: ({ folderPath, ...rest }) => folderShareStore.upsert({ ...rest, targetValue: folderPath }),
    updateFolderSharePermission: (args) => folderShareStore.updatePermission(args),
    listOutgoingFolderShares: (ownerUserId) => folderShareStore.listOutgoing(ownerUserId),
    listIncomingFolderShares: (targetUserId) => folderShareStore.listIncoming(targetUserId),
    findFolderShareById: (shareId) => folderShareStore.findById(shareId),
    deleteFolderShare: (args) => folderShareStore.delete(args),
    async listFolderSharesCoveringPath({ ownerVaultId, notePath }) {
      const p = String(notePath || '');
      if (!p) return [];
      const rows = await db
        .select()
        .from(folderShares)
        .where(and(
          eq(folderShares.ownerVaultId, ownerVaultId),
          sql`left(${p}, length(${folderShares.folderPath}) + 1) = (${folderShares.folderPath} || '/')`,
        ))
        .orderBy(desc(folderShares.createdAt));
      return rows.map((r) => mapUserShare(r, 'folderPath'));
    },

    // Shared Individual Notes Between Users
    upsertNoteUserShare: ({ noteId, ...rest }) => noteShareStore.upsert({ ...rest, targetValue: noteId }),
    updateNoteUserSharePermission: (args) => noteShareStore.updatePermission(args),
    listOutgoingNoteUserShares: (ownerUserId) => noteShareStore.listOutgoing(ownerUserId),
    listIncomingNoteUserShares: (targetUserId) => noteShareStore.listIncoming(targetUserId),
    async listNoteUserSharesForNote({ ownerVaultId, noteId }) {
      const rows = await db
        .select()
        .from(noteUserShares)
        .where(and(eq(noteUserShares.ownerVaultId, ownerVaultId), eq(noteUserShares.noteId, noteId)))
        .orderBy(desc(noteUserShares.createdAt));
      return rows.map((r) => mapUserShare(r, 'noteId'));
    },
    findNoteUserShareById: (shareId) => noteShareStore.findById(shareId),
    deleteNoteUserShare: (args) => noteShareStore.delete(args),

    // Notifications (Inbox)
    async createNotification({
      id, userId, kind, actorEmail = '', noteId = null, noteTitle = '',
      shareId = null, noteShareId = null, folderPath = '', excerpt = '', now,
    }) {
      assertNow(now);
      const record = {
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
      await db.insert(notifications).values(record);
      return record;
    },

    async listNotifications({ userId, unreadOnly = false, limit = 50 }) {
      const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
      const where = unreadOnly
        ? and(eq(notifications.userId, userId), isNull(notifications.readAt))
        : eq(notifications.userId, userId);
      const rows = await db
        .select()
        .from(notifications)
        .where(where)
        .orderBy(desc(notifications.createdAt), asc(notifications.id))
        .limit(safeLimit);
      return rows.map(mapNotification);
    },

    async countUnreadNotifications(userId) {
      const [row] = await db
        .select({ cnt: sql`count(*)::int` })
        .from(notifications)
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
      return Number(row?.cnt ?? 0);
    },

    async markNotificationRead({ userId, notificationId, now }) {
      assertNow(now);
      const [existing] = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, userId), eq(notifications.id, notificationId)))
        .limit(1);
      if (!existing) return null;
      if (existing.readAt !== null && existing.readAt !== undefined) return mapNotification(existing);
      const [updated] = await db
        .update(notifications)
        .set({ readAt: now })
        .where(and(eq(notifications.userId, userId), eq(notifications.id, notificationId)))
        .returning();
      return mapNotification(updated);
    },

    async markAllNotificationsRead({ userId, now }) {
      assertNow(now);
      const rows = await db
        .update(notifications)
        .set({ readAt: now })
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
        .returning({ id: notifications.id });
      return rows.length;
    },

    // Threaded Note Comments
    async listNoteComments({ vaultId, noteId }) {
      const rows = await db
        .select()
        .from(noteComments)
        .where(and(eq(noteComments.vaultId, vaultId), eq(noteComments.noteId, noteId)))
        .orderBy(asc(noteComments.createdAt), asc(noteComments.id));
      return rows.map(mapComment);
    },

    async findNoteCommentById({ vaultId, commentId }) {
      const [row] = await db
        .select()
        .from(noteComments)
        .where(and(eq(noteComments.vaultId, vaultId), eq(noteComments.id, commentId)))
        .limit(1);
      return mapComment(row);
    },

    async countOpenNoteComments({ vaultId, noteId }) {
      const [row] = await db
        .select({ cnt: sql`count(*)::int` })
        .from(noteComments)
        .where(and(
          eq(noteComments.vaultId, vaultId),
          eq(noteComments.noteId, noteId),
          isNull(noteComments.parentId),
          isNull(noteComments.resolvedAt),
        ));
      return Number(row?.cnt ?? 0);
    },

    async createNoteComment({ id, vaultId, noteId, parentId = null, authorUserId, authorEmail, quote = '', body, now }) {
      assertNow(now);
      const record = {
        id,
        vaultId,
        noteId,
        parentId: parentId ?? null,
        authorUserId,
        authorEmail,
        quote: String(quote || ''),
        body: String(body || ''),
        resolvedAt: null,
        resolvedBy: null,
        createdAt: now,
        updatedAt: now,
      };
      await db.insert(noteComments).values(record);
      return record;
    },

    async updateNoteComment({ vaultId, commentId, body, resolvedAt, resolvedBy, now }) {
      assertNow(now);
      const patch = { updatedAt: now };
      if (body !== undefined) patch.body = String(body);
      if (resolvedAt !== undefined) patch.resolvedAt = resolvedAt;
      if (resolvedBy !== undefined) patch.resolvedBy = resolvedBy;
      const [updated] = await db
        .update(noteComments)
        .set(patch)
        .where(and(eq(noteComments.vaultId, vaultId), eq(noteComments.id, commentId)))
        .returning();
      return mapComment(updated);
    },

    async deleteNoteComment({ vaultId, commentId }) {
      return db.transaction(async (tx) => {
        await tx.delete(noteComments).where(and(eq(noteComments.vaultId, vaultId), eq(noteComments.parentId, commentId)));
        const rows = await tx
          .delete(noteComments)
          .where(and(eq(noteComments.vaultId, vaultId), eq(noteComments.id, commentId)))
          .returning({ id: noteComments.id });
        return rows.length > 0;
      });
    },

    // Public Folder Mini-Sites
    async upsertFolderPublicShare({ token, vaultId, folderPath, title = '', allowCopy = true, now, expiresAt = null, passwordHash = null, lang = 'ru', customDomain = null }) {
      assertNow(now);
      const safeLang = lang === 'en' ? 'en' : 'ru';
      const safeDomain = customDomain ? String(customDomain).trim().toLowerCase() : null;
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ token: folderPublicShares.token })
          .from(folderPublicShares)
          .where(and(eq(folderPublicShares.vaultId, vaultId), eq(folderPublicShares.folderPath, folderPath)))
          .limit(1);
        const finalToken = existing?.token || token;
        const [saved] = await tx
          .insert(folderPublicShares)
          .values({
            token: finalToken,
            vaultId,
            folderPath,
            title: String(title || ''),
            allowCopy: Boolean(allowCopy),
            createdAt: now,
            expiresAt: expiresAt ?? null,
            passwordHash: passwordHash ?? null,
            lang: safeLang,
            customDomain: safeDomain,
          })
          .onConflictDoUpdate({
            target: [folderPublicShares.vaultId, folderPublicShares.folderPath],
            set: {
              title: String(title || ''),
              allowCopy: Boolean(allowCopy),
              expiresAt: expiresAt ?? null,
              passwordHash: passwordHash ?? null,
              lang: safeLang,
              customDomain: safeDomain,
            },
          })
          .returning();
        return mapFolderPublicShare(saved);
      });
    },

    async findFolderPublicShareByToken(token) {
      const [row] = await db.select().from(folderPublicShares).where(eq(folderPublicShares.token, token)).limit(1);
      return mapFolderPublicShare(row);
    },

    async findFolderPublicShareByDomain(domain) {
      const clean = String(domain || '').trim().toLowerCase();
      if (!clean) return null;
      const [row] = await db.select().from(folderPublicShares).where(eq(folderPublicShares.customDomain, clean)).limit(1);
      return mapFolderPublicShare(row);
    },

    async listFolderPublicShares(vaultId) {
      const rows = await db
        .select()
        .from(folderPublicShares)
        .where(eq(folderPublicShares.vaultId, vaultId))
        .orderBy(desc(folderPublicShares.createdAt));
      return rows.map(mapFolderPublicShare);
    },

    async deleteFolderPublicShareByPath({ vaultId, folderPath }) {
      const rows = await db
        .delete(folderPublicShares)
        .where(and(eq(folderPublicShares.vaultId, vaultId), eq(folderPublicShares.folderPath, folderPath)))
        .returning({ token: folderPublicShares.token });
      return rows.length > 0;
    },

    // Inbound Email-to-Note Tokens
    async getInboundEmailConfig(userId) {
      const [row] = await db.select().from(inboundEmailTokens).where(eq(inboundEmailTokens.userId, userId)).limit(1);
      return mapInboundEmail(row);
    },

    async upsertInboundEmailConfig({ userId, tokenHash, tokenPrefix, folder, enabled, now }) {
      assertNow(now);
      const [saved] = await db
        .insert(inboundEmailTokens)
        .values({ userId, tokenHash, tokenPrefix, folder, enabled: Boolean(enabled), createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: inboundEmailTokens.userId,
          set: { tokenHash, tokenPrefix, folder, enabled: Boolean(enabled), updatedAt: now },
        })
        .returning();
      return mapInboundEmail(saved);
    },

    async findInboundEmailByHash(tokenHash) {
      const [row] = await db.select().from(inboundEmailTokens).where(eq(inboundEmailTokens.tokenHash, tokenHash)).limit(1);
      return mapInboundEmail(row);
    },
  };
}
