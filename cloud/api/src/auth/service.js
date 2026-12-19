import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SESSION_TTL_MS } from '../config.js';
import { CloudError } from '../errors.js';
import { createCode, hashCode } from './codes.js';
import { hashPassword, validatePassword, verifyPassword } from './password.js';

// Deliberately minimal address check: one local part, one @, and a dotted
// domain. The repository remains the authority on normalized uniqueness.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Fixed, valid Argon2id hash precomputed once with the same cost parameters as
// password.js (m=65536, t=3, p=4). The raw dummy password was generated in
// memory at creation time and is deliberately never recorded; this constant
// only equalizes the Argon2id work factor of unknown-email logins so response
// timing does not reveal account existence. Its verification result is always
// discarded — it never accepts a credential.
export const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$kZovxMAlZMyPC8ANEjyEuw$bQVUIO3Fy9M0YZwSDlpA8RXm5lG2k7LqC4bgc8c1T7M';

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

function validateEmail(email) {
  const normalized = typeof email === 'string' ? normalizeEmail(email) : '';
  if (!EMAIL_PATTERN.test(normalized)) {
    throw new CloudError(400, 'invalid_email', 'Email must be a valid email address');
  }
  return normalized;
}

// Bootstrap tokens are compared as fixed-length SHA-256 digests, so the
// timing-safe comparison never sees mismatched lengths and bad input fails
// cleanly instead of throwing a raw crypto error.
function bootstrapTokenMatches(configuredToken, suppliedToken) {
  if (typeof configuredToken !== 'string' || typeof suppliedToken !== 'string') {
    return false;
  }
  const configuredHash = createHash('sha256').update(configuredToken).digest();
  const suppliedHash = createHash('sha256').update(suppliedToken).digest();
  if (configuredHash.length !== suppliedHash.length) {
    return false;
  }
  return timingSafeEqual(configuredHash, suppliedHash);
}

// One generic answer for missing, wrong-purpose, expired, and replayed codes
// so code failures never reveal which check failed.
function invalidCodeError() {
  return new CloudError(400, 'invalid_code', 'Code is invalid, expired, or already used');
}

function requireCodeString(code) {
  if (typeof code !== 'string' || code.length === 0) {
    throw invalidCodeError();
  }
}

// One generic answer for every credential failure — unknown email, malformed
// input, wrong password, and malformed stored hash — so login never reveals
// whether an account exists.
function invalidCredentialsError() {
  return new CloudError(401, 'invalid_credentials', 'Invalid email or password');
}

// One generic answer for missing, malformed, unknown, expired, and revoked
// session tokens so token failures never reveal which check failed.
function unauthorizedError() {
  return new CloudError(401, 'unauthorized', 'Authentication required');
}

// Hashes a presented session token for repository lookup. Non-string and empty
// tokens are rejected before hashing so bad input fails cleanly instead of
// throwing a raw crypto error.
function sessionTokenHash(sessionToken) {
  if (typeof sessionToken !== 'string' || sessionToken.length === 0) {
    throw unauthorizedError();
  }
  return hashCode(sessionToken);
}

// Implements the Task 4 and Task 5 use cases against the AuthRepository and
// Mailer contracts in contracts.js. Every repository and mailer call is
// awaited so synchronous memory adapters and asynchronous production adapters
// share one code path. Raw one-time codes cross only the mailer delivery
// boundary; raw session tokens cross only the createSession/login return
// boundary for the later HTTP cookie layer. Neither ever appears in repository
// state, other return values, or logs.
export function createAuthService({ repo, mailer, config, clock = () => Date.now() }) {
  async function issueVerification(user, now) {
    const { code, codeHash, expiresAt } = createCode({ purpose: 'verification', now });
    await repo.createCode({
      purpose: 'verification',
      email: user.email,
      userId: user.id,
      codeHash,
      expiresAt,
    });
    await mailer.sendVerification({ email: user.email, code });
  }

  // The raw token is returned only here and in login; the repository receives
  // nothing but its SHA-256 hash.
  async function createSession(userId) {
    const sessionToken = randomBytes(32).toString('base64url');
    const expiresAt = clock() + SESSION_TTL_MS;
    await repo.createSession({ userId, tokenHash: hashCode(sessionToken), expiresAt });
    return { sessionToken, expiresAt };
  }

  // Resolves the presented token to its unexpired session or fails with the
  // same generic unauthorized error for missing, malformed, unknown, expired,
  // and revoked tokens.
  async function requireSession(sessionToken) {
    const tokenHash = sessionTokenHash(sessionToken);
    const session = await repo.findSession({ tokenHash, now: clock() });
    if (!session) {
      throw unauthorizedError();
    }
    return { session, tokenHash };
  }

  return {
    async bootstrap({ bootstrapToken, email, password } = {}) {
      // The precheck preserves the established bootstrap_closed-before-token
      // error precedence; createFirstOwner below is the authoritative atomic
      // check-and-insert across concurrent calls.
      if ((await repo.countOwners()) !== 0) {
        throw new CloudError(403, 'bootstrap_closed', 'Bootstrap is closed');
      }
      if (!bootstrapTokenMatches(config?.bootstrapToken, bootstrapToken)) {
        throw new CloudError(403, 'invalid_bootstrap_token', 'Invalid bootstrap token');
      }
      const normalizedEmail = validateEmail(email);
      validatePassword(password);
      const passwordHash = await hashPassword(password);
      const user = await repo.createFirstOwner({
        email: normalizedEmail,
        passwordHash,
        verifiedAt: clock(),
      });
      if (!user) {
        // A concurrent bootstrap won the atomic insert after our precheck.
        throw new CloudError(403, 'bootstrap_closed', 'Bootstrap is closed');
      }
      return user;
    },

    async invite({ actor, email } = {}) {
      if (actor?.role !== 'owner') {
        throw new CloudError(403, 'owner_required', 'Owner role required');
      }
      const normalizedEmail = validateEmail(email);
      const { code, codeHash, expiresAt } = createCode({ purpose: 'invite', now: clock() });
      await repo.createCode({
        purpose: 'invite',
        email: normalizedEmail,
        userId: null,
        codeHash,
        expiresAt,
      });
      await mailer.sendInvite({ email: normalizedEmail, code });
    },

    async acceptInvite({ code, password } = {}) {
      // Validate every input before consuming so a weak password or malformed
      // code never burns a valid invite.
      requireCodeString(code);
      validatePassword(password);
      const now = clock();
      const invite = await repo.consumeCode({
        purpose: 'invite',
        codeHash: hashCode(code),
        now,
      });
      if (!invite) {
        throw invalidCodeError();
      }
      // The invite is consumed from here on: when user creation fails
      // (including a duplicate email), a new invite is required.
      const passwordHash = await hashPassword(password);
      const user = await repo.createUser({
        email: invite.email,
        passwordHash,
        role: 'member',
        verifiedAt: null,
      });
      await issueVerification(user, now);
      return user;
    },

    async verifyEmail({ code } = {}) {
      requireCodeString(code);
      const now = clock();
      const record = await repo.consumeCode({
        purpose: 'verification',
        codeHash: hashCode(code),
        now,
      });
      if (!record?.userId) {
        throw invalidCodeError();
      }
      const user = await repo.markVerified(record.userId, now);
      if (!user) {
        // Defensive: a consumed verification code must address an existing user.
        throw invalidCodeError();
      }
      return user;
    },

    async requestVerification({ email } = {}) {
      // Always resolves without account-enumeration differences: unknown,
      // malformed, and already-verified addresses all resolve without mail.
      if (typeof email !== 'string') {
        return;
      }
      const normalizedEmail = normalizeEmail(email);
      if (!EMAIL_PATTERN.test(normalizedEmail)) {
        return;
      }
      const user = await repo.findUserByEmail(normalizedEmail);
      if (!user || user.verifiedAt !== null) {
        return;
      }
      await issueVerification(user, clock());
    },

    createSession,

    async login({ email, password } = {}) {
      const normalizedEmail = typeof email === 'string' ? normalizeEmail(email) : '';
      if (!EMAIL_PATTERN.test(normalizedEmail) || typeof password !== 'string') {
        throw invalidCredentialsError();
      }
      const user = await repo.findUserByEmail(normalizedEmail);
      if (!user) {
        // Timing equalizer: perform the same Argon2id work as a real credential
        // check before failing, so response timing does not reveal whether the
        // account exists. The dummy hash is fixed and valid; its verification
        // result is always discarded.
        try {
          await verifyPassword(DUMMY_PASSWORD_HASH, password);
        } catch {
          // A corrupted dummy constant must not surface as a server error.
        }
        throw invalidCredentialsError();
      }
      let passwordMatches = false;
      try {
        passwordMatches = await verifyPassword(user.passwordHash, password);
      } catch {
        // A malformed stored hash is a credential failure, not a server error.
        passwordMatches = false;
      }
      if (!passwordMatches) {
        throw invalidCredentialsError();
      }
      // Credentials are verified before the verification check, so an
      // unverified account with a wrong password still fails as
      // invalid_credentials and only correct credentials reach this branch.
      if (user.verifiedAt === null) {
        throw new CloudError(403, 'email_not_verified', 'Email address is not verified');
      }
      const { sessionToken, expiresAt } = await createSession(user.id);
      return { user, sessionToken, expiresAt };
    },

    async me(sessionToken) {
      const { session } = await requireSession(sessionToken);
      const user = await repo.findUserById(session.userId);
      if (!user) {
        // Defensive: a session must address an existing user.
        throw unauthorizedError();
      }
      return user;
    },

    async logout(sessionToken) {
      // The presented session is validated first; invalid tokens are rejected
      // rather than answered with an idempotent success. Only the exact
      // presented token hash is revoked.
      const { tokenHash } = await requireSession(sessionToken);
      await repo.revokeSession(tokenHash);
    },

    async requestRecovery({ email } = {}) {
      // Always resolves without account-enumeration differences: unknown and
      // malformed addresses resolve without mail. Unlike requestVerification,
      // unverified users are included because recovery is the path that
      // restores access to their account.
      if (typeof email !== 'string') {
        return;
      }
      const normalizedEmail = normalizeEmail(email);
      if (!EMAIL_PATTERN.test(normalizedEmail)) {
        return;
      }
      const user = await repo.findUserByEmail(normalizedEmail);
      if (!user) {
        return;
      }
      const { code, codeHash, expiresAt } = createCode({ purpose: 'recovery', now: clock() });
      await repo.createCode({
        purpose: 'recovery',
        email: user.email,
        userId: user.id,
        codeHash,
        expiresAt,
      });
      await mailer.sendRecovery({ email: user.email, code });
    },

    async confirmRecovery({ code, password } = {}) {
      // Validate every input before any repository write so a weak password or
      // malformed code never burns a valid recovery code.
      requireCodeString(code);
      validatePassword(password);
      // Hashing now happens before code validation, so invalid attempts incur
      // Argon2 cost; Task 6 rate limiting is the mandatory mitigation. The
      // clock is read at the repository operation itself, not before hashing.
      const passwordHash = await hashPassword(password);
      // One atomic repository operation consumes the presented recovery code,
      // updates the password, revokes every session of the user, and revokes
      // every other outstanding recovery code for that user. Null maps to the
      // same generic error for missing, wrong-purpose, expired, replayed, and
      // missing-user codes.
      const user = await repo.resetPasswordAndRevokeAccess({
        codeHash: hashCode(code),
        passwordHash,
        now: clock(),
      });
      if (!user) {
        throw invalidCodeError();
      }
    },
  };
}
