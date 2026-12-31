import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { CloudError } from '../../errors.js';
import { codes, mcpApiTokens, mcpAuditLog, mcpTokens, sessions, users } from '../schema.js';
import { assertEpoch, isUniqueViolation, pgConstraintName, validStoredExpiry } from './helpers.js';

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.passwordHash,
    role: row.role,
    verifiedAt: row.verifiedAt === null || row.verifiedAt === undefined ? null : Number(row.verifiedAt),
  };
}

function mapAdminUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    verifiedAt: row.verifiedAt === null || row.verifiedAt === undefined ? null : Number(row.verifiedAt),
    createdAt: row.createdAt === null || row.createdAt === undefined ? null : Number(row.createdAt),
    disabledAt: row.disabledAt === null || row.disabledAt === undefined ? null : Number(row.disabledAt),
  };
}

function mapCode(row) {
  if (!row) return null;
  return {
    id: row.id,
    purpose: row.purpose,
    email: row.email,
    userId: row.userId ?? null,
    codeHash: row.codeHash,
    expiresAt: Number(row.expiresAt),
    usedAt: row.usedAt === null || row.usedAt === undefined ? null : Number(row.usedAt),
  };
}

function mapSession(row) {
  if (!row) return null;
  return {
    userId: row.userId,
    tokenHash: row.tokenHash,
    expiresAt: Number(row.expiresAt),
  };
}

function mapMcpToken(row) {
  if (!row) return null;
  return {
    userId: row.userId,
    enabled: Boolean(row.enabled),
    tokenHash: row.tokenHash ?? null,
    tokenPrefix: row.tokenPrefix ?? null,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

function mapMcpApiToken(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    enabled: Boolean(row.enabled),
    createdAt: Number(row.createdAt),
    lastUsedAt: row.lastUsedAt === null || row.lastUsedAt === undefined ? null : Number(row.lastUsedAt),
  };
}

export function createDrizzleAuthRepository(pgClient) {
  const { db } = pgClient;

  async function findValidCode(executor, purpose, codeHash, now) {
    const [row] = await executor
      .select()
      .from(codes)
      .where(and(eq(codes.purpose, purpose), eq(codes.codeHash, codeHash)))
      .limit(1);
    const match = mapCode(row);
    const expiresAt = validStoredExpiry(match);
    if (!match || match.usedAt !== null || expiresAt === null || expiresAt <= now) return null;
    return match;
  }

  async function countOwners(executor = db) {
    const [row] = await executor
      .select({ cnt: sql`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'owner'));
    return Number(row?.cnt ?? 0);
  }

  async function insertUser(executor, { email, passwordHash, role, verifiedAt }) {
    const normalizedEmail = normalizeEmail(email);
    const id = randomUUID();
    const now = Date.now();
    try {
      await executor.insert(users).values({
        id,
        email: normalizedEmail,
        passwordHash,
        role,
        verifiedAt: verifiedAt === undefined ? null : verifiedAt,
        createdAt: now,
        disabledAt: null,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const constraint = pgConstraintName(err);
        if (constraint.includes('email')) {
          throw new CloudError(409, 'email_already_exists', 'Email already exists');
        }
      }
      throw err;
    }
    return {
      id,
      email: normalizedEmail,
      passwordHash,
      role,
      verifiedAt: verifiedAt === undefined ? null : verifiedAt,
    };
  }

  return {
    isMemoryAdapter: false,

    countOwners: () => countOwners(db),

    createUser: (input) => insertUser(db, input),

    async createFirstOwner({ email, passwordHash, verifiedAt }) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(742910422)`);
        if ((await countOwners(tx)) !== 0) return null;
        return insertUser(tx, { email, passwordHash, role: 'owner', verifiedAt });
      });
    },

    async findUserByEmail(email) {
      const [row] = await db.select().from(users).where(eq(users.email, normalizeEmail(email))).limit(1);
      return mapUser(row);
    },

    async findUserById(id) {
      if (typeof id !== 'string' || !id) return null;
      const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
      return mapUser(row);
    },

    async markVerified(id, verifiedAt) {
      const [row] = await db
        .update(users)
        .set({ verifiedAt: verifiedAt === undefined ? null : verifiedAt })
        .where(eq(users.id, id))
        .returning();
      return mapUser(row);
    },

    async updatePassword(id, passwordHash) {
      const [row] = await db.update(users).set({ passwordHash }).where(eq(users.id, id)).returning();
      return mapUser(row);
    },

    async createCode({ purpose, email, userId, codeHash, expiresAt }) {
      assertEpoch(expiresAt, 'expiresAt');
      const record = {
        id: randomUUID(),
        purpose,
        email: normalizeEmail(email),
        userId: userId ?? null,
        codeHash,
        expiresAt,
        usedAt: null,
        createdAt: Date.now(),
      };
      await db.insert(codes).values(record);
      return {
        id: record.id,
        purpose: record.purpose,
        email: record.email,
        userId: record.userId,
        codeHash: record.codeHash,
        expiresAt: record.expiresAt,
        usedAt: null,
      };
    },

    async consumeCode({ purpose, codeHash, now }) {
      assertEpoch(now, 'now');
      return db.transaction(async (tx) => {
        const match = await findValidCode(tx, purpose, codeHash, now);
        if (!match) return null;
        await tx.update(codes).set({ usedAt: now }).where(eq(codes.id, match.id));
        return { ...match, usedAt: now };
      });
    },

    async createSession({ userId, tokenHash, expiresAt, id = randomUUID(), createdAt = null, lastSeenAt = null, userAgent = '' }) {
      assertEpoch(expiresAt, 'expiresAt');
      const seen = lastSeenAt ?? createdAt ?? Date.now();
      const safeUa = String(userAgent || '').slice(0, 256) || null;
      await db
        .insert(sessions)
        .values({
          id,
          tokenHash,
          userId,
          expiresAt,
          createdAt: createdAt ?? seen,
          lastSeenAt: seen,
          userAgent: safeUa,
        })
        .onConflictDoUpdate({
          target: sessions.tokenHash,
          set: { id, userId, expiresAt, createdAt: createdAt ?? seen, lastSeenAt: seen, userAgent: safeUa },
        });
      return { userId, tokenHash, expiresAt };
    },

    async getSessionMeta(tokenHash) {
      const [row] = await db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1);
      if (!row) return null;
      return {
        id: row.id,
        userId: row.userId,
        expiresAt: Number(row.expiresAt),
        createdAt: row.createdAt === null || row.createdAt === undefined ? null : Number(row.createdAt),
        lastSeenAt: row.lastSeenAt === null || row.lastSeenAt === undefined ? null : Number(row.lastSeenAt),
        userAgent: row.userAgent ?? '',
      };
    },

    async listUserSessions(userId, now) {
      assertEpoch(now, 'now');
      const rows = await db
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
        .orderBy(desc(sql`COALESCE(${sessions.lastSeenAt}, ${sessions.createdAt}, 0)`));
      return rows.map((row) => ({
        id: row.id,
        tokenHash: row.tokenHash,
        createdAt: row.createdAt === null || row.createdAt === undefined ? null : Number(row.createdAt),
        lastSeenAt: row.lastSeenAt === null || row.lastSeenAt === undefined ? null : Number(row.lastSeenAt),
        expiresAt: Number(row.expiresAt),
        userAgent: row.userAgent ?? '',
      }));
    },

    async revokeSessionById({ userId, sessionId }) {
      const [row] = await db
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId)))
        .returning({ tokenHash: sessions.tokenHash });
      return row?.tokenHash ?? null;
    },

    async revokeOtherUserSessions({ userId, keepTokenHash }) {
      const rows = await db
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, keepTokenHash)))
        .returning({ tokenHash: sessions.tokenHash });
      return { count: rows.length, revokedTokenHashes: rows.map((r) => r.tokenHash) };
    },

    async touchSession({ tokenHash, now }) {
      assertEpoch(now, 'now');
      await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.tokenHash, tokenHash));
    },

    async isUserDisabled(id) {
      if (typeof id !== 'string' || !id) return false;
      const [row] = await db.select({ disabledAt: users.disabledAt }).from(users).where(eq(users.id, id)).limit(1);
      return Boolean(row && row.disabledAt !== null && row.disabledAt !== undefined);
    },

    async listUsers() {
      const rows = await db.select().from(users).orderBy(desc(users.role), users.email);
      return rows.map(mapAdminUser);
    },

    async listActiveInvitations(now) {
      assertEpoch(now, 'now');
      const rows = await db
        .select()
        .from(codes)
        .where(and(eq(codes.purpose, 'invite'), isNull(codes.usedAt), gt(codes.expiresAt, now)))
        .orderBy(desc(codes.expiresAt));
      return rows.map((row) => ({
        id: row.id,
        email: row.email,
        expiresAt: Number(row.expiresAt),
        createdAt: row.createdAt === null || row.createdAt === undefined ? null : Number(row.createdAt),
      }));
    },

    async revokeInvitation({ id, now }) {
      assertEpoch(now, 'now');
      const rows = await db
        .update(codes)
        .set({ usedAt: now })
        .where(and(eq(codes.id, id), eq(codes.purpose, 'invite'), isNull(codes.usedAt)))
        .returning({ id: codes.id });
      return rows.length > 0;
    },

    async setUserDisabled({ userId, disabledAt, now }) {
      assertEpoch(now, 'now');
      return db.transaction(async (tx) => {
        const [existing] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
        if (!existing) return null;
        const [updated] = await tx
          .update(users)
          .set({ disabledAt: disabledAt === undefined ? null : disabledAt })
          .where(eq(users.id, userId))
          .returning();
        if (disabledAt !== null) {
          await tx.delete(sessions).where(eq(sessions.userId, userId));
          await tx.update(mcpTokens).set({ enabled: false, updatedAt: now }).where(eq(mcpTokens.userId, userId));
          await tx.update(mcpApiTokens).set({ enabled: false }).where(eq(mcpApiTokens.userId, userId));
        }
        return mapAdminUser(updated);
      });
    },

    async findSession({ tokenHash, now }) {
      assertEpoch(now, 'now');
      const [row] = await db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1);
      const record = mapSession(row);
      const expiresAt = validStoredExpiry(record);
      if (!record || expiresAt === null || expiresAt <= now) return null;
      return record;
    },

    async revokeSession(tokenHash) {
      await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    },

    async revokeUserSessions(userId) {
      await db.delete(sessions).where(eq(sessions.userId, userId));
    },

    async resetPasswordAndRevokeAccess({ codeHash, passwordHash, now }) {
      assertEpoch(now, 'now');
      return db.transaction(async (tx) => {
        const presented = await findValidCode(tx, 'recovery', codeHash, now);
        if (!presented) return null;
        const [userRow] = presented.userId
          ? await tx.select().from(users).where(eq(users.id, presented.userId)).limit(1)
          : [];
        if (!userRow) {
          await tx.update(codes).set({ usedAt: now }).where(eq(codes.id, presented.id));
          return null;
        }
        await tx.update(codes).set({ usedAt: now }).where(eq(codes.id, presented.id));
        const [updated] = await tx.update(users).set({ passwordHash }).where(eq(users.id, userRow.id)).returning();
        await tx.delete(sessions).where(eq(sessions.userId, userRow.id));
        await tx.update(codes).set({ usedAt: now }).where(and(eq(codes.userId, userRow.id), eq(codes.purpose, 'recovery'), isNull(codes.usedAt)));
        await tx.update(codes).set({ usedAt: now }).where(and(eq(codes.userId, userRow.id), eq(codes.purpose, 'verification'), isNull(codes.usedAt)));
        await tx.update(mcpTokens).set({ enabled: false, updatedAt: now }).where(eq(mcpTokens.userId, userRow.id));
        await tx.update(mcpApiTokens).set({ enabled: false }).where(eq(mcpApiTokens.userId, userRow.id));
        return mapUser(updated);
      });
    },

    async verifyUserAndRevokeCodes({ codeHash, now }) {
      assertEpoch(now, 'now');
      return db.transaction(async (tx) => {
        const presented = await findValidCode(tx, 'verification', codeHash, now);
        if (!presented) return null;
        const [userRow] = presented.userId
          ? await tx.select().from(users).where(eq(users.id, presented.userId)).limit(1)
          : [];
        if (!userRow) {
          await tx.update(codes).set({ usedAt: now }).where(eq(codes.id, presented.id));
          return null;
        }
        if (userRow.verifiedAt !== null) {
          await tx.update(codes).set({ usedAt: now }).where(eq(codes.id, presented.id));
          await tx.update(codes).set({ usedAt: now }).where(and(eq(codes.userId, userRow.id), eq(codes.purpose, 'verification'), isNull(codes.usedAt)));
          return null;
        }
        await tx.update(codes).set({ usedAt: now }).where(eq(codes.id, presented.id));
        const [updated] = await tx.update(users).set({ verifiedAt: now }).where(eq(users.id, userRow.id)).returning();
        await tx.update(codes).set({ usedAt: now }).where(and(eq(codes.userId, userRow.id), eq(codes.purpose, 'verification'), isNull(codes.usedAt)));
        return mapUser(updated);
      });
    },

    async getMcpTokenConfig(userId) {
      const [row] = await db.select().from(mcpTokens).where(eq(mcpTokens.userId, userId)).limit(1);
      return mapMcpToken(row);
    },

    async upsertMcpTokenConfig({ userId, enabled, tokenHash = null, tokenPrefix = null, now }) {
      assertEpoch(now, 'now');
      const [saved] = await db
        .insert(mcpTokens)
        .values({
          userId,
          enabled: Boolean(enabled),
          tokenHash: tokenHash ?? null,
          tokenPrefix: tokenPrefix ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: mcpTokens.userId,
          set: {
            enabled: Boolean(enabled),
            tokenHash: tokenHash ?? null,
            tokenPrefix: tokenPrefix ?? null,
            updatedAt: now,
          },
        })
        .returning();
      return mapMcpToken(saved);
    },

    async findUserByMcpTokenHash(tokenHash) {
      if (typeof tokenHash !== 'string' || tokenHash.length === 0) return null;
      const [apiToken] = await db
        .select()
        .from(mcpApiTokens)
        .where(and(eq(mcpApiTokens.tokenHash, tokenHash), isNull(mcpApiTokens.revokedAt)))
        .limit(1);
      if (apiToken) {
        const [userRow] = await db.select().from(users).where(eq(users.id, apiToken.userId)).limit(1);
        const user = mapUser(userRow);
        if (!user) return null;
        return {
          user,
          disabled: Boolean(userRow?.disabledAt != null),
          mcp: {
            enabled: Boolean(apiToken.enabled),
            tokenId: apiToken.id,
            tokenName: apiToken.name,
            tokenPrefix: apiToken.tokenPrefix,
            createdAt: Number(apiToken.createdAt),
            updatedAt: Number(apiToken.lastUsedAt ?? apiToken.createdAt),
          },
        };
      }
      const [mcpRow] = await db.select().from(mcpTokens).where(eq(mcpTokens.tokenHash, tokenHash)).limit(1);
      const mcp = mapMcpToken(mcpRow);
      if (!mcp) return null;
      const [userRow] = await db.select().from(users).where(eq(users.id, mcp.userId)).limit(1);
      const user = mapUser(userRow);
      if (!user) return null;
      return {
        user,
        disabled: Boolean(userRow?.disabledAt != null),
        mcp: {
          enabled: mcp.enabled,
          tokenId: null,
          tokenName: 'Default',
          tokenPrefix: mcp.tokenPrefix,
          createdAt: mcp.createdAt,
          updatedAt: mcp.updatedAt,
        },
      };
    },

    async listMcpTokens(userId) {
      const rows = await db
        .select()
        .from(mcpApiTokens)
        .where(and(eq(mcpApiTokens.userId, userId), isNull(mcpApiTokens.revokedAt)))
        .orderBy(desc(mcpApiTokens.createdAt));
      return rows.map(mapMcpApiToken);
    },

    async createMcpToken({ userId, name, tokenHash, tokenPrefix, now }) {
      assertEpoch(now, 'now');
      const id = randomUUID();
      const safeName = String(name || 'Token').slice(0, 80);
      await db.insert(mcpApiTokens).values({
        id,
        userId,
        name: safeName,
        tokenHash,
        tokenPrefix,
        enabled: true,
        createdAt: now,
        lastUsedAt: null,
        revokedAt: null,
      });
      return { id, name: safeName, tokenPrefix, enabled: true, createdAt: now, lastUsedAt: null };
    },

    async revokeMcpToken({ userId, tokenId, now }) {
      assertEpoch(now, 'now');
      const rows = await db
        .update(mcpApiTokens)
        .set({ enabled: false, revokedAt: now })
        .where(and(eq(mcpApiTokens.userId, userId), eq(mcpApiTokens.id, tokenId), isNull(mcpApiTokens.revokedAt)))
        .returning({ id: mcpApiTokens.id });
      return rows.length > 0;
    },

    async touchMcpToken({ tokenId, now }) {
      if (!tokenId) return;
      assertEpoch(now, 'now');
      await db.update(mcpApiTokens).set({ lastUsedAt: now }).where(eq(mcpApiTokens.id, tokenId));
    },

    async recordMcpAudit({ userId, tokenId = null, tokenName = null, method, toolName = null, status, now }) {
      assertEpoch(now, 'now');
      await db.transaction(async (tx) => {
        await tx.insert(mcpAuditLog).values({
          id: randomUUID(),
          userId,
          tokenId: tokenId ?? null,
          tokenName: tokenName ?? null,
          method: String(method || ''),
          toolName: toolName ?? null,
          status: String(status || 'ok'),
          createdAt: now,
        });
        const keep = await tx
          .select({ id: mcpAuditLog.id })
          .from(mcpAuditLog)
          .where(eq(mcpAuditLog.userId, userId))
          .orderBy(desc(mcpAuditLog.createdAt))
          .limit(100);
        if (keep.length === 100) {
          await tx
            .delete(mcpAuditLog)
            .where(and(eq(mcpAuditLog.userId, userId), notInArray(mcpAuditLog.id, keep.map((r) => r.id))));
        }
      });
    },

    async listMcpAudit({ userId, limit = 50 }) {
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
      const rows = await db
        .select()
        .from(mcpAuditLog)
        .where(eq(mcpAuditLog.userId, userId))
        .orderBy(desc(mcpAuditLog.createdAt))
        .limit(safeLimit);
      return rows.map((row) => ({
        id: row.id,
        tokenId: row.tokenId ?? null,
        tokenName: row.tokenName ?? null,
        method: row.method,
        toolName: row.toolName ?? null,
        status: row.status,
        createdAt: Number(row.createdAt),
      }));
    },
  };
}
