import { randomUUID } from 'node:crypto';
import { CloudError } from '../src/errors.js';
import { assertValidEpochMs, isValidEpochMs } from '../src/auth/time.js';

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

// Every epoch-milliseconds input and stored expiry is validated against the
// shared safe-integer nonnegative contract before any comparison or write
// (I-5). An invalid input throws a fixed invalid_epoch CloudError; a malformed
// stored expiry returns no match on read paths so a corrupted record can never
// authenticate, reset, or verify.
function assertEpoch(value, name) {
  return assertValidEpochMs(value, 'invalid_epoch', `${name} must be a nonnegative safe-integer epoch milliseconds`);
}

// Returns the stored expiry when it is a valid epoch, else null so the caller
// treats the record as no match (fail closed) rather than comparing against a
// NaN/fractional expiry that could read as unexpired.
function validStoredExpiry(record) {
  return record && isValidEpochMs(record.expiresAt) ? record.expiresAt : null;
}

// Implements the AuthRepository contract in src/auth/contracts.js. All maps are
// closure-owned by one factory call, and returned records are copies so callers
// cannot mutate repository state outside its methods.
export function createMemoryAuthRepository() {
  const usersById = new Map();
  const userIdsByEmail = new Map();
  const codesById = new Map();
  const sessionsByTokenHash = new Map();
  const sessionMetaByTokenHash = new Map();
  const userMetaById = new Map(); // userId -> { createdAt, disabledAt }
  const mcpByUserId = new Map();
  const mcpApiTokensById = new Map();
  const mcpAuditByUserId = new Map();
  const oauthClientsById = new Map();
  const oauthCodesByHash = new Map();
  const oauthTokensById = new Map();
  const totpByUserId = new Map();
  const authChallengesByHash = new Map();
  const passkeysById = new Map();
  const passkeyIdsByCredId = new Map();
  const DEFAULT_MCP_SCOPES = 'mcp:read mcp:write mcp:admin';
  const SCOPE_RANK = { 'mcp:read': 1, 'mcp:write': 2, 'mcp:admin': 3 };

  function maxScopeRank(scopeStr) {
    let max = 0;
    for (const part of String(scopeStr || '').split(/[\s,]+/)) {
      const r = SCOPE_RANK[part.trim()] || 0;
      if (r > max) max = r;
    }
    return max;
  }

  function revokeUserOAuth(userId, now) {
    for (const tok of oauthTokensById.values()) {
      if (tok.userId === userId && tok.revokedAt === null) tok.revokedAt = now;
    }
    for (const code of oauthCodesByHash.values()) {
      if (code.userId === userId && code.usedAt === null) code.usedAt = now;
    }
  }

  function revokeGrantTokens(grantId, now) {
    let count = 0;
    for (const tok of oauthTokensById.values()) {
      if (tok.grantId === grantId && tok.revokedAt === null) {
        tok.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  function publicOAuthToken(tok) {
    const { accessTokenHash: _a, refreshTokenHash: _r, ...pub } = tok;
    return { ...pub };
  }

  function countOwners() {
    let count = 0;
    for (const user of usersById.values()) {
      if (user.role === 'owner') count += 1;
    }
    return count;
  }

  // Synchronous check-and-insert shared by createUser and createFirstOwner:
  // no await occurs between the uniqueness check and the insertion, so the
  // pair is atomic within this memory instance.
  function insertUser({ email, passwordHash, role, verifiedAt }) {
    const normalizedEmail = normalizeEmail(email);
    if (userIdsByEmail.has(normalizedEmail)) {
      throw new CloudError(409, 'email_already_exists', 'Email already exists');
    }
    const user = {
      id: randomUUID(),
      email: normalizedEmail,
      passwordHash,
      role,
      verifiedAt,
    };
    usersById.set(user.id, user);
    userIdsByEmail.set(normalizedEmail, user.id);
    return { ...user };
  }

  return {
    isMemoryAdapter: true,

    countOwners,

    createUser({ email, passwordHash, role, verifiedAt }) {
      return insertUser({ email, passwordHash, role, verifiedAt });
    },

    createFirstOwner({ email, passwordHash, verifiedAt }) {
      // The owner-closed condition is checked before duplicate-email handling
      // so a racing loser receives null (mapped to 403 bootstrap_closed by the
      // service) rather than 409. No await occurs between this check and the
      // insertion, so two calls cannot both succeed within this instance.
      if (countOwners() !== 0) {
        return null;
      }
      return insertUser({ email, passwordHash, role: 'owner', verifiedAt });
    },

    findUserByEmail(email) {
      const id = userIdsByEmail.get(normalizeEmail(email));
      const user = usersById.get(id);
      return user ? { ...user } : null;
    },

    findUserById(id) {
      const user = usersById.get(id);
      return user ? { ...user } : null;
    },

    markVerified(id, verifiedAt) {
      const user = usersById.get(id);
      if (!user) return null;
      user.verifiedAt = verifiedAt;
      return { ...user };
    },

    updatePassword(id, passwordHash) {
      const user = usersById.get(id);
      if (!user) return null;
      user.passwordHash = passwordHash;
      return { ...user };
    },

    createCode({ purpose, email, userId, codeHash, expiresAt }) {
      assertEpoch(expiresAt, 'expiresAt');
      const record = {
        id: randomUUID(),
        purpose,
        email: normalizeEmail(email),
        userId,
        codeHash,
        expiresAt,
        usedAt: null,
      };
      codesById.set(record.id, record);
      return { ...record };
    },

    consumeCode({ purpose, codeHash, now }) {
      assertEpoch(now, 'now');
      let match = null;
      for (const record of codesById.values()) {
        if (record.purpose === purpose && record.codeHash === codeHash) {
          match = record;
          break;
        }
      }
      const expiresAt = validStoredExpiry(match);
      if (!match || match.usedAt !== null || expiresAt === null || expiresAt <= now) return null;

      // No await occurs between validation and this state change, so two calls
      // cannot both consume the same record within this JavaScript instance.
      match.usedAt = now;
      return { ...match };
    },

    createSession({ userId, tokenHash, expiresAt, id = randomUUID(), createdAt = null, lastSeenAt = null, userAgent = '' }) {
      assertEpoch(expiresAt, 'expiresAt');
      const record = { userId, tokenHash, expiresAt };
      const seen = lastSeenAt ?? createdAt ?? Date.now();
      sessionsByTokenHash.set(tokenHash, record);
      sessionMetaByTokenHash.set(tokenHash, { id, userId, tokenHash, expiresAt, createdAt: createdAt ?? seen, lastSeenAt: seen, userAgent: String(userAgent || '').slice(0, 256) });
      return { ...record };
    },

    getSessionMeta(tokenHash) {
      const m = sessionMetaByTokenHash.get(tokenHash);
      return m ? { ...m } : null;
    },

    listUserSessions(userId, now) {
      assertEpoch(now, 'now');
      const out = [];
      for (const [tokenHash, session] of sessionsByTokenHash) {
        const exp = validStoredExpiry(session);
        if (session.userId !== userId || exp === null || exp <= now) continue;
        const meta = sessionMetaByTokenHash.get(tokenHash);
        out.push({
          id: meta?.id || tokenHash.slice(0, 16),
          tokenHash,
          createdAt: meta?.createdAt ?? null,
          lastSeenAt: meta?.lastSeenAt ?? null,
          expiresAt: session.expiresAt,
          userAgent: meta?.userAgent ?? '',
        });
      }
      return out.sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
    },

    revokeSessionById({ userId, sessionId }) {
      for (const [tokenHash, meta] of sessionMetaByTokenHash) {
        if (meta.userId === userId && meta.id === sessionId) {
          sessionMetaByTokenHash.delete(tokenHash);
          sessionsByTokenHash.delete(tokenHash);
          return tokenHash;
        }
      }
      return null;
    },

    revokeOtherUserSessions({ userId, keepTokenHash }) {
      const revokedTokenHashes = [];
      for (const [tokenHash, session] of sessionsByTokenHash) {
        if (session.userId === userId && tokenHash !== keepTokenHash) {
          sessionsByTokenHash.delete(tokenHash);
          sessionMetaByTokenHash.delete(tokenHash);
          revokedTokenHashes.push(tokenHash);
        }
      }
      return { count: revokedTokenHashes.length, revokedTokenHashes };
    },

    touchSession({ tokenHash, now }) {
      assertEpoch(now, 'now');
      const meta = sessionMetaByTokenHash.get(tokenHash);
      if (meta) meta.lastSeenAt = now;
    },

    isUserDisabled(id) {
      return Boolean(userMetaById.get(id)?.disabledAt != null);
    },

    listUsers() {
      return [...usersById.values()].map((u) => {
        const meta = userMetaById.get(u.id) || {};
        return { id: u.id, email: u.email, role: u.role, verifiedAt: u.verifiedAt, createdAt: meta.createdAt ?? null, disabledAt: meta.disabledAt ?? null };
      });
    },

    listActiveInvitations(now) {
      assertEpoch(now, 'now');
      const out = [];
      for (const c of codesById.values()) {
        if (c.purpose === 'invite' && c.usedAt === null && validStoredExpiry(c) > now) {
          out.push({ id: c.id, email: c.email, expiresAt: c.expiresAt, createdAt: c.createdAt ?? null });
        }
      }
      return out;
    },

    revokeInvitation({ id, now }) {
      assertEpoch(now, 'now');
      const rec = codesById.get(id);
      if (!rec || rec.purpose !== 'invite' || rec.usedAt !== null) return false;
      rec.usedAt = now;
      return true;
    },

    setUserDisabled({ userId, disabledAt, now }) {
      assertEpoch(now, 'now');
      const user = usersById.get(userId);
      if (!user) return null;
      const meta = userMetaById.get(userId) || { createdAt: null, disabledAt: null };
      meta.disabledAt = disabledAt;
      userMetaById.set(userId, meta);
      if (disabledAt !== null) {
        for (const [th, s] of sessionsByTokenHash) {
          if (s.userId === userId) { sessionsByTokenHash.delete(th); sessionMetaByTokenHash.delete(th); }
        }
        const mcp = mcpByUserId.get(userId);
        if (mcp) { mcp.enabled = false; mcp.updatedAt = now; }
        for (const tok of mcpApiTokensById.values()) {
          if (tok.userId === userId) tok.enabled = false;
        }
        revokeUserOAuth(userId, now);
      }
      return { id: user.id, email: user.email, role: user.role, verifiedAt: user.verifiedAt, createdAt: meta.createdAt, disabledAt: meta.disabledAt };
    },

    findSession({ tokenHash, now }) {
      assertEpoch(now, 'now');
      const record = sessionsByTokenHash.get(tokenHash);
      const expiresAt = validStoredExpiry(record);
      if (!record || expiresAt === null || expiresAt <= now) return null;
      return { ...record };
    },

    revokeSession(tokenHash) {
      sessionsByTokenHash.delete(tokenHash);
      sessionMetaByTokenHash.delete(tokenHash);
    },

    revokeUserSessions(userId) {
      for (const [tokenHash, session] of sessionsByTokenHash) {
        if (session.userId === userId) {
          sessionsByTokenHash.delete(tokenHash);
          sessionMetaByTokenHash.delete(tokenHash);
        }
      }
    },

    resetPasswordAndRevokeAccess({ codeHash, passwordHash, now }) {
      assertEpoch(now, 'now');
      // The entire validate-and-write sequence is synchronous with no await,
      // so concurrent calls cannot interleave inside this memory instance.
      let presented = null;
      for (const record of codesById.values()) {
        if (record.purpose === 'recovery' && record.codeHash === codeHash) {
          presented = record;
          break;
        }
      }
      const presentedExpiry = validStoredExpiry(presented);
      if (!presented || presented.usedAt !== null || presentedExpiry === null || presentedExpiry <= now) {
        return null;
      }
      const user = presented.userId ? usersById.get(presented.userId) : null;
      if (!user) {
        // Documented choice: a valid recovery code whose user is missing (or
        // whose userId is null) marks only the presented code consumed and
        // returns null; no password, session, or other code changes.
        presented.usedAt = now;
        return null;
      }
      // One indivisible write sequence: consume the presented code, update the
      // password, revoke every session of the user, revoke every other
      // outstanding recovery code for that user, and — per the I-6 contract
      // amendment — revoke every outstanding verification code for that same
      // user, so an unverified user must request a fresh verification code
      // after recovery. Other users' records are never touched.
      presented.usedAt = now;
      user.passwordHash = passwordHash;
      for (const [tokenHash, session] of sessionsByTokenHash) {
        if (session.userId === user.id) sessionsByTokenHash.delete(tokenHash);
      }
      for (const record of codesById.values()) {
        if ((record.purpose === 'recovery' || record.purpose === 'verification') && record.userId === user.id && record.usedAt === null) {
          // The presented code is already marked used above and keeps its
          // consumed record; every other outstanding recovery and verification
          // code for that user is revoked.
          record.usedAt = now;
        }
      }
      const mcp = mcpByUserId.get(user.id);
      if (mcp) {
        mcp.enabled = false;
        mcp.updatedAt = now;
      }
      for (const tok of mcpApiTokensById.values()) {
        if (tok.userId === user.id) tok.enabled = false;
      }
      revokeUserOAuth(user.id, now);
      return { ...user };
    },

    // Atomic verification transition (I-6). In one synchronous memory operation
    // (one cross-process transaction for a production adapter): validate the
    // presented verification code and its expiry; require the addressed user to
    // exist and still have exactly verifiedAt === null; on success set integer
    // verifiedAt = now, consume the presented code, and revoke every other
    // outstanding verification code for that same user; return the updated
    // user. Missing, wrong-purpose, expired, and replayed codes return null
    // with no writes. A missing/null user consumes only the presented code and
    // returns null. An already-verified or malformed (non-null) user returns
    // null and never issues a session; its stale presented and sibling
    // verification codes are revoked where doing so is safe. Generic
    // consumeCode/markVerified remain available for other callers, but the
    // verification flow never falls back to a non-atomic consume+mark sequence.
    verifyUserAndRevokeCodes({ codeHash, now }) {
      assertEpoch(now, 'now');
      let presented = null;
      for (const record of codesById.values()) {
        if (record.purpose === 'verification' && record.codeHash === codeHash) {
          presented = record;
          break;
        }
      }
      const presentedExpiry = validStoredExpiry(presented);
      if (!presented || presented.usedAt !== null || presentedExpiry === null || presentedExpiry <= now) {
        return null;
      }
      const user = presented.userId ? usersById.get(presented.userId) : null;
      if (!user) {
        // Documented choice: a valid code whose user is missing (or whose
        // userId is null) consumes only the presented code and returns null;
        // siblings cannot be attributed to a user reliably, so they are left.
        presented.usedAt = now;
        return null;
      }
      if (user.verifiedAt !== null) {
        // Already verified (any integer, including 0/negative per the prior
        // ruling) or malformed (undefined/string/NaN/fraction): never issue a
        // session. Safe hygiene — revoke this user's stale presented and
        // sibling verification codes so they can never mint a session later.
        presented.usedAt = now;
        for (const record of codesById.values()) {
          if (record.purpose === 'verification' && record.userId === user.id && record.usedAt === null) {
            record.usedAt = now;
          }
        }
        return null;
      }
      // Success: verifiedAt is exactly null. Set integer verifiedAt = now,
      // consume the presented code, and revoke every other outstanding
      // verification code for this same user, all in one synchronous step.
      presented.usedAt = now;
      user.verifiedAt = now;
      for (const record of codesById.values()) {
        if (record.purpose === 'verification' && record.userId === user.id && record.usedAt === null) {
          record.usedAt = now;
        }
      }
      return { ...user };
    },

    getMcpTokenConfig(userId) {
      const record = mcpByUserId.get(userId);
      return record ? { ...record } : null;
    },

    upsertMcpTokenConfig({ userId, enabled, tokenHash = null, tokenPrefix = null, now }) {
      assertEpoch(now, 'now');
      if (tokenHash !== null) {
        for (const [otherUserId, existing] of mcpByUserId) {
          if (otherUserId !== userId && existing.tokenHash === tokenHash) {
            throw new CloudError(409, 'mcp_token_conflict', 'MCP token hash already exists');
          }
        }
      }
      const prev = mcpByUserId.get(userId);
      const next = {
        userId,
        enabled: Boolean(enabled),
        tokenHash,
        tokenPrefix,
        createdAt: prev ? prev.createdAt : now,
        updatedAt: now,
      };
      mcpByUserId.set(userId, next);
      return { ...next };
    },

    findUserByMcpTokenHash(tokenHash) {
      if (typeof tokenHash !== 'string' || tokenHash.length === 0) return null;
      for (const tok of mcpApiTokensById.values()) {
        if (tok.revokedAt !== null || tok.tokenHash !== tokenHash) continue;
        const user = usersById.get(tok.userId);
        if (!user) return null;
        return {
          user: { ...user },
          disabled: Boolean(userMetaById.get(user.id)?.disabledAt != null),
          mcp: {
            enabled: Boolean(tok.enabled),
            tokenId: tok.id,
            tokenName: tok.name,
            tokenPrefix: tok.tokenPrefix,
            scopes: tok.scopes || DEFAULT_MCP_SCOPES,
            createdAt: tok.createdAt,
            updatedAt: tok.lastUsedAt ?? tok.createdAt,
          },
        };
      }
      for (const mcp of mcpByUserId.values()) {
        if (mcp.tokenHash !== tokenHash) continue;
        const user = usersById.get(mcp.userId);
        if (!user) return null;
        return {
          user: { ...user },
          disabled: Boolean(userMetaById.get(user.id)?.disabledAt != null),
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
      }
      return null;
    },

    listMcpTokens(userId) {
      return [...mcpApiTokensById.values()]
        .filter((t) => t.userId === userId && t.revokedAt === null)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(({ tokenHash: _hash, revokedAt: _r, ...pub }) => ({ ...pub, scopes: pub.scopes || DEFAULT_MCP_SCOPES }));
    },

    createMcpToken({ userId, name, tokenHash, tokenPrefix, scopes = DEFAULT_MCP_SCOPES, now }) {
      assertEpoch(now, 'now');
      const id = randomUUID();
      const safeScopes = String(scopes || DEFAULT_MCP_SCOPES).trim() || DEFAULT_MCP_SCOPES;
      const rec = { id, userId, name: String(name || 'Token').slice(0, 80), tokenHash, tokenPrefix, scopes: safeScopes, enabled: true, createdAt: now, lastUsedAt: null, revokedAt: null };
      mcpApiTokensById.set(id, rec);
      const { tokenHash: _hash, revokedAt: _r, ...pub } = rec;
      return { ...pub };
    },

    revokeMcpToken({ userId, tokenId, now }) {
      assertEpoch(now, 'now');
      const rec = mcpApiTokensById.get(tokenId);
      if (!rec || rec.userId !== userId || rec.revokedAt !== null) return false;
      rec.enabled = false;
      rec.revokedAt = now;
      return true;
    },

    touchMcpToken({ tokenId, now }) {
      if (!tokenId) return;
      assertEpoch(now, 'now');
      const rec = mcpApiTokensById.get(tokenId);
      if (rec) rec.lastUsedAt = now;
    },

    recordMcpAudit({ userId, tokenId = null, tokenName = null, method, toolName = null, status, now }) {
      assertEpoch(now, 'now');
      let list = mcpAuditByUserId.get(userId);
      if (!list) { list = []; mcpAuditByUserId.set(userId, list); }
      list.unshift({ id: randomUUID(), tokenId, tokenName, method: String(method || ''), toolName, status: String(status || 'ok'), createdAt: now });
      if (list.length > 100) list.length = 100;
    },

    listMcpAudit({ userId, limit = 50 }) {
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
      return (mcpAuditByUserId.get(userId) || []).slice(0, safeLimit).map((item) => ({ ...item }));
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
      const rec = {
        clientId,
        clientSecretHash: clientSecretHash ?? null,
        clientName: String(clientName || 'MCP Client').slice(0, 120),
        redirectUris: [...(redirectUris || [])],
        grantTypes: [...(grantTypes || ['authorization_code', 'refresh_token'])],
        responseTypes: [...(responseTypes || ['code'])],
        tokenEndpointAuthMethod: String(tokenEndpointAuthMethod || 'none'),
        scope: String(scope || DEFAULT_MCP_SCOPES),
        clientUri: clientUri ?? null,
        logoUri: logoUri ?? null,
        createdAt: now,
      };
      oauthClientsById.set(clientId, rec);
      return { ...rec, redirectUris: [...rec.redirectUris], grantTypes: [...rec.grantTypes], responseTypes: [...rec.responseTypes] };
    },

    findOAuthClient(clientId) {
      if (typeof clientId !== 'string' || !clientId) return null;
      const rec = oauthClientsById.get(clientId);
      if (!rec) return null;
      return { ...rec, redirectUris: [...rec.redirectUris], grantTypes: [...rec.grantTypes], responseTypes: [...rec.responseTypes] };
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
      const rec = {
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
      oauthCodesByHash.set(codeHash, rec);
      return { ...rec };
    },

    consumeOAuthCode({ codeHash, now }) {
      assertEpoch(now, 'now');
      const rec = oauthCodesByHash.get(codeHash);
      if (!rec) return { status: 'missing' };
      if (rec.usedAt !== null) {
        revokeGrantTokens(rec.grantId, now);
        return { status: 'replayed', grantId: rec.grantId };
      }
      const expiresAt = validStoredExpiry(rec);
      if (expiresAt === null || expiresAt <= now) {
        rec.usedAt = now;
        return { status: 'expired' };
      }
      rec.usedAt = now;
      return { status: 'ok', code: { ...rec } };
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
      const rec = {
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
      oauthTokensById.set(id, rec);
      return publicOAuthToken(rec);
    },

    findOAuthAccessToken({ tokenHash, now }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return null;
      for (const rec of oauthTokensById.values()) {
        if (rec.accessTokenHash !== tokenHash) continue;
        if (rec.revokedAt !== null || rec.rotatedAt !== null) return null;
        const expiresAt = validStoredExpiry({ expiresAt: rec.accessExpiresAt });
        if (expiresAt === null || expiresAt <= now) return null;
        const user = usersById.get(rec.userId);
        if (!user) return null;
        return {
          user: { ...user },
          disabled: Boolean(userMetaById.get(user.id)?.disabledAt != null),
          token: publicOAuthToken(rec),
        };
      }
      return null;
    },

    touchOAuthToken({ tokenId, now }) {
      if (!tokenId) return;
      assertEpoch(now, 'now');
      const rec = oauthTokensById.get(tokenId);
      if (rec) rec.lastUsedAt = now;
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
      let found = null;
      for (const rec of oauthTokensById.values()) {
        if (rec.refreshTokenHash === refreshTokenHash) { found = rec; break; }
      }
      if (!found) return { status: 'missing' };
      if (found.revokedAt !== null) return { status: 'revoked' };
      if (found.rotatedAt !== null) {
        revokeGrantTokens(found.grantId, now);
        return { status: 'reused', grantId: found.grantId };
      }
      if (found.refreshExpiresAt !== null && found.refreshExpiresAt <= now) return { status: 'expired' };
      if (expectedClientId && found.clientId !== expectedClientId) {
        revokeGrantTokens(found.grantId, now);
        return { status: 'client_mismatch', grantId: found.grantId };
      }
      if (nextScope && maxScopeRank(nextScope) > maxScopeRank(found.scope)) {
        return { status: 'invalid_scope' };
      }
      found.rotatedAt = now;
      const nextRec = {
        id: nextId,
        grantId: found.grantId,
        userId: found.userId,
        clientId: found.clientId,
        clientName: found.clientName,
        accessTokenHash: nextAccessTokenHash,
        refreshTokenHash: nextRefreshTokenHash,
        scope: nextScope || found.scope,
        resource: found.resource,
        accessExpiresAt: nextAccessExpiresAt,
        refreshExpiresAt: nextRefreshExpiresAt ?? null,
        createdAt: now,
        lastUsedAt: null,
        rotatedAt: null,
        revokedAt: null,
      };
      oauthTokensById.set(nextId, nextRec);
      return { status: 'ok', token: publicOAuthToken(nextRec), previous: publicOAuthToken(found) };
    },

    revokeOAuthTokenByHash({ tokenHash, clientId = null, now }) {
      assertEpoch(now, 'now');
      if (typeof tokenHash !== 'string' || !tokenHash) return false;
      for (const rec of oauthTokensById.values()) {
        if (rec.accessTokenHash === tokenHash || rec.refreshTokenHash === tokenHash) {
          if (clientId && rec.clientId !== clientId) return false;
          return revokeGrantTokens(rec.grantId, now) > 0;
        }
      }
      return false;
    },

    listOAuthGrants(userId, now) {
      assertEpoch(now, 'now');
      return [...oauthTokensById.values()]
        .filter((r) => r.userId === userId && r.revokedAt === null && r.rotatedAt === null)
        .filter((r) => (r.refreshExpiresAt !== null ? r.refreshExpiresAt > now : r.accessExpiresAt > now))
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((r) => ({
          grantId: r.grantId,
          clientId: r.clientId,
          clientName: r.clientName,
          scope: r.scope,
          createdAt: r.createdAt,
          lastUsedAt: r.lastUsedAt ?? null,
          expiresAt: r.refreshExpiresAt ?? r.accessExpiresAt,
        }));
    },

    revokeOAuthGrant({ userId, grantId, now }) {
      assertEpoch(now, 'now');
      let count = 0;
      for (const tok of oauthTokensById.values()) {
        if (tok.userId === userId && tok.grantId === grantId && tok.revokedAt === null) {
          tok.revokedAt = now;
          count += 1;
        }
      }
      return count > 0;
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

      let removedSessions = 0;
      for (const [hash, rec] of sessionsByTokenHash.entries()) {
        if (rec.expiresAt <= now) {
          sessionsByTokenHash.delete(hash);
          sessionMetaByTokenHash.delete(hash);
          removedSessions += 1;
        }
      }

      let removedCodes = 0;
      for (const [id, rec] of codesById.entries()) {
        if (rec.expiresAt <= codeCutoff || (rec.usedAt !== null && rec.usedAt <= codeCutoff)) {
          codesById.delete(id);
          removedCodes += 1;
        }
      }

      let removedOAuthCodes = 0;
      for (const [hash, rec] of oauthCodesByHash.entries()) {
        if (rec.expiresAt <= codeCutoff || (rec.usedAt !== null && rec.usedAt <= codeCutoff)) {
          oauthCodesByHash.delete(hash);
          removedOAuthCodes += 1;
        }
      }

      let removedOAuthTokens = 0;
      for (const [id, rec] of oauthTokensById.entries()) {
        const dead = (rec.revokedAt !== null && rec.revokedAt <= tokenCutoff)
          || (rec.rotatedAt !== null && rec.rotatedAt <= tokenCutoff)
          || (rec.refreshExpiresAt !== null && rec.refreshExpiresAt <= tokenCutoff)
          || (rec.refreshExpiresAt === null && rec.accessExpiresAt <= tokenCutoff);
        if (dead) {
          oauthTokensById.delete(id);
          removedOAuthTokens += 1;
        }
      }

      const activeClientIds = new Set();
      for (const rec of oauthTokensById.values()) activeClientIds.add(rec.clientId);
      for (const rec of oauthCodesByHash.values()) activeClientIds.add(rec.clientId);

      let removedOAuthClients = 0;
      for (const [clientId, rec] of oauthClientsById.entries()) {
        if (rec.createdAt <= clientCutoff && !activeClientIds.has(clientId)) {
          oauthClientsById.delete(clientId);
          removedOAuthClients += 1;
        }
      }

      let removedAuthChallenges = 0;
      for (const [hash, rec] of authChallengesByHash.entries()) {
        if (rec.expiresAt <= now) {
          authChallengesByHash.delete(hash);
          removedAuthChallenges += 1;
        }
      }

      return {
        removedSessions,
        removedCodes,
        removedOAuthCodes,
        removedOAuthTokens,
        removedOAuthClients,
        removedAuthChallenges,
      };
    },

    getUserTotp(userId) {
      const entry = totpByUserId.get(userId);
      return entry ? { ...entry } : null;
    },

    setUserTotp({ userId, secret, enabledAt, recoveryCodesJson }) {
      assertEpoch(enabledAt, 'enabledAt');
      if (!usersById.has(userId)) return false;
      totpByUserId.set(userId, {
        secret: String(secret),
        enabledAt,
        recoveryCodesJson: String(recoveryCodesJson || '[]'),
      });
      return true;
    },

    clearUserTotp(userId) {
      return totpByUserId.delete(userId);
    },

    updateUserRecoveryCodes({ userId, recoveryCodesJson, expectedJson }) {
      const entry = totpByUserId.get(userId);
      if (!entry || (expectedJson !== undefined && entry.recoveryCodesJson !== expectedJson)) return false;
      entry.recoveryCodesJson = String(recoveryCodesJson || '[]');
      return true;
    },

    createAuthChallenge({ tokenHash, kind, userId = null, payloadJson = '{}', expiresAt, now }) {
      assertEpoch(now, 'now');
      assertEpoch(expiresAt, 'expiresAt');
      if (authChallengesByHash.has(tokenHash)) return null;
      const record = { tokenHash, kind, userId: userId ?? null, payloadJson: String(payloadJson || '{}'), expiresAt, createdAt: now };
      authChallengesByHash.set(tokenHash, record);
      return { ...record };
    },

    attemptAuthChallenge({ tokenHash, kind, now, maxAttempts }) {
      assertEpoch(now, 'now');
      const rec = authChallengesByHash.get(tokenHash);
      if (!rec || rec.kind !== kind || rec.expiresAt <= now) return null;
      const payload = JSON.parse(rec.payloadJson);
      const attempts = payload.attempts || 0;
      if (attempts >= maxAttempts) return null;
      rec.payloadJson = JSON.stringify({ ...payload, attempts: attempts + 1 });
      return { userId: rec.userId, payloadJson: rec.payloadJson };
    },

    consumeAuthChallenge({ tokenHash, kind, now }) {
      assertEpoch(now, 'now');
      const rec = authChallengesByHash.get(tokenHash);
      if (!rec || rec.kind !== kind || rec.expiresAt <= now) {
        if (rec && rec.expiresAt <= now) authChallengesByHash.delete(tokenHash);
        return null;
      }
      authChallengesByHash.delete(tokenHash);
      return { ...rec };
    },

    createPasskey({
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
      if (passkeyIdsByCredId.has(credentialId)) {
        throw new CloudError(409, 'passkey_exists', 'Passkey is already registered');
      }
      const record = {
        id,
        userId,
        credentialId,
        publicKeySpki,
        algorithm: Number(algorithm),
        signCount: Number(signCount || 0),
        name: String(name || '').slice(0, 80),
        transports: Array.isArray(transports) ? [...transports] : [],
        createdAt,
        lastUsedAt: null,
      };
      passkeysById.set(id, record);
      passkeyIdsByCredId.set(credentialId, id);
      return { ...record, transports: [...record.transports] };
    },

    listPasskeysForUser(userId) {
      return [...passkeysById.values()]
        .filter((r) => r.userId === userId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(({ publicKeySpki: _pk, ...pub }) => ({ ...pub, transports: [...pub.transports] }));
    },

    findPasskeyByCredentialId(credentialId) {
      const id = passkeyIdsByCredId.get(credentialId);
      const r = id ? passkeysById.get(id) : null;
      return r ? { ...r, transports: [...r.transports] } : null;
    },

    updatePasskeyUsage({ id, signCount, lastUsedAt }) {
      assertEpoch(lastUsedAt, 'lastUsedAt');
      const r = passkeysById.get(id);
      if (!r) return;
      r.signCount = Number(signCount || 0);
      r.lastUsedAt = lastUsedAt;
    },

    deletePasskeyForUser({ userId, id }) {
      const r = passkeysById.get(id);
      if (!r || r.userId !== userId) return false;
      passkeysById.delete(id);
      passkeyIdsByCredId.delete(r.credentialId);
      return true;
    },
  };
}
