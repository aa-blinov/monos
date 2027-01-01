import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNotNull, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { CloudError } from '../../errors.js';
import { authChallenges, codes, mcpApiTokens, mcpAuditLog, mcpTokens, oauthClients, oauthCodes, oauthTokens, sessions, userPasskeys, users } from '../schema.js';
import { assertEpoch, isUniqueViolation, pgConstraintName, validStoredExpiry } from './helpers.js';

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

const SCOPE_RANK = { 'mcp:read': 1, 'mcp:write': 2, 'mcp:admin': 3 };

function maxScopeRank(scopeStr) {
  let max = 0;
  for (const part of String(scopeStr || '').split(/[\s,]+/)) {
    const r = SCOPE_RANK[part.trim()] || 0;
    if (r > max) max = r;
  }
  return max;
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

const DEFAULT_MCP_SCOPES = 'mcp:read mcp:write mcp:admin';

function mapMcpApiToken(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    scopes: row.scopes || DEFAULT_MCP_SCOPES,
    enabled: Boolean(row.enabled),
    createdAt: Number(row.createdAt),
    lastUsedAt: row.lastUsedAt === null || row.lastUsedAt === undefined ? null : Number(row.lastUsedAt),
  };
}

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapOAuthClient(row) {
  if (!row) return null;
  return {
    clientId: row.clientId,
    clientSecretHash: row.clientSecretHash ?? null,
    clientName: row.clientName,
    redirectUris: parseJsonArray(row.redirectUrisJson),
    grantTypes: parseJsonArray(row.grantTypesJson),
    responseTypes: parseJsonArray(row.responseTypesJson),
    tokenEndpointAuthMethod: row.tokenEndpointAuthMethod,
    scope: row.scope,
    clientUri: row.clientUri ?? null,
    logoUri: row.logoUri ?? null,
    createdAt: Number(row.createdAt),
  };
}

function mapOAuthCode(row) {
  if (!row) return null;
  return {
    codeHash: row.codeHash,
    grantId: row.grantId,
    clientId: row.clientId,
    userId: row.userId,
    redirectUri: row.redirectUri,
    codeChallenge: row.codeChallenge,
    codeChallengeMethod: row.codeChallengeMethod,
    scope: row.scope,
    resource: row.resource,
    expiresAt: Number(row.expiresAt),
    usedAt: row.usedAt === null || row.usedAt === undefined ? null : Number(row.usedAt),
    createdAt: Number(row.createdAt),
  };
}

function mapOAuthToken(row) {
  if (!row) return null;
  return {
    id: row.id,
    grantId: row.grantId,
    userId: row.userId,
    clientId: row.clientId,
    clientName: row.clientName,
    scope: row.scope,
    resource: row.resource,
    accessExpiresAt: Number(row.accessExpiresAt),
    refreshExpiresAt: row.refreshExpiresAt === null || row.refreshExpiresAt === undefined ? null : Number(row.refreshExpiresAt),
    createdAt: Number(row.createdAt),
    lastUsedAt: row.lastUsedAt === null || row.lastUsedAt === undefined ? null : Number(row.lastUsedAt),
    rotatedAt: row.rotatedAt === null || row.rotatedAt === undefined ? null : Number(row.rotatedAt),
    revokedAt: row.revokedAt === null || row.revokedAt === undefined ? null : Number(row.revokedAt),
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

    async touchSession({ tokenHash, now, minIntervalMs = 0 }) {
      assertEpoch(now, 'now');
      if (minIntervalMs > 0) {
        await db
          .update(sessions)
          .set({ lastSeenAt: now })
          .where(and(eq(sessions.tokenHash, tokenHash), or(isNull(sessions.lastSeenAt), lte(sessions.lastSeenAt, now - minIntervalMs))));
        return;
      }
      await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.tokenHash, tokenHash));
    },

    async findActiveSessionWithUser({ tokenHash, now }) {
      assertEpoch(now, 'now');
      const [row] = await db
        .select({
          sessionUserId: sessions.userId,
          sessionTokenHash: sessions.tokenHash,
          sessionExpiresAt: sessions.expiresAt,
          sessionLastSeenAt: sessions.lastSeenAt,
          user: users,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
        .limit(1);
      if (!row) return null;
      const session = {
        userId: row.sessionUserId,
        tokenHash: row.sessionTokenHash,
        expiresAt: Number(row.sessionExpiresAt),
        lastSeenAt: row.sessionLastSeenAt === null || row.sessionLastSeenAt === undefined ? null : Number(row.sessionLastSeenAt),
      };
      const expiresAt = validStoredExpiry(session);
      if (expiresAt === null || expiresAt <= now) return null;
      const user = mapUser(row.user);
      if (!user) return null;
      return {
        session,
        user,
        disabled: Boolean(row.user?.disabledAt !== null && row.user?.disabledAt !== undefined),
      };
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
          await tx.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.userId, userId), isNull(oauthTokens.revokedAt)));
          await tx.update(oauthCodes).set({ usedAt: now }).where(and(eq(oauthCodes.userId, userId), isNull(oauthCodes.usedAt)));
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
        await tx.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.userId, userRow.id), isNull(oauthTokens.revokedAt)));
        await tx.update(oauthCodes).set({ usedAt: now }).where(and(eq(oauthCodes.userId, userRow.id), isNull(oauthCodes.usedAt)));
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
            scopes: apiToken.scopes || DEFAULT_MCP_SCOPES,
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
          scopes: DEFAULT_MCP_SCOPES,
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

    async createMcpToken({ userId, name, tokenHash, tokenPrefix, scopes = DEFAULT_MCP_SCOPES, now }) {
      assertEpoch(now, 'now');
      const id = randomUUID();
      const safeName = String(name || 'Token').slice(0, 80);
      const safeScopes = String(scopes || DEFAULT_MCP_SCOPES).trim() || DEFAULT_MCP_SCOPES;
      await db.insert(mcpApiTokens).values({
        id,
        userId,
        name: safeName,
        tokenHash,
        tokenPrefix,
        scopes: safeScopes,
        enabled: true,
        createdAt: now,
        lastUsedAt: null,
        revokedAt: null,
      });
      return { id, name: safeName, tokenPrefix, scopes: safeScopes, enabled: true, createdAt: now, lastUsedAt: null };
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

    async createOAuthClient({
      clientId,
      clientSecretHash = null,
      clientName,
      redirectUris,
      grantTypes,
      responseTypes,
      tokenEndpointAuthMethod,
      scope,
      clientUri = null,
      logoUri = null,
      now,
    }) {
      assertEpoch(now, 'now');
      const values = {
        clientId,
        clientSecretHash: clientSecretHash ?? null,
        clientName: String(clientName || 'MCP Client').slice(0, 120),
        redirectUrisJson: JSON.stringify(redirectUris || []),
        grantTypesJson: JSON.stringify(grantTypes || ['authorization_code', 'refresh_token']),
        responseTypesJson: JSON.stringify(responseTypes || ['code']),
        tokenEndpointAuthMethod: String(tokenEndpointAuthMethod || 'none'),
        scope: String(scope || DEFAULT_MCP_SCOPES),
        clientUri: clientUri ?? null,
        logoUri: logoUri ?? null,
        createdAt: now,
      };
      await db.insert(oauthClients).values(values);
      return mapOAuthClient(values);
    },

    async findOAuthClient(clientId) {
      if (typeof clientId !== 'string' || !clientId) return null;
      const [row] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1);
      return mapOAuthClient(row);
    },

    async createOAuthCode({
      codeHash,
      grantId,
      clientId,
      userId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      scope,
      resource = '',
      expiresAt,
      now,
    }) {
      assertEpoch(now, 'now');
      assertEpoch(expiresAt, 'expiresAt');
      const values = {
        codeHash,
        grantId,
        clientId,
        userId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        resource: String(resource || ''),
        expiresAt,
        usedAt: null,
        createdAt: now,
      };
      await db.insert(oauthCodes).values(values);
      return mapOAuthCode(values);
    },

    async consumeOAuthCode({ codeHash, now }) {
      assertEpoch(now, 'now');
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(oauthCodes).where(eq(oauthCodes.codeHash, codeHash)).limit(1);
        if (!row) return { status: 'missing' };
        if (row.usedAt !== null && row.usedAt !== undefined) {
          await tx.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.grantId, row.grantId), isNull(oauthTokens.revokedAt)));
          return { status: 'replayed', grantId: row.grantId };
        }
        const expiresAt = validStoredExpiry({ expiresAt: Number(row.expiresAt) });
        if (expiresAt === null || expiresAt <= now) {
          await tx.update(oauthCodes).set({ usedAt: now }).where(eq(oauthCodes.codeHash, codeHash));
          return { status: 'expired' };
        }
        const updated = await tx
          .update(oauthCodes)
          .set({ usedAt: now })
          .where(and(eq(oauthCodes.codeHash, codeHash), isNull(oauthCodes.usedAt)))
          .returning();
        if (updated.length === 0) {
          await tx.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.grantId, row.grantId), isNull(oauthTokens.revokedAt)));
          return { status: 'replayed', grantId: row.grantId };
        }
        return { status: 'ok', code: mapOAuthCode(updated[0]) };
      });
    },

    async createOAuthToken({
      id,
      grantId,
      userId,
      clientId,
      clientName,
      accessTokenHash,
      refreshTokenHash = null,
      scope,
      resource = '',
      accessExpiresAt,
      refreshExpiresAt = null,
      now,
    }) {
      assertEpoch(now, 'now');
      assertEpoch(accessExpiresAt, 'accessExpiresAt');
      if (refreshExpiresAt !== null) assertEpoch(refreshExpiresAt, 'refreshExpiresAt');
      const values = {
        id,
        grantId,
        userId,
        clientId,
        clientName: String(clientName || 'MCP Client').slice(0, 120),
        accessTokenHash,
        refreshTokenHash: refreshTokenHash ?? null,
        scope,
        resource: String(resource || ''),
        accessExpiresAt,
        refreshExpiresAt: refreshExpiresAt ?? null,
        createdAt: now,
        lastUsedAt: null,
        rotatedAt: null,
        revokedAt: null,
      };
      await db.insert(oauthTokens).values(values);
      return mapOAuthToken(values);
    },

    async findOAuthAccessToken({ tokenHash, now }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return null;
      const [row] = await db
        .select()
        .from(oauthTokens)
        .where(and(
          eq(oauthTokens.accessTokenHash, tokenHash),
          isNull(oauthTokens.revokedAt),
          isNull(oauthTokens.rotatedAt),
        ))
        .limit(1);
      if (!row) return null;
      const expiresAt = validStoredExpiry({ expiresAt: Number(row.accessExpiresAt) });
      if (expiresAt === null || expiresAt <= now) return null;
      const [userRow] = await db.select().from(users).where(eq(users.id, row.userId)).limit(1);
      const user = mapUser(userRow);
      if (!user) return null;
      return {
        user,
        disabled: Boolean(userRow?.disabledAt != null),
        token: mapOAuthToken(row),
      };
    },

    async touchOAuthToken({ tokenId, now }) {
      if (!tokenId) return;
      assertEpoch(now, 'now');
      await db.update(oauthTokens).set({ lastUsedAt: now }).where(eq(oauthTokens.id, tokenId));
    },

    async rotateOAuthRefreshToken({
      refreshTokenHash,
      nextId,
      nextAccessTokenHash,
      nextRefreshTokenHash,
      nextScope = null,
      expectedClientId = null,
      nextAccessExpiresAt,
      nextRefreshExpiresAt,
      now,
    }) {
      assertEpoch(now, 'now');
      assertEpoch(nextAccessExpiresAt, 'nextAccessExpiresAt');
      if (nextRefreshExpiresAt !== null) assertEpoch(nextRefreshExpiresAt, 'nextRefreshExpiresAt');
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(oauthTokens)
          .where(eq(oauthTokens.refreshTokenHash, refreshTokenHash))
          .limit(1);
        if (!row) return { status: 'missing' };
        if (row.revokedAt !== null && row.revokedAt !== undefined) return { status: 'revoked' };
        if (row.rotatedAt !== null && row.rotatedAt !== undefined) {
          await tx.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.grantId, row.grantId), isNull(oauthTokens.revokedAt)));
          return { status: 'reused', grantId: row.grantId };
        }
        if (row.refreshExpiresAt !== null && row.refreshExpiresAt !== undefined && Number(row.refreshExpiresAt) <= now) {
          return { status: 'expired' };
        }
        if (expectedClientId && row.clientId !== expectedClientId) {
          await tx.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.grantId, row.grantId), isNull(oauthTokens.revokedAt)));
          return { status: 'client_mismatch', grantId: row.grantId };
        }
        if (nextScope && maxScopeRank(nextScope) > maxScopeRank(row.scope)) {
          return { status: 'invalid_scope' };
        }
        const marked = await tx
          .update(oauthTokens)
          .set({ rotatedAt: now })
          .where(and(eq(oauthTokens.id, row.id), isNull(oauthTokens.rotatedAt), isNull(oauthTokens.revokedAt)))
          .returning();
        if (marked.length === 0) {
          await tx.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.grantId, row.grantId), isNull(oauthTokens.revokedAt)));
          return { status: 'reused', grantId: row.grantId };
        }
        const nextValues = {
          id: nextId,
          grantId: row.grantId,
          userId: row.userId,
          clientId: row.clientId,
          clientName: row.clientName,
          accessTokenHash: nextAccessTokenHash,
          refreshTokenHash: nextRefreshTokenHash,
          scope: nextScope || row.scope,
          resource: row.resource,
          accessExpiresAt: nextAccessExpiresAt,
          refreshExpiresAt: nextRefreshExpiresAt ?? null,
          createdAt: now,
          lastUsedAt: null,
          rotatedAt: null,
          revokedAt: null,
        };
        await tx.insert(oauthTokens).values(nextValues);
        return { status: 'ok', token: mapOAuthToken(nextValues), previous: mapOAuthToken(row) };
      });
    },

    async revokeOAuthTokenByHash({ tokenHash, clientId = null, now }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return false;
      return db.transaction(async (tx) => {
        const [accessMatch] = await tx.select().from(oauthTokens).where(eq(oauthTokens.accessTokenHash, tokenHash)).limit(1);
        const [refreshMatch] = accessMatch ? [null] : await tx.select().from(oauthTokens).where(eq(oauthTokens.refreshTokenHash, tokenHash)).limit(1);
        const target = accessMatch || refreshMatch;
        if (!target) return false;
        if (clientId && target.clientId !== clientId) return false;
        const rows = await tx
          .update(oauthTokens)
          .set({ revokedAt: now })
          .where(and(eq(oauthTokens.grantId, target.grantId), isNull(oauthTokens.revokedAt)))
          .returning({ id: oauthTokens.id });
        return rows.length > 0;
      });
    },

    async listOAuthGrants(userId, now) {
      assertEpoch(now, 'now');
      const rows = await db
        .select()
        .from(oauthTokens)
        .where(and(
          eq(oauthTokens.userId, userId),
          isNull(oauthTokens.revokedAt),
          isNull(oauthTokens.rotatedAt),
        ))
        .orderBy(desc(oauthTokens.createdAt));
      return rows
        .filter((r) => (r.refreshExpiresAt !== null && r.refreshExpiresAt !== undefined ? Number(r.refreshExpiresAt) > now : Number(r.accessExpiresAt) > now))
        .map((r) => ({
          grantId: r.grantId,
          clientId: r.clientId,
          clientName: r.clientName,
          scope: r.scope,
          createdAt: Number(r.createdAt),
          lastUsedAt: r.lastUsedAt === null || r.lastUsedAt === undefined ? null : Number(r.lastUsedAt),
          expiresAt: r.refreshExpiresAt === null || r.refreshExpiresAt === undefined ? Number(r.accessExpiresAt) : Number(r.refreshExpiresAt),
        }));
    },

    async revokeOAuthGrant({ userId, grantId, now }) {
      assertEpoch(now, 'now');
      const rows = await db
        .update(oauthTokens)
        .set({ revokedAt: now })
        .where(and(eq(oauthTokens.userId, userId), eq(oauthTokens.grantId, grantId), isNull(oauthTokens.revokedAt)))
        .returning({ id: oauthTokens.id });
      return rows.length > 0;
    },

    async pruneExpiredAuthRecords({
      now,
      codeRetentionMs = 60 * 60 * 1000,
      tokenRetentionMs = 7 * 24 * 60 * 60 * 1000,
      clientRetentionMs = 30 * 24 * 60 * 60 * 1000,
    }) {
      assertEpoch(now, 'now');
      const codeCutoff = now - codeRetentionMs;
      const tokenCutoff = now - tokenRetentionMs;
      const clientCutoff = now - clientRetentionMs;

      return db.transaction(async (tx) => {
        const delSessions = await tx
          .delete(sessions)
          .where(lte(sessions.expiresAt, now))
          .returning({ id: sessions.id });
        const delCodes = await tx
          .delete(codes)
          .where(or(lte(codes.expiresAt, codeCutoff), and(isNotNull(codes.usedAt), lte(codes.usedAt, codeCutoff))))
          .returning({ id: codes.id });
        const delOAuthCodes = await tx
          .delete(oauthCodes)
          .where(or(lte(oauthCodes.expiresAt, codeCutoff), and(isNotNull(oauthCodes.usedAt), lte(oauthCodes.usedAt, codeCutoff))))
          .returning({ codeHash: oauthCodes.codeHash });
        const delOAuthTokens = await tx
          .delete(oauthTokens)
          .where(or(
            and(isNotNull(oauthTokens.revokedAt), lte(oauthTokens.revokedAt, tokenCutoff)),
            and(isNotNull(oauthTokens.rotatedAt), lte(oauthTokens.rotatedAt, tokenCutoff)),
            and(isNotNull(oauthTokens.refreshExpiresAt), lte(oauthTokens.refreshExpiresAt, tokenCutoff)),
            and(isNull(oauthTokens.refreshExpiresAt), lte(oauthTokens.accessExpiresAt, tokenCutoff)),
          ))
          .returning({ id: oauthTokens.id });
        const delOAuthClients = await tx
          .delete(oauthClients)
          .where(and(
            lte(oauthClients.createdAt, clientCutoff),
            sql`NOT EXISTS (SELECT 1 FROM oauth_tokens WHERE oauth_tokens.client_id = ${oauthClients.clientId})`,
            sql`NOT EXISTS (SELECT 1 FROM oauth_codes WHERE oauth_codes.client_id = ${oauthClients.clientId})`,
          ))
          .returning({ clientId: oauthClients.clientId });
        const delChallenges = await tx
          .delete(authChallenges)
          .where(lte(authChallenges.expiresAt, now))
          .returning({ tokenHash: authChallenges.tokenHash });

        return {
          removedSessions: delSessions.length,
          removedCodes: delCodes.length,
          removedOAuthCodes: delOAuthCodes.length,
          removedOAuthTokens: delOAuthTokens.length,
          removedOAuthClients: delOAuthClients.length,
          removedAuthChallenges: delChallenges.length,
        };
      });
    },

    async getUserTotp(userId) {
      if (typeof userId !== 'string' || !userId) return null;
      const [row] = await db
        .select({
          secret: users.totpSecret,
          enabledAt: users.totpEnabledAt,
          recoveryCodesJson: users.totpRecoveryCodesJson,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!row || !row.secret) return null;
      return {
        secret: row.secret,
        enabledAt: row.enabledAt === null || row.enabledAt === undefined ? null : Number(row.enabledAt),
        recoveryCodesJson: row.recoveryCodesJson ?? '[]',
      };
    },

    async setUserTotp({ userId, secret, enabledAt, recoveryCodesJson }) {
      assertEpoch(enabledAt, 'enabledAt');
      const [updated] = await db
        .update(users)
        .set({
          totpSecret: String(secret),
          totpEnabledAt: enabledAt,
          totpRecoveryCodesJson: String(recoveryCodesJson || '[]'),
        })
        .where(eq(users.id, userId))
        .returning({ id: users.id });
      return Boolean(updated);
    },

    async clearUserTotp(userId) {
      const [updated] = await db
        .update(users)
        .set({ totpSecret: null, totpEnabledAt: null, totpRecoveryCodesJson: null })
        .where(eq(users.id, userId))
        .returning({ id: users.id });
      return Boolean(updated);
    },

    async updateUserRecoveryCodes({ userId, recoveryCodesJson, expectedJson }) {
      const [updated] = await db
        .update(users)
        .set({ totpRecoveryCodesJson: String(recoveryCodesJson || '[]') })
        .where(expectedJson === undefined
          ? eq(users.id, userId)
          : and(eq(users.id, userId), eq(users.totpRecoveryCodesJson, expectedJson)))
        .returning({ id: users.id });
      return Boolean(updated);
    },

    async createAuthChallenge({ tokenHash, kind, userId = null, payloadJson = '{}', expiresAt, now }) {
      assertEpoch(now, 'now');
      assertEpoch(expiresAt, 'expiresAt');
      const inserted = await db.insert(authChallenges).values({
        tokenHash,
        kind,
        userId: userId ?? null,
        payloadJson: String(payloadJson || '{}'),
        expiresAt,
        createdAt: now,
      }).onConflictDoNothing().returning({ tokenHash: authChallenges.tokenHash });
      if (inserted.length === 0) return null;
      return { tokenHash, kind, userId: userId ?? null, payloadJson: String(payloadJson || '{}'), expiresAt, createdAt: now };
    },

    // Counts the try and answers the challenge, or null once it expired or ran out of tries.
    async attemptAuthChallenge({ tokenHash, kind, now, maxAttempts }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return null;
      const attempts = sql`coalesce((${authChallenges.payloadJson}::jsonb->>'attempts')::int, 0)`;
      const [row] = await db
        .update(authChallenges)
        .set({ payloadJson: sql`jsonb_set(${authChallenges.payloadJson}::jsonb, '{attempts}', to_jsonb(${attempts} + 1))::text` })
        .where(and(
          eq(authChallenges.tokenHash, tokenHash),
          eq(authChallenges.kind, kind),
          gt(authChallenges.expiresAt, now),
          sql`${attempts} < ${maxAttempts}`,
        ))
        .returning();
      return row ? { userId: row.userId ?? null, payloadJson: row.payloadJson } : null;
    },

    async consumeAuthChallenge({ tokenHash, kind, now }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return null;
      const [row] = await db
        .delete(authChallenges)
        .where(and(eq(authChallenges.tokenHash, tokenHash), eq(authChallenges.kind, kind), gt(authChallenges.expiresAt, now)))
        .returning();
      if (!row) return null;
      return {
        tokenHash: row.tokenHash,
        kind: row.kind,
        userId: row.userId ?? null,
        payloadJson: row.payloadJson ?? '{}',
        expiresAt: Number(row.expiresAt),
        createdAt: Number(row.createdAt),
      };
    },

    async createPasskey({
      id = randomUUID(),
      userId,
      credentialId,
      publicKeySpki,
      algorithm,
      signCount = 0,
      name = '',
      transports = [],
      createdAt,
    }) {
      assertEpoch(createdAt, 'createdAt');
      const values = {
        id,
        userId,
        credentialId,
        publicKeySpki,
        algorithm: Number(algorithm),
        signCount: Number(signCount || 0),
        name: String(name || '').slice(0, 80),
        transportsJson: JSON.stringify(Array.isArray(transports) ? transports : []),
        createdAt,
        lastUsedAt: null,
      };
      try {
        await db.insert(userPasskeys).values(values);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new CloudError(409, 'passkey_exists', 'Passkey is already registered');
        }
        throw err;
      }
      return {
        id: values.id,
        userId: values.userId,
        credentialId: values.credentialId,
        publicKeySpki: values.publicKeySpki,
        algorithm: values.algorithm,
        signCount: values.signCount,
        name: values.name,
        transports: Array.isArray(transports) ? [...transports] : [],
        createdAt: values.createdAt,
        lastUsedAt: null,
      };
    },

    async listPasskeysForUser(userId) {
      const rows = await db
        .select()
        .from(userPasskeys)
        .where(eq(userPasskeys.userId, userId))
        .orderBy(desc(userPasskeys.createdAt));
      return rows.map((r) => {
        let transports = [];
        try { transports = JSON.parse(r.transportsJson || '[]'); } catch { transports = []; }
        return {
          id: r.id,
          userId: r.userId,
          credentialId: r.credentialId,
          algorithm: Number(r.algorithm),
          signCount: Number(r.signCount || 0),
          name: r.name || '',
          transports: Array.isArray(transports) ? transports : [],
          createdAt: Number(r.createdAt),
          lastUsedAt: r.lastUsedAt === null || r.lastUsedAt === undefined ? null : Number(r.lastUsedAt),
        };
      });
    },

    async findPasskeyByCredentialId(credentialId) {
      if (typeof credentialId !== 'string' || !credentialId) return null;
      const [r] = await db
        .select()
        .from(userPasskeys)
        .where(eq(userPasskeys.credentialId, credentialId))
        .limit(1);
      if (!r) return null;
      let transports = [];
      try { transports = JSON.parse(r.transportsJson || '[]'); } catch { transports = []; }
      return {
        id: r.id,
        userId: r.userId,
        credentialId: r.credentialId,
        publicKeySpki: r.publicKeySpki,
        algorithm: Number(r.algorithm),
        signCount: Number(r.signCount || 0),
        name: r.name || '',
        transports: Array.isArray(transports) ? transports : [],
        createdAt: Number(r.createdAt),
        lastUsedAt: r.lastUsedAt === null || r.lastUsedAt === undefined ? null : Number(r.lastUsedAt),
      };
    },

    async updatePasskeyUsage({ id, signCount, lastUsedAt }) {
      assertEpoch(lastUsedAt, 'lastUsedAt');
      await db
        .update(userPasskeys)
        .set({ signCount: Number(signCount || 0), lastUsedAt })
        .where(eq(userPasskeys.id, id));
    },

    async deletePasskeyForUser({ userId, id }) {
      const deleted = await db
        .delete(userPasskeys)
        .where(and(eq(userPasskeys.userId, userId), eq(userPasskeys.id, id)))
        .returning({ id: userPasskeys.id });
      return deleted.length > 0;
    },
  };
}
