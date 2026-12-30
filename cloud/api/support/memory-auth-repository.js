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
  const mcpByUserId = new Map();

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

    createSession({ userId, tokenHash, expiresAt }) {
      assertEpoch(expiresAt, 'expiresAt');
      const record = { userId, tokenHash, expiresAt };
      sessionsByTokenHash.set(tokenHash, record);
      return { ...record };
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
    },

    revokeUserSessions(userId) {
      for (const [tokenHash, session] of sessionsByTokenHash) {
        if (session.userId === userId) sessionsByTokenHash.delete(tokenHash);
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
      for (const mcp of mcpByUserId.values()) {
        if (mcp.tokenHash !== tokenHash) continue;
        const user = usersById.get(mcp.userId);
        if (!user) return null;
        return {
          user: { ...user },
          mcp: {
            enabled: mcp.enabled,
            tokenPrefix: mcp.tokenPrefix,
            createdAt: mcp.createdAt,
            updatedAt: mcp.updatedAt,
          },
        };
      }
      return null;
    },
  };
}
