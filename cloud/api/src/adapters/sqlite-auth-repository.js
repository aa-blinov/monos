import { randomUUID } from 'node:crypto';
import { CloudError } from '../errors.js';
import { assertValidEpochMs, isValidEpochMs } from '../auth/time.js';
import { bindValue } from './sqlite-db.js';

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

function assertEpoch(value, name) {
  return assertValidEpochMs(value, 'invalid_epoch', `${name} must be a nonnegative safe-integer epoch milliseconds`);
}

function validStoredExpiry(record) {
  return record && isValidEpochMs(record.expiresAt) ? record.expiresAt : null;
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    verifiedAt: row.verified_at === undefined ? null : row.verified_at,
  };
}

function mapCode(row) {
  if (!row) return null;
  return {
    id: row.id,
    purpose: row.purpose,
    email: row.email,
    userId: row.user_id === undefined ? null : row.user_id,
    codeHash: row.code_hash,
    expiresAt: row.expires_at,
    usedAt: row.used_at === undefined ? null : row.used_at,
  };
}

function mapSession(row) {
  if (!row) return null;
  return {
    userId: row.user_id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
  };
}

function isUniqueConstraintError(err) {
  const msg = String(err?.message || '');
  return msg.includes('UNIQUE constraint failed') || err?.errcode === 2067 || err?.errcode === 1555;
}

export function createSqliteAuthRepository(handle) {
  const { db, runInTransaction } = handle;

  const stmtCountOwners = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'owner'");
  const stmtInsertUser = db.prepare(
    'INSERT INTO users (id, email, password_hash, role, verified_at) VALUES (?, ?, ?, ?, ?)',
  );
  const stmtFindUserByEmail = db.prepare('SELECT * FROM users WHERE email = ?');
  const stmtFindUserById = db.prepare('SELECT * FROM users WHERE id = ?');
  const stmtMarkVerified = db.prepare('UPDATE users SET verified_at = ? WHERE id = ?');
  const stmtUpdatePassword = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');

  const stmtInsertCode = db.prepare(
    'INSERT INTO codes (id, purpose, email, user_id, code_hash, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
  );
  const stmtFindCode = db.prepare('SELECT * FROM codes WHERE purpose = ? AND code_hash = ? LIMIT 1');
  const stmtConsumeCode = db.prepare('UPDATE codes SET used_at = ? WHERE id = ?');
  const stmtRevokeUserCodesByPurpose = db.prepare(
    'UPDATE codes SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL',
  );

  const stmtInsertSession = db.prepare(
    'INSERT OR REPLACE INTO sessions (id, token_hash, user_id, expires_at, created_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const stmtFindSession = db.prepare('SELECT * FROM sessions WHERE token_hash = ?');
  const stmtListUserSessions = db.prepare('SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY COALESCE(last_seen_at, created_at, 0) DESC');
  const stmtFindSessionById = db.prepare('SELECT * FROM sessions WHERE user_id = ? AND id = ?');
  const stmtRevokeSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const stmtRevokeSessionById = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id = ?');
  const stmtRevokeOtherSessions = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?');
  const stmtListOtherSessionHashes = db.prepare('SELECT token_hash FROM sessions WHERE user_id = ? AND token_hash != ?');
  const stmtTouchSession = db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?');
  const stmtRevokeUserSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');

  const stmtGetMcpToken = db.prepare('SELECT * FROM mcp_tokens WHERE user_id = ?');
  const stmtFindMcpTokenByHash = db.prepare('SELECT * FROM mcp_tokens WHERE token_hash = ? LIMIT 1');
  const stmtUpsertMcpToken = db.prepare(`
    INSERT INTO mcp_tokens (user_id, enabled, token_hash, token_prefix, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      enabled = excluded.enabled,
      token_hash = excluded.token_hash,
      token_prefix = excluded.token_prefix,
      updated_at = excluded.updated_at
  `);
  const stmtDisableUserMcpToken = db.prepare('UPDATE mcp_tokens SET enabled = 0, updated_at = ? WHERE user_id = ?');
  const stmtDisableUserMcpApiTokens = db.prepare('UPDATE mcp_api_tokens SET enabled = 0 WHERE user_id = ?');
  const stmtListMcpApiTokens = db.prepare('SELECT * FROM mcp_api_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC');
  const stmtInsertMcpApiToken = db.prepare(`
    INSERT INTO mcp_api_tokens (id, user_id, name, token_hash, token_prefix, enabled, created_at, last_used_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, NULL, NULL)
  `);
  const stmtFindMcpApiTokenByHash = db.prepare('SELECT * FROM mcp_api_tokens WHERE token_hash = ? AND revoked_at IS NULL LIMIT 1');
  const stmtRevokeMcpApiToken = db.prepare('UPDATE mcp_api_tokens SET enabled = 0, revoked_at = ? WHERE user_id = ? AND id = ? AND revoked_at IS NULL');
  const stmtTouchMcpApiToken = db.prepare('UPDATE mcp_api_tokens SET last_used_at = ? WHERE id = ?');
  const stmtInsertMcpAudit = db.prepare(`
    INSERT INTO mcp_audit_log (id, user_id, token_id, token_name, method, tool_name, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtPruneMcpAudit = db.prepare(`
    DELETE FROM mcp_audit_log WHERE user_id = ? AND id NOT IN (
      SELECT id FROM mcp_audit_log WHERE user_id = ? ORDER BY created_at DESC LIMIT 100
    )
  `);
  const stmtListMcpAudit = db.prepare('SELECT * FROM mcp_audit_log WHERE user_id = ? ORDER BY created_at DESC LIMIT ?');

  const stmtListUsers = db.prepare('SELECT id, email, role, verified_at, created_at, disabled_at FROM users ORDER BY role DESC, email ASC');
  const stmtSetUserDisabled = db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?');
  const stmtListActiveInvites = db.prepare("SELECT id, email, expires_at, created_at FROM codes WHERE purpose = 'invite' AND used_at IS NULL AND expires_at > ? ORDER BY expires_at DESC");
  const stmtRevokeInvite = db.prepare("UPDATE codes SET used_at = ? WHERE id = ? AND purpose = 'invite' AND used_at IS NULL");

  function mapMcpToken(row) {
    if (!row) return null;
    return {
      userId: row.user_id,
      enabled: Boolean(row.enabled),
      tokenHash: row.token_hash === undefined ? null : row.token_hash,
      tokenPrefix: row.token_prefix === undefined ? null : row.token_prefix,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function countOwners() {
    const row = stmtCountOwners.get();
    return Number(row?.cnt ?? 0);
  }

  function insertUser({ email, passwordHash, role, verifiedAt }) {
    const normalizedEmail = normalizeEmail(email);
    const id = randomUUID();
    try {
      stmtInsertUser.run(id, normalizedEmail, passwordHash, role, bindValue(verifiedAt));
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        const msg = String(err?.message || '');
        if (msg.includes('users.email')) {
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

    countOwners,

    createUser({ email, passwordHash, role, verifiedAt }) {
      return insertUser({ email, passwordHash, role, verifiedAt });
    },

    createFirstOwner({ email, passwordHash, verifiedAt }) {
      return runInTransaction(() => {
        if (countOwners() !== 0) return null;
        try {
          return insertUser({ email, passwordHash, role: 'owner', verifiedAt });
        } catch (err) {
          if (err instanceof CloudError && err.code === 'email_already_exists') throw err;
          if (isUniqueConstraintError(err)) return null;
          throw err;
        }
      });
    },

    findUserByEmail(email) {
      return mapUser(stmtFindUserByEmail.get(normalizeEmail(email)));
    },

    findUserById(id) {
      if (typeof id !== 'string' || !id) return null;
      return mapUser(stmtFindUserById.get(id));
    },

    markVerified(id, verifiedAt) {
      return runInTransaction(() => {
        const existing = stmtFindUserById.get(id);
        if (!existing) return null;
        stmtMarkVerified.run(bindValue(verifiedAt), id);
        return mapUser(stmtFindUserById.get(id));
      });
    },

    updatePassword(id, passwordHash) {
      return runInTransaction(() => {
        const existing = stmtFindUserById.get(id);
        if (!existing) return null;
        stmtUpdatePassword.run(passwordHash, id);
        return mapUser(stmtFindUserById.get(id));
      });
    },

    createCode({ purpose, email, userId, codeHash, expiresAt }) {
      assertEpoch(expiresAt, 'expiresAt');
      const record = {
        id: randomUUID(),
        purpose,
        email: normalizeEmail(email),
        userId: userId ?? null,
        codeHash,
        expiresAt,
        usedAt: null,
      };
      stmtInsertCode.run(
        record.id,
        record.purpose,
        record.email,
        bindValue(record.userId),
        record.codeHash,
        record.expiresAt,
      );
      return { ...record };
    },

    consumeCode({ purpose, codeHash, now }) {
      assertEpoch(now, 'now');
      return runInTransaction(() => {
        const match = mapCode(stmtFindCode.get(purpose, codeHash));
        const expiresAt = validStoredExpiry(match);
        if (!match || match.usedAt !== null || expiresAt === null || expiresAt <= now) return null;
        stmtConsumeCode.run(now, match.id);
        return { ...match, usedAt: now };
      });
    },

    createSession({ userId, tokenHash, expiresAt, id = randomUUID(), createdAt = null, lastSeenAt = null, userAgent = '' }) {
      assertEpoch(expiresAt, 'expiresAt');
      const seen = lastSeenAt ?? createdAt ?? Date.now();
      stmtInsertSession.run(id, tokenHash, userId, expiresAt, bindValue(createdAt ?? seen), bindValue(seen), bindValue(String(userAgent || '').slice(0, 256) || null));
      return { userId, tokenHash, expiresAt };
    },

    getSessionMeta(tokenHash) {
      const row = stmtFindSession.get(tokenHash);
      if (!row) return null;
      return {
        id: row.id,
        userId: row.user_id,
        expiresAt: row.expires_at,
        createdAt: row.created_at ?? null,
        lastSeenAt: row.last_seen_at ?? null,
        userAgent: row.user_agent ?? '',
      };
    },

    listUserSessions(userId, now) {
      assertEpoch(now, 'now');
      return stmtListUserSessions.all(userId, now).map((row) => ({
        id: row.id,
        tokenHash: row.token_hash,
        createdAt: row.created_at ?? null,
        lastSeenAt: row.last_seen_at ?? null,
        expiresAt: row.expires_at,
        userAgent: row.user_agent ?? '',
      }));
    },

    revokeSessionById({ userId, sessionId }) {
      return runInTransaction(() => {
        const row = stmtFindSessionById.get(userId, sessionId);
        if (!row) return null;
        stmtRevokeSessionById.run(userId, sessionId);
        return row.token_hash;
      });
    },

    revokeOtherUserSessions({ userId, keepTokenHash }) {
      return runInTransaction(() => {
        const others = stmtListOtherSessionHashes.all(userId, keepTokenHash).map((r) => r.token_hash);
        if (others.length > 0) stmtRevokeOtherSessions.run(userId, keepTokenHash);
        return { count: others.length, revokedTokenHashes: others };
      });
    },

    touchSession({ tokenHash, now }) {
      assertEpoch(now, 'now');
      stmtTouchSession.run(now, tokenHash);
    },

    isUserDisabled(id) {
      if (typeof id !== 'string' || !id) return false;
      const row = stmtFindUserById.get(id);
      return Boolean(row && row.disabled_at !== null && row.disabled_at !== undefined);
    },

    listUsers() {
      return stmtListUsers.all().map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role,
        verifiedAt: row.verified_at ?? null,
        createdAt: row.created_at ?? null,
        disabledAt: row.disabled_at ?? null,
      }));
    },

    listActiveInvitations(now) {
      assertEpoch(now, 'now');
      return stmtListActiveInvites.all(now).map((row) => ({
        id: row.id,
        email: row.email,
        expiresAt: row.expires_at,
        createdAt: row.created_at ?? null,
      }));
    },

    revokeInvitation({ id, now }) {
      assertEpoch(now, 'now');
      const info = stmtRevokeInvite.run(now, id);
      return Number(info?.changes ?? 0) > 0;
    },

    setUserDisabled({ userId, disabledAt, now }) {
      assertEpoch(now, 'now');
      return runInTransaction(() => {
        const existing = stmtFindUserById.get(userId);
        if (!existing) return null;
        stmtSetUserDisabled.run(bindValue(disabledAt), userId);
        if (disabledAt !== null) {
          stmtRevokeUserSessions.run(userId);
          stmtDisableUserMcpToken.run(now, userId);
          stmtDisableUserMcpApiTokens.run(userId);
        }
        const updated = stmtFindUserById.get(userId);
        return {
          id: updated.id,
          email: updated.email,
          role: updated.role,
          verifiedAt: updated.verified_at ?? null,
          createdAt: updated.created_at ?? null,
          disabledAt: updated.disabled_at ?? null,
        };
      });
    },

    findSession({ tokenHash, now }) {
      assertEpoch(now, 'now');
      const record = mapSession(stmtFindSession.get(tokenHash));
      const expiresAt = validStoredExpiry(record);
      if (!record || expiresAt === null || expiresAt <= now) return null;
      return record;
    },

    revokeSession(tokenHash) {
      stmtRevokeSession.run(tokenHash);
    },

    revokeUserSessions(userId) {
      stmtRevokeUserSessions.run(userId);
    },

    resetPasswordAndRevokeAccess({ codeHash, passwordHash, now }) {
      assertEpoch(now, 'now');
      return runInTransaction(() => {
        const presented = mapCode(stmtFindCode.get('recovery', codeHash));
        const presentedExpiry = validStoredExpiry(presented);
        if (!presented || presented.usedAt !== null || presentedExpiry === null || presentedExpiry <= now) {
          return null;
        }
        const user = presented.userId ? mapUser(stmtFindUserById.get(presented.userId)) : null;
        if (!user) {
          stmtConsumeCode.run(now, presented.id);
          return null;
        }
        stmtConsumeCode.run(now, presented.id);
        stmtUpdatePassword.run(passwordHash, user.id);
        stmtRevokeUserSessions.run(user.id);
        stmtRevokeUserCodesByPurpose.run(now, user.id, 'recovery');
        stmtRevokeUserCodesByPurpose.run(now, user.id, 'verification');
        stmtDisableUserMcpToken.run(now, user.id);
        stmtDisableUserMcpApiTokens.run(user.id);
        return mapUser(stmtFindUserById.get(user.id));
      });
    },

    verifyUserAndRevokeCodes({ codeHash, now }) {
      assertEpoch(now, 'now');
      return runInTransaction(() => {
        const presented = mapCode(stmtFindCode.get('verification', codeHash));
        const presentedExpiry = validStoredExpiry(presented);
        if (!presented || presented.usedAt !== null || presentedExpiry === null || presentedExpiry <= now) {
          return null;
        }
        const user = presented.userId ? mapUser(stmtFindUserById.get(presented.userId)) : null;
        if (!user) {
          stmtConsumeCode.run(now, presented.id);
          return null;
        }
        if (user.verifiedAt !== null) {
          stmtConsumeCode.run(now, presented.id);
          stmtRevokeUserCodesByPurpose.run(now, user.id, 'verification');
          return null;
        }
        stmtConsumeCode.run(now, presented.id);
        stmtMarkVerified.run(now, user.id);
        stmtRevokeUserCodesByPurpose.run(now, user.id, 'verification');
        return mapUser(stmtFindUserById.get(user.id));
      });
    },

    getMcpTokenConfig(userId) {
      return mapMcpToken(stmtGetMcpToken.get(userId));
    },

    upsertMcpTokenConfig({ userId, enabled, tokenHash = null, tokenPrefix = null, now }) {
      assertEpoch(now, 'now');
      return runInTransaction(() => {
        const existing = mapMcpToken(stmtGetMcpToken.get(userId));
        const createdAt = existing ? existing.createdAt : now;
        stmtUpsertMcpToken.run(
          userId,
          bindValue(Boolean(enabled)),
          bindValue(tokenHash),
          bindValue(tokenPrefix),
          createdAt,
          now,
        );
        return mapMcpToken(stmtGetMcpToken.get(userId));
      });
    },

    findUserByMcpTokenHash(tokenHash) {
      if (typeof tokenHash !== 'string' || tokenHash.length === 0) return null;
      const apiToken = stmtFindMcpApiTokenByHash.get(tokenHash);
      if (apiToken) {
        const user = mapUser(stmtFindUserById.get(apiToken.user_id));
        if (!user) return null;
        return {
          user,
          disabled: Boolean(stmtFindUserById.get(apiToken.user_id)?.disabled_at != null),
          mcp: {
            enabled: Boolean(apiToken.enabled),
            tokenId: apiToken.id,
            tokenName: apiToken.name,
            tokenPrefix: apiToken.token_prefix,
            createdAt: apiToken.created_at,
            updatedAt: apiToken.last_used_at ?? apiToken.created_at,
          },
        };
      }
      const mcp = mapMcpToken(stmtFindMcpTokenByHash.get(tokenHash));
      if (!mcp) return null;
      const userRow = stmtFindUserById.get(mcp.userId);
      const user = mapUser(userRow);
      if (!user) return null;
      return {
        user,
        disabled: Boolean(userRow?.disabled_at != null),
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

    listMcpTokens(userId) {
      return stmtListMcpApiTokens.all(userId).map((row) => ({
        id: row.id,
        name: row.name,
        tokenPrefix: row.token_prefix,
        enabled: Boolean(row.enabled),
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at ?? null,
      }));
    },

    createMcpToken({ userId, name, tokenHash, tokenPrefix, now }) {
      assertEpoch(now, 'now');
      const id = randomUUID();
      stmtInsertMcpApiToken.run(id, userId, String(name || 'Token').slice(0, 80), tokenHash, tokenPrefix, now);
      return { id, name: String(name || 'Token').slice(0, 80), tokenPrefix, enabled: true, createdAt: now, lastUsedAt: null };
    },

    revokeMcpToken({ userId, tokenId, now }) {
      assertEpoch(now, 'now');
      const info = stmtRevokeMcpApiToken.run(now, userId, tokenId);
      return Number(info?.changes ?? 0) > 0;
    },

    touchMcpToken({ tokenId, now }) {
      if (!tokenId) return;
      assertEpoch(now, 'now');
      stmtTouchMcpApiToken.run(now, tokenId);
    },

    recordMcpAudit({ userId, tokenId = null, tokenName = null, method, toolName = null, status, now }) {
      assertEpoch(now, 'now');
      runInTransaction(() => {
        stmtInsertMcpAudit.run(
          randomUUID(),
          userId,
          bindValue(tokenId),
          bindValue(tokenName),
          String(method || ''),
          bindValue(toolName),
          String(status || 'ok'),
          now,
        );
        stmtPruneMcpAudit.run(userId, userId);
      });
    },

    listMcpAudit({ userId, limit = 50 }) {
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
      return stmtListMcpAudit.all(userId, safeLimit).map((row) => ({
        id: row.id,
        tokenId: row.token_id ?? null,
        tokenName: row.token_name ?? null,
        method: row.method,
        toolName: row.tool_name ?? null,
        status: row.status,
        createdAt: row.created_at,
      }));
    },
  };
}
