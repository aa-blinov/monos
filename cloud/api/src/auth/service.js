import { createHash, timingSafeEqual } from 'node:crypto';
import { CloudError } from '../errors.js';
import { createCode, hashCode } from './codes.js';
import { hashPassword, validatePassword } from './password.js';

// Deliberately minimal address check: one local part, one @, and a dotted
// domain. The repository remains the authority on normalized uniqueness.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

// Implements the Task 4 use cases against the AuthRepository and Mailer
// contracts in contracts.js. Every repository and mailer call is awaited so
// synchronous memory adapters and asynchronous production adapters share one
// code path. Raw one-time codes cross only the mailer delivery boundary; they
// never appear in return values, repository state, or logs.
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
  };
}
