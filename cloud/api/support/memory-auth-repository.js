import { randomUUID } from 'node:crypto';
import { CloudError } from '../src/errors.js';

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

// Implements the AuthRepository contract in src/auth/contracts.js. All maps are
// closure-owned by one factory call, and returned records are copies so callers
// cannot mutate repository state outside its methods.
export function createMemoryAuthRepository() {
  const usersById = new Map();
  const userIdsByEmail = new Map();
  const codesById = new Map();
  const sessionsByTokenHash = new Map();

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
      let match = null;
      for (const record of codesById.values()) {
        if (record.purpose === purpose && record.codeHash === codeHash) {
          match = record;
          break;
        }
      }
      if (!match || match.usedAt !== null || match.expiresAt <= now) return null;

      // No await occurs between validation and this state change, so two calls
      // cannot both consume the same record within this JavaScript instance.
      match.usedAt = now;
      return { ...match };
    },

    createSession({ userId, tokenHash, expiresAt }) {
      const record = { userId, tokenHash, expiresAt };
      sessionsByTokenHash.set(tokenHash, record);
      return { ...record };
    },

    findSession({ tokenHash, now }) {
      const record = sessionsByTokenHash.get(tokenHash);
      if (!record || record.expiresAt <= now) return null;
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
      // The entire validate-and-write sequence is synchronous with no await,
      // so concurrent calls cannot interleave inside this memory instance.
      let presented = null;
      for (const record of codesById.values()) {
        if (record.purpose === 'recovery' && record.codeHash === codeHash) {
          presented = record;
          break;
        }
      }
      if (!presented || presented.usedAt !== null || presented.expiresAt <= now) {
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
      // password, revoke every session of the user, and revoke every other
      // outstanding recovery code for that user. Verification codes and other
      // users' records are never touched.
      presented.usedAt = now;
      user.passwordHash = passwordHash;
      for (const [tokenHash, session] of sessionsByTokenHash) {
        if (session.userId === user.id) sessionsByTokenHash.delete(tokenHash);
      }
      for (const record of codesById.values()) {
        if (record.purpose === 'recovery' && record.userId === user.id && record.usedAt === null) {
          // The presented code is already marked used above and keeps its
          // consumed record; every other outstanding recovery code is revoked.
          record.usedAt = now;
        }
      }
      return { ...user };
    },
  };
}
