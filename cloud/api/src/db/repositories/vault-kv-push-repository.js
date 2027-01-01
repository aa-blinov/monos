import { and, eq, inArray } from 'drizzle-orm';
import { appKv, e2eeKeyrings, pushSubscriptions, sentReminders, vaultKv, vaults } from '../schema.js';
import { assertNow, clone, safeJsonParse } from './helpers.js';

function createMemoryLockSessionStore() {
  const map = new Map();
  return {
    async setLockSession({ userId, sessionKey, vaultId, noteId, lockSession }) {
      map.set(`${sessionKey}:${vaultId}:${noteId}`, { userId, sessionKey, vaultId, noteId, lockSession });
    },
    async getLockSession({ sessionKey, vaultId, noteId }) {
      return map.get(`${sessionKey}:${vaultId}:${noteId}`)?.lockSession || null;
    },
    async deleteLockSession({ sessionKey, vaultId, noteId }) {
      map.delete(`${sessionKey}:${vaultId}:${noteId}`);
    },
    async clearLockSessionsForSession({ sessionKey }) {
      for (const [k, v] of map.entries()) if (v.sessionKey === sessionKey) map.delete(k);
    },
    async clearLockSessionsForUser({ userId }) {
      for (const [k, v] of map.entries()) if (v.userId === userId) map.delete(k);
    },
    async listActiveLockSessionsForVault({ sessionKey, vaultId }) {
      const out = [];
      for (const v of map.values()) if (v.sessionKey === sessionKey && v.vaultId === vaultId) out.push(v);
      return out;
    },
  };
}

export function createVaultKvPushRepository(db, { lockSessionStore = createMemoryLockSessionStore() } = {}) {
  async function readKv(vaultId, key, fallback) {
    const [row] = await db
      .select({ valueJson: vaultKv.valueJson })
      .from(vaultKv)
      .where(and(eq(vaultKv.vaultId, vaultId), eq(vaultKv.key, key)))
      .limit(1);
    if (!row) return clone(fallback);
    return safeJsonParse(row.valueJson, clone(fallback));
  }

  async function writeKv(vaultId, key, value) {
    const copy = clone(value);
    await db
      .insert(vaultKv)
      .values({ vaultId, key, valueJson: JSON.stringify(copy) })
      .onConflictDoUpdate({
        target: [vaultKv.vaultId, vaultKv.key],
        set: { valueJson: JSON.stringify(copy) },
      });
    return copy;
  }

  return {
    async listAllVaults() {
      const rows = await db.select().from(vaults);
      return rows.map((r) => ({ id: r.id, userId: r.userId }));
    },

    getTemplates: ({ vaultId }) => readKv(vaultId, 'templates', { customTemplates: [], hiddenLibraryTemplateIds: [] }),
    setTemplates: ({ vaultId, data }) => writeKv(vaultId, 'templates', data),
    getSavedSearches: ({ vaultId }) => readKv(vaultId, 'savedSearches', []),
    setSavedSearches: ({ vaultId, data }) => writeKv(vaultId, 'savedSearches', data),
    getPreferences: ({ vaultId }) => readKv(vaultId, 'preferences', {}),

    async setPreferences({ vaultId, data }) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ valueJson: vaultKv.valueJson })
          .from(vaultKv)
          .where(and(eq(vaultKv.vaultId, vaultId), eq(vaultKv.key, 'preferences')))
          .limit(1);
        const current = row ? safeJsonParse(row.valueJson, {}) : {};
        const next = { ...current, ...clone(data) };
        await tx
          .insert(vaultKv)
          .values({ vaultId, key: 'preferences', valueJson: JSON.stringify(next) })
          .onConflictDoUpdate({
            target: [vaultKv.vaultId, vaultKv.key],
            set: { valueJson: JSON.stringify(next) },
          });
        return next;
      });
    },

    async getAppKv(key, fallback = null) {
      const [row] = await db.select({ valueJson: appKv.valueJson }).from(appKv).where(eq(appKv.key, key)).limit(1);
      if (!row) return fallback;
      return safeJsonParse(row.valueJson, fallback);
    },

    async setAppKv(key, value) {
      await db
        .insert(appKv)
        .values({ key, valueJson: JSON.stringify(value) })
        .onConflictDoUpdate({ target: appKv.key, set: { valueJson: JSON.stringify(value) } });
      return value;
    },

    async getVaultKvBatch({ vaultId, keys }) {
      if (!Array.isArray(keys) || keys.length === 0) return {};
      const rows = await db
        .select({ key: vaultKv.key, valueJson: vaultKv.valueJson })
        .from(vaultKv)
        .where(and(eq(vaultKv.vaultId, vaultId), inArray(vaultKv.key, keys)));
      const out = {};
      for (const row of rows) {
        out[row.key] = safeJsonParse(row.valueJson, null);
      }
      return out;
    },

    async getVaultKv({ vaultId, key }, fallback = null) {
      const [row] = await db
        .select({ valueJson: vaultKv.valueJson })
        .from(vaultKv)
        .where(and(eq(vaultKv.vaultId, vaultId), eq(vaultKv.key, key)))
        .limit(1);
      if (!row) return fallback;
      return safeJsonParse(row.valueJson, fallback);
    },

    async setVaultKv({ vaultId, key, value }) {
      await db
        .insert(vaultKv)
        .values({ vaultId, key, valueJson: JSON.stringify(value) })
        .onConflictDoUpdate({
          target: [vaultKv.vaultId, vaultKv.key],
          set: { valueJson: JSON.stringify(value) },
        });
      return value;
    },

    async upsertPushSubscription({ id, userId, endpoint, p256dh, auth, userAgent = null, now }) {
      assertNow(now);
      await db
        .insert(pushSubscriptions)
        .values({ id, userId, endpoint, p256dh, auth, userAgent: userAgent ?? null, createdAt: now })
        .onConflictDoUpdate({
          target: pushSubscriptions.endpoint,
          set: { userId, p256dh, auth, userAgent: userAgent ?? null },
        });
      return { id, userId, endpoint, p256dh, auth, userAgent: userAgent ?? null, createdAt: now };
    },

    async deletePushSubscription({ userId, endpoint }) {
      if (userId) {
        await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
      } else {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
      }
    },

    async listPushSubscriptionsForUser(userId) {
      const rows = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        endpoint: r.endpoint,
        p256dh: r.p256dh,
        auth: r.auth,
        userAgent: r.userAgent ?? null,
        createdAt: Number(r.createdAt),
      }));
    },

    async hasSentReminder({ vaultId, noteId, dueValue }) {
      const [row] = await db
        .select({ noteId: sentReminders.noteId })
        .from(sentReminders)
        .where(and(eq(sentReminders.vaultId, vaultId), eq(sentReminders.noteId, noteId), eq(sentReminders.dueValue, dueValue)))
        .limit(1);
      return Boolean(row);
    },

    async markReminderSent({ vaultId, noteId, dueValue, now }) {
      assertNow(now);
      await db
        .insert(sentReminders)
        .values({ vaultId, noteId, dueValue, sentAt: now })
        .onConflictDoUpdate({
          target: [sentReminders.vaultId, sentReminders.noteId, sentReminders.dueValue],
          set: { sentAt: now },
        });
    },

    async getE2eeKeyring({ userId }) {
      if (typeof userId !== 'string' || !userId) return null;
      const [row] = await db
        .select()
        .from(e2eeKeyrings)
        .where(eq(e2eeKeyrings.userId, userId))
        .limit(1);
      if (!row) return null;
      return {
        version: Number(row.version || 1),
        wrappedByPassphrase: safeJsonParse(row.wrappedByPassphraseJson, null),
        wrappedByRecovery: safeJsonParse(row.wrappedByRecoveryJson, null),
        recoveryHint: row.recoveryHint || '',
        updatedAt: Number(row.updatedAt),
      };
    },

    async setE2eeKeyring({ userId, version = 1, wrappedByPassphraseJson, wrappedByRecoveryJson, recoveryHint = '', now }) {
      assertNow(now);
      const values = {
        userId,
        version: Number(version || 1),
        wrappedByPassphraseJson: String(wrappedByPassphraseJson),
        wrappedByRecoveryJson: String(wrappedByRecoveryJson),
        recoveryHint: String(recoveryHint || '').slice(0, 120),
        updatedAt: now,
      };
      await db
        .insert(e2eeKeyrings)
        .values(values)
        .onConflictDoUpdate({
          target: e2eeKeyrings.userId,
          set: {
            version: values.version,
            wrappedByPassphraseJson: values.wrappedByPassphraseJson,
            wrappedByRecoveryJson: values.wrappedByRecoveryJson,
            recoveryHint: values.recoveryHint,
            updatedAt: values.updatedAt,
          },
        });
      return {
        version: values.version,
        wrappedByPassphrase: safeJsonParse(values.wrappedByPassphraseJson, null),
        wrappedByRecovery: safeJsonParse(values.wrappedByRecoveryJson, null),
        recoveryHint: values.recoveryHint,
        updatedAt: values.updatedAt,
      };
    },

    setLockSession: (args) => lockSessionStore.setLockSession(args),
    getLockSession: (args) => lockSessionStore.getLockSession(args),
    deleteLockSession: (args) => lockSessionStore.deleteLockSession(args),
    clearLockSessionsForSession: (args) => lockSessionStore.clearLockSessionsForSession(args),
    clearLockSessionsForUser: (args) => lockSessionStore.clearLockSessionsForUser(args),
    listActiveLockSessionsForVault: (args) => lockSessionStore.listActiveLockSessionsForVault(args),
  };
}
