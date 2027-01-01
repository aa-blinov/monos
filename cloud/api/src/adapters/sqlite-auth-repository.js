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

function mapAdminUser(row) {
  return row ? {
    id: row.id,
    email: row.email,
    role: row.role,
    verifiedAt: row.verified_at ?? null,
    createdAt: row.created_at ?? null,
    disabledAt: row.disabled_at ?? null,
  } : null;
}

const DEFAULT_MCP_SCOPES = 'mcp:read mcp:write mcp:admin';

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapMcpApiToken(row) {
  return row ? {
    id: row.id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    scopes: row.scopes || DEFAULT_MCP_SCOPES,
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? null,
  } : null;
}

function mapOAuthClient(row) {
  if (!row) return null;
  return {
    clientId: row.client_id,
    clientSecretHash: row.client_secret_hash ?? null,
    clientName: row.client_name,
    redirectUris: parseJsonArray(row.redirect_uris_json),
    grantTypes: parseJsonArray(row.grant_types_json),
    responseTypes: parseJsonArray(row.response_types_json),
    tokenEndpointAuthMethod: row.token_endpoint_auth_method,
    scope: row.scope,
    clientUri: row.client_uri ?? null,
    logoUri: row.logo_uri ?? null,
    createdAt: row.created_at,
  };
}

function mapOAuthCode(row) {
  if (!row) return null;
  return {
    codeHash: row.code_hash,
    grantId: row.grant_id,
    clientId: row.client_id,
    userId: row.user_id,
    redirectUri: row.redirect_uri,
    codeChallenge: row.code_challenge,
    codeChallengeMethod: row.code_challenge_method,
    scope: row.scope,
    resource: row.resource,
    expiresAt: row.expires_at,
    usedAt: row.used_at ?? null,
    createdAt: row.created_at,
  };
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

function mapOAuthToken(row) {
  if (!row) return null;
  return {
    id: row.id,
    grantId: row.grant_id,
    userId: row.user_id,
    clientId: row.client_id,
    clientName: row.client_name,
    scope: row.scope,
    resource: row.resource,
    accessExpiresAt: row.access_expires_at,
    refreshExpiresAt: row.refresh_expires_at ?? null,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? null,
    rotatedAt: row.rotated_at ?? null,
    revokedAt: row.revoked_at ?? null,
  };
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
  const stmtFindActiveSessionWithUser = db.prepare(`
    SELECT
      s.user_id AS session_user_id,
      s.token_hash AS session_token_hash,
      s.expires_at AS session_expires_at,
      s.last_seen_at AS session_last_seen_at,
      u.id AS user_id,
      u.email AS user_email,
      u.password_hash AS user_password_hash,
      u.role AS user_role,
      u.verified_at AS user_verified_at,
      u.disabled_at AS user_disabled_at
    FROM sessions s
    INNER JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
    LIMIT 1
  `);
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
    INSERT INTO mcp_api_tokens (id, user_id, name, token_hash, token_prefix, scopes, enabled, created_at, last_used_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, NULL, NULL)
  `);
  const stmtFindMcpApiTokenByHash = db.prepare('SELECT * FROM mcp_api_tokens WHERE token_hash = ? AND revoked_at IS NULL LIMIT 1');
  const stmtRevokeMcpApiToken = db.prepare('UPDATE mcp_api_tokens SET enabled = 0, revoked_at = ? WHERE user_id = ? AND id = ? AND revoked_at IS NULL');
  const stmtTouchMcpApiToken = db.prepare('UPDATE mcp_api_tokens SET last_used_at = ? WHERE id = ?');
  const stmtInsertOAuthClient = db.prepare(`
    INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris_json, grant_types_json, response_types_json, token_endpoint_auth_method, scope, client_uri, logo_uri, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtFindOAuthClient = db.prepare('SELECT * FROM oauth_clients WHERE client_id = ? LIMIT 1');
  const stmtInsertOAuthCode = db.prepare(`
    INSERT INTO oauth_codes (code_hash, grant_id, client_id, user_id, redirect_uri, code_challenge, code_challenge_method, scope, resource, expires_at, used_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `);
  const stmtFindOAuthCode = db.prepare('SELECT * FROM oauth_codes WHERE code_hash = ? LIMIT 1');
  const stmtUseOAuthCode = db.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL');
  const stmtRevokeUserOAuthCodes = db.prepare('UPDATE oauth_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL');
  const stmtInsertOAuthToken = db.prepare(`
    INSERT INTO oauth_tokens (id, grant_id, user_id, client_id, client_name, access_token_hash, refresh_token_hash, scope, resource, access_expires_at, refresh_expires_at, created_at, last_used_at, rotated_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
  `);
  const stmtFindOAuthByAccess = db.prepare('SELECT * FROM oauth_tokens WHERE access_token_hash = ? LIMIT 1');
  const stmtFindOAuthByRefresh = db.prepare('SELECT * FROM oauth_tokens WHERE refresh_token_hash = ? LIMIT 1');
  const stmtTouchOAuthToken = db.prepare('UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?');
  const stmtRotateOAuthToken = db.prepare('UPDATE oauth_tokens SET rotated_at = ? WHERE id = ? AND rotated_at IS NULL AND revoked_at IS NULL');
  const stmtRevokeOAuthGrantAll = db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL');
  const stmtRevokeUserOAuthGrant = db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE user_id = ? AND grant_id = ? AND revoked_at IS NULL');
  const stmtRevokeUserOAuthTokens = db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL');
  const stmtListUserOAuthTokens = db.prepare('SELECT * FROM oauth_tokens WHERE user_id = ? AND revoked_at IS NULL AND rotated_at IS NULL ORDER BY created_at DESC');
  const stmtPruneSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const stmtPruneCodes = db.prepare('DELETE FROM codes WHERE expires_at <= ? OR (used_at IS NOT NULL AND used_at <= ?)');
  const stmtPruneOAuthCodes = db.prepare('DELETE FROM oauth_codes WHERE expires_at <= ? OR (used_at IS NOT NULL AND used_at <= ?)');
  const stmtPruneOAuthTokens = db.prepare(`
    DELETE FROM oauth_tokens
    WHERE (revoked_at IS NOT NULL AND revoked_at <= ?)
       OR (rotated_at IS NOT NULL AND rotated_at <= ?)
       OR (refresh_expires_at IS NOT NULL AND refresh_expires_at <= ?)
       OR (refresh_expires_at IS NULL AND access_expires_at <= ?)
  `);
  const stmtPruneOAuthClients = db.prepare(`
    DELETE FROM oauth_clients
    WHERE created_at <= ?
      AND NOT EXISTS (SELECT 1 FROM oauth_tokens WHERE oauth_tokens.client_id = oauth_clients.client_id)
      AND NOT EXISTS (SELECT 1 FROM oauth_codes WHERE oauth_codes.client_id = oauth_clients.client_id)
  `);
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

  function findValidCode(purpose, codeHash, now) {
    const match = mapCode(stmtFindCode.get(purpose, codeHash));
    const expiresAt = validStoredExpiry(match);
    if (!match || match.usedAt !== null || expiresAt === null || expiresAt <= now) return null;
    return match;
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
        const match = findValidCode(purpose, codeHash, now);
        if (!match) return null;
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
      return stmtListUsers.all().map(mapAdminUser);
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
          stmtRevokeUserOAuthTokens.run(now, userId);
          stmtRevokeUserOAuthCodes.run(now, userId);
        }
        return mapAdminUser(stmtFindUserById.get(userId));
      });
    },

    findSession({ tokenHash, now }) {
      assertEpoch(now, 'now');
      const record = mapSession(stmtFindSession.get(tokenHash));
      const expiresAt = validStoredExpiry(record);
      if (!record || expiresAt === null || expiresAt <= now) return null;
      return record;
    },

    findActiveSessionWithUser({ tokenHash, now }) {
      assertEpoch(now, 'now');
      const row = stmtFindActiveSessionWithUser.get(tokenHash, now);
      if (!row) return null;
      const session = {
        userId: row.session_user_id,
        tokenHash: row.session_token_hash,
        expiresAt: row.session_expires_at,
        lastSeenAt: row.session_last_seen_at ?? null,
      };
      const expiresAt = validStoredExpiry(session);
      if (expiresAt === null || expiresAt <= now) return null;
      return {
        session,
        user: {
          id: row.user_id,
          email: row.user_email,
          passwordHash: row.user_password_hash,
          role: row.user_role,
          verifiedAt: row.user_verified_at === undefined ? null : row.user_verified_at,
        },
        disabled: Boolean(row.user_disabled_at !== null && row.user_disabled_at !== undefined),
      };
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
        const presented = findValidCode('recovery', codeHash, now);
        if (!presented) return null;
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
        stmtRevokeUserOAuthTokens.run(now, user.id);
        stmtRevokeUserOAuthCodes.run(now, user.id);
        return mapUser(stmtFindUserById.get(user.id));
      });
    },

    verifyUserAndRevokeCodes({ codeHash, now }) {
      assertEpoch(now, 'now');
      return runInTransaction(() => {
        const presented = findValidCode('verification', codeHash, now);
        if (!presented) return null;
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
        const userRow = stmtFindUserById.get(apiToken.user_id);
        const user = mapUser(userRow);
        if (!user) return null;
        return {
          user,
          disabled: Boolean(userRow?.disabled_at != null),
          mcp: {
            enabled: Boolean(apiToken.enabled),
            tokenId: apiToken.id,
            tokenName: apiToken.name,
            tokenPrefix: apiToken.token_prefix,
            scopes: apiToken.scopes || DEFAULT_MCP_SCOPES,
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
          scopes: DEFAULT_MCP_SCOPES,
          createdAt: mcp.createdAt,
          updatedAt: mcp.updatedAt,
        },
      };
    },

    listMcpTokens(userId) {
      return stmtListMcpApiTokens.all(userId).map(mapMcpApiToken);
    },

    createMcpToken({ userId, name, tokenHash, tokenPrefix, scopes = DEFAULT_MCP_SCOPES, now }) {
      assertEpoch(now, 'now');
      const id = randomUUID();
      const safeName = String(name || 'Token').slice(0, 80);
      const safeScopes = String(scopes || DEFAULT_MCP_SCOPES).trim() || DEFAULT_MCP_SCOPES;
      stmtInsertMcpApiToken.run(id, userId, safeName, tokenHash, tokenPrefix, safeScopes, now);
      return { id, name: safeName, tokenPrefix, scopes: safeScopes, enabled: true, createdAt: now, lastUsedAt: null };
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

    createOAuthClient({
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
      const safeName = String(clientName || 'MCP Client').slice(0, 120);
      const urisJson = JSON.stringify(redirectUris || []);
      const grantsJson = JSON.stringify(grantTypes || ['authorization_code', 'refresh_token']);
      const respJson = JSON.stringify(responseTypes || ['code']);
      const authMethod = String(tokenEndpointAuthMethod || 'none');
      const safeScope = String(scope || DEFAULT_MCP_SCOPES);
      stmtInsertOAuthClient.run(
        clientId,
        bindValue(clientSecretHash),
        safeName,
        urisJson,
        grantsJson,
        respJson,
        authMethod,
        safeScope,
        bindValue(clientUri),
        bindValue(logoUri),
        now,
      );
      return mapOAuthClient(stmtFindOAuthClient.get(clientId));
    },

    findOAuthClient(clientId) {
      if (typeof clientId !== 'string' || !clientId) return null;
      return mapOAuthClient(stmtFindOAuthClient.get(clientId));
    },

    createOAuthCode({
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
      stmtInsertOAuthCode.run(
        codeHash,
        grantId,
        clientId,
        userId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        String(resource || ''),
        expiresAt,
        now,
      );
      return mapOAuthCode(stmtFindOAuthCode.get(codeHash));
    },

    consumeOAuthCode({ codeHash, now }) {
      assertEpoch(now, 'now');
      return runInTransaction(() => {
        const row = stmtFindOAuthCode.get(codeHash);
        if (!row) return { status: 'missing' };
        if (row.used_at !== null && row.used_at !== undefined) {
          stmtRevokeOAuthGrantAll.run(now, row.grant_id);
          return { status: 'replayed', grantId: row.grant_id };
        }
        const expiresAt = validStoredExpiry({ expiresAt: row.expires_at });
        if (expiresAt === null || expiresAt <= now) {
          stmtUseOAuthCode.run(now, codeHash);
          return { status: 'expired' };
        }
        const info = stmtUseOAuthCode.run(now, codeHash);
        if (Number(info?.changes ?? 0) === 0) {
          stmtRevokeOAuthGrantAll.run(now, row.grant_id);
          return { status: 'replayed', grantId: row.grant_id };
        }
        return { status: 'ok', code: mapOAuthCode(stmtFindOAuthCode.get(codeHash)) };
      });
    },

    createOAuthToken({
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
      const safeName = String(clientName || 'MCP Client').slice(0, 120);
      stmtInsertOAuthToken.run(
        id,
        grantId,
        userId,
        clientId,
        safeName,
        accessTokenHash,
        bindValue(refreshTokenHash),
        scope,
        String(resource || ''),
        accessExpiresAt,
        bindValue(refreshExpiresAt),
        now,
      );
      return mapOAuthToken(stmtFindOAuthByAccess.get(accessTokenHash));
    },

    findOAuthAccessToken({ tokenHash, now }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return null;
      const row = stmtFindOAuthByAccess.get(tokenHash);
      if (!row || row.revoked_at != null || row.rotated_at != null) return null;
      const expiresAt = validStoredExpiry({ expiresAt: row.access_expires_at });
      if (expiresAt === null || expiresAt <= now) return null;
      const userRow = stmtFindUserById.get(row.user_id);
      const user = mapUser(userRow);
      if (!user) return null;
      return {
        user,
        disabled: Boolean(userRow?.disabled_at != null),
        token: mapOAuthToken(row),
      };
    },

    touchOAuthToken({ tokenId, now }) {
      if (!tokenId) return;
      assertEpoch(now, 'now');
      stmtTouchOAuthToken.run(now, tokenId);
    },

    rotateOAuthRefreshToken({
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
      return runInTransaction(() => {
        const row = stmtFindOAuthByRefresh.get(refreshTokenHash);
        if (!row) return { status: 'missing' };
        if (row.revoked_at != null) return { status: 'revoked' };
        if (row.rotated_at != null) {
          stmtRevokeOAuthGrantAll.run(now, row.grant_id);
          return { status: 'reused', grantId: row.grant_id };
        }
        if (row.refresh_expires_at != null && row.refresh_expires_at <= now) {
          return { status: 'expired' };
        }
        if (expectedClientId && row.client_id !== expectedClientId) {
          stmtRevokeOAuthGrantAll.run(now, row.grant_id);
          return { status: 'client_mismatch', grantId: row.grant_id };
        }
        if (nextScope && maxScopeRank(nextScope) > maxScopeRank(row.scope)) {
          return { status: 'invalid_scope' };
        }
        const info = stmtRotateOAuthToken.run(now, row.id);
        if (Number(info?.changes ?? 0) === 0) {
          stmtRevokeOAuthGrantAll.run(now, row.grant_id);
          return { status: 'reused', grantId: row.grant_id };
        }
        stmtInsertOAuthToken.run(
          nextId,
          row.grant_id,
          row.user_id,
          row.client_id,
          row.client_name,
          nextAccessTokenHash,
          nextRefreshTokenHash,
          nextScope || row.scope,
          row.resource,
          nextAccessExpiresAt,
          bindValue(nextRefreshExpiresAt),
          now,
        );
        return {
          status: 'ok',
          token: mapOAuthToken(stmtFindOAuthByAccess.get(nextAccessTokenHash)),
          previous: mapOAuthToken(row),
        };
      });
    },

    revokeOAuthTokenByHash({ tokenHash, clientId = null, now }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return false;
      return runInTransaction(() => {
        const target = stmtFindOAuthByAccess.get(tokenHash) || stmtFindOAuthByRefresh.get(tokenHash);
        if (!target) return false;
        if (clientId && target.client_id !== clientId) return false;
        const info = stmtRevokeOAuthGrantAll.run(now, target.grant_id);
        return Number(info?.changes ?? 0) > 0;
      });
    },

    listOAuthGrants(userId, now) {
      assertEpoch(now, 'now');
      return stmtListUserOAuthTokens.all(userId)
        .filter((r) => (r.refresh_expires_at != null ? r.refresh_expires_at > now : r.access_expires_at > now))
        .map((r) => ({
          grantId: r.grant_id,
          clientId: r.client_id,
          clientName: r.client_name,
          scope: r.scope,
          createdAt: r.created_at,
          lastUsedAt: r.last_used_at ?? null,
          expiresAt: r.refresh_expires_at ?? r.access_expires_at,
        }));
    },

    revokeOAuthGrant({ userId, grantId, now }) {
      assertEpoch(now, 'now');
      const info = stmtRevokeUserOAuthGrant.run(now, userId, grantId);
      return Number(info?.changes ?? 0) > 0;
    },

    pruneExpiredAuthRecords({
      now,
      codeRetentionMs = 60 * 60 * 1000,
      tokenRetentionMs = 7 * 24 * 60 * 60 * 1000,
      clientRetentionMs = 30 * 24 * 60 * 60 * 1000,
    }) {
      assertEpoch(now, 'now');
      const codeCutoff = now - codeRetentionMs;
      const tokenCutoff = now - tokenRetentionMs;
      const clientCutoff = now - clientRetentionMs;
      return runInTransaction(() => ({
        removedSessions: Number(stmtPruneSessions.run(now)?.changes ?? 0),
        removedCodes: Number(stmtPruneCodes.run(codeCutoff, codeCutoff)?.changes ?? 0),
        removedOAuthCodes: Number(stmtPruneOAuthCodes.run(codeCutoff, codeCutoff)?.changes ?? 0),
        removedOAuthTokens: Number(stmtPruneOAuthTokens.run(tokenCutoff, tokenCutoff, tokenCutoff, tokenCutoff)?.changes ?? 0),
        removedOAuthClients: Number(stmtPruneOAuthClients.run(clientCutoff)?.changes ?? 0),
      }));
    },
  };
}
