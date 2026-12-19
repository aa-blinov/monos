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

  return {
    isMemoryAdapter: true,

    countOwners() {
      let count = 0;
      for (const user of usersById.values()) {
        if (user.role === 'owner') count += 1;
      }
      return count;
    },

    createUser({ email, passwordHash, role, verifiedAt }) {
      const normalizedEmail = normalizeEmail(email);
      // This synchronous check-and-insert is atomic within this memory instance.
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
  };
}
