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
    'INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
  );
  const stmtFindSession = db.prepare('SELECT * FROM sessions WHERE token_hash = ?');
  const stmtRevokeSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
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

    createSession({ userId, tokenHash, expiresAt }) {
      assertEpoch(expiresAt, 'expiresAt');
      stmtInsertSession.run(tokenHash, userId, expiresAt);
      return { userId, tokenHash, expiresAt };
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
      const mcp = mapMcpToken(stmtFindMcpTokenByHash.get(tokenHash));
      if (!mcp) return null;
      const user = mapUser(stmtFindUserById.get(mcp.userId));
      if (!user) return null;
      return {
        user,
        mcp: {
          enabled: mcp.enabled,
          tokenPrefix: mcp.tokenPrefix,
          createdAt: mcp.createdAt,
          updatedAt: mcp.updatedAt,
        },
      };
    },
  };
}
