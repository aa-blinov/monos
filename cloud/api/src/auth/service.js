import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SESSION_TTL_MS } from '../config.js';
import { CloudError } from '../errors.js';
import { createCode, hashCode } from './codes.js';
import { hashPassword, validatePassword, verifyPassword } from './password.js';
import { assertValidEpochMs, readValidClock } from './time.js';
import { assertPublicUserShape, isPublicUserShape } from './user-record.js';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  matchTotpStep,
  verifyTotp,
} from './totp.js';
import {
  deriveRpIdFromOrigins,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from './webauthn.js';

// Deliberately minimal address check: one local part, one @, and a dotted
// domain. The repository remains the authority on normalized uniqueness.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MAX_CODE_ATTEMPTS = 5;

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
export function createAuthService({ repo, mailer, config, clock = () => Date.now(), onDiagnostic, onUserSessionsRevoked = null } = {}) {
  // Reads and validates the injected clock before every clock-dependent
  // operation (I-5). A malformed, fractional, negative, or throwing clock is a
  // misconfiguration and fails closed with a fixed invalid_clock CloudError —
  // it is never silently swallowed into a generic success.
  function readNow() {
    return readValidClock(clock, 'invalid_clock', 'Service clock must return a nonnegative safe-integer epoch');
  }

  // Emits only a fixed, leak-free server-side diagnostic for an operational
  // adapter/mailer failure (I-2): a constant code string, never the error
  // object, message, stack, submitted email, raw code, or local path. Tests
  // inject onDiagnostic to observe it; the default writes a constant line.
  function reportOperationalFailure(code) {
    if (typeof onDiagnostic === 'function') {
      onDiagnostic(code);
      return;
    }
    console.error(`monos-cloud-api operational failure [${code}]`);
  }

  // Delivers a one-time code for the generic request routes (I-2). The caller
  // validates the clock before this helper's operational catch boundaries, and
  // createCode runs before them too so its own now/expiresAt validation fails
  // closed rather than becoming a silent success. Operational repository or
  // mailer failures emit only the fixed diagnostic and resolve, so the HTTP
  // boundary answers the same generic 204 for known, unknown, malformed,
  // already-verified, and adapter-failure paths alike. If the code was
  // persisted but delivery failed, the code is consumed as best-effort
  // compensation so no usable-but-undelivered code is left behind; if the
  // repository itself is failing this compensation may also fail — that limit
  // is documented and a durable transactional outbox remains later
  // infrastructure, not something invented here.
  async function deliverGenericCode({ purpose, user, now, send, diagnosticCode }) {
    const { code, codeHash, expiresAt } = createCode({ purpose, now });
    let created = false;
    try {
      await repo.createCode({ purpose, email: user.email, userId: user.id, codeHash, expiresAt });
      created = true;
      await send(code);
    } catch {
      if (created) {
        try {
          await repo.consumeCode({ purpose, codeHash, now });
        } catch {
          // Best-effort only; documented limit when the repository is failing.
        }
      }
      reportOperationalFailure(diagnosticCode);
    }
  }

  // The raw token is returned only here and in login; the repository receives
  // nothing but its SHA-256 hash.
  async function createSession(userId, meta = {}) {
    const now = readNow();
    const expiresAt = now + SESSION_TTL_MS;
    // Validate the computed expiry too, so an overflowing clock cannot store a
    // non-integer or unsafe expiry (I-5).
    assertValidEpochMs(expiresAt, 'invalid_epoch', 'Session expiry must be a nonnegative safe-integer epoch');
    const sessionToken = randomBytes(32).toString('base64url');
    await repo.createSession({
      userId,
      tokenHash: hashCode(sessionToken),
      expiresAt,
      createdAt: now,
      lastSeenAt: now,
      userAgent: typeof meta?.userAgent === 'string' ? meta.userAgent.slice(0, 256) : '',
    });
    return { sessionToken, expiresAt };
  }

  // Resolves the presented token to its unexpired session or fails with the
  // same generic unauthorized error for missing, malformed, unknown, expired,
  // and revoked tokens.
  // One check of the second factor for every place that asks for it. A code works once: the step it belongs
  // to is claimed, and a recovery code leaves the list only if nobody changed the list meanwhile.
  async function checkSecondFactor({ userId, totp, code, now }) {
    const step = matchTotpStep(totp.secret, code, now);
    if (step !== null) {
      const claimed = await repo.createAuthChallenge({
        tokenHash: hashCode(`totp-used:${userId}:${step}`),
        kind: 'totp_used',
        userId,
        expiresAt: now + 5 * 60 * 1000,
        now,
      });
      if (!claimed) throw new CloudError(401, 'mfa_code_used', 'This code was already used');
      return { usedRecovery: false };
    }
    let hashes = [];
    try { hashes = JSON.parse(totp.recoveryCodesJson || '[]'); } catch { hashes = []; }
    const presented = hashCode(normalizeRecoveryCode(code));
    const spent = hashes.includes(presented) && await repo.updateUserRecoveryCodes({
      userId,
      recoveryCodesJson: JSON.stringify(hashes.filter((hash) => hash !== presented)),
      expectedJson: totp.recoveryCodesJson,
    });
    if (!spent) throw new CloudError(401, 'invalid_mfa_code', 'Invalid authenticator or recovery code');
    return { usedRecovery: true };
  }

  // A session alone must not change how the account is entered: a browser left open, or a stolen cookie,
  // would otherwise bind its own key and stay after the password is changed.
  async function confirmIdentity({ userId, password, code }) {
    const user = await repo.findUserById(userId);
    if (!user) throw unauthorizedError();
    const ok = typeof password === 'string' && password.length > 0
      && await verifyPassword(user.passwordHash, password).catch(() => false);
    if (!ok) throw invalidCredentialsError();
    const totp = await repo.getUserTotp(userId);
    if (!totp?.enabledAt) return { user, totp: null };
    if (typeof code !== 'string' || !code.trim()) {
      throw new CloudError(401, 'mfa_code_required', 'Authenticator code is required');
    }
    await checkSecondFactor({ userId, totp, code, now: readNow() });
    return { user, totp };
  }

  async function requireSession(sessionToken) {
    const tokenHash = sessionTokenHash(sessionToken);
    const session = await repo.findSession({ tokenHash, now: readNow() });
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
      // M-2: refuse an empty or whitespace configured token and an empty or
      // whitespace supplied token in EVERY environment, so two empty strings can
      // never create an owner (their SHA-256 digests would otherwise match).
      // loadConfig({}) still yields an empty token for non-production health/test
      // composition; this use boundary is what disables bootstrap until a real
      // token is configured.
      if (typeof config?.bootstrapToken !== 'string' || config.bootstrapToken.trim().length === 0) {
        throw new CloudError(403, 'invalid_bootstrap_token', 'Invalid bootstrap token');
      }
      if (typeof bootstrapToken !== 'string' || bootstrapToken.trim().length === 0) {
        throw new CloudError(403, 'invalid_bootstrap_token', 'Invalid bootstrap token');
      }
      if (!bootstrapTokenMatches(config.bootstrapToken, bootstrapToken)) {
        throw new CloudError(403, 'invalid_bootstrap_token', 'Invalid bootstrap token');
      }
      const normalizedEmail = validateEmail(email);
      validatePassword(password);
      const passwordHash = await hashPassword(password);
      const user = await repo.createFirstOwner({
        email: normalizedEmail,
        passwordHash,
        verifiedAt: readNow(),
      });
      if (!user) {
        // A concurrent bootstrap won the atomic insert after our precheck.
        throw new CloudError(403, 'bootstrap_closed', 'Bootstrap is closed');
      }
      // Validate the public shape before the caller issues a session (I-4).
      return assertPublicUserShape(user);
    },

    async invite({ actor, email } = {}) {
      if (actor?.role !== 'owner') {
        throw new CloudError(403, 'owner_required', 'Owner role required');
      }
      const normalizedEmail = validateEmail(email);
      const { code, codeHash, expiresAt } = createCode({ purpose: 'invite', now: readNow() });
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
      const now = readNow();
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
      // The invite was delivered to invite.email, so accepting it verifies
      // mailbox ownership in one step without a second verification email.
      const passwordHash = await hashPassword(password);
      const user = await repo.createUser({
        email: invite.email,
        passwordHash,
        role: 'member',
        verifiedAt: now,
      });
      return assertPublicUserShape(user);
    },

    async verifyEmail({ code } = {}) {
      requireCodeString(code);
      const now = readNow();
      // I-6: one atomic repository transition validates the presented
      // verification code and expiry, requires the addressed user to exist and
      // still have exactly verifiedAt === null, sets integer verifiedAt = now,
      // consumes the presented code, and revokes every other outstanding
      // verification code for that same user. There is deliberately no
      // non-atomic consume+mark fallback in the verification flow. Null maps to
      // the same generic invalid_code for missing, wrong-purpose, expired,
      // replayed, missing-user, and already-verified/malformed-user paths.
      const user = await repo.verifyUserAndRevokeCodes({
        codeHash: hashCode(code),
        now,
      });
      if (!user) {
        throw invalidCodeError();
      }
      // Validate the public shape before the caller issues a session (I-4).
      return assertPublicUserShape(user);
    },

    async requestVerification({ email } = {}) {
      // I-2: uniform generic-request failure semantics. The clock is validated
      // BEFORE the operational catch boundary so a misconfiguration fails closed
      // rather than becoming a silent 204. Known, unknown, malformed,
      // already-verified, and adapter/mailer-failure paths all resolve to the
      // same generic result; operational failures emit only a fixed server-side
      // diagnostic and never leak the error, email, code, or path.
      const now = readNow();
      if (typeof email !== 'string') {
        return;
      }
      const normalizedEmail = normalizeEmail(email);
      if (!EMAIL_PATTERN.test(normalizedEmail)) {
        return;
      }
      let user;
      try {
        user = await repo.findUserByEmail(normalizedEmail);
      } catch {
        reportOperationalFailure('verification_request_failed');
        return;
      }
      // I-4: a malformed adapter record is ineligible for verification issuance
      // (fail closed, no mail), and an already-verified user is not mailed.
      if (!user || !isPublicUserShape(user) || user.verifiedAt !== null) {
        return;
      }
      await deliverGenericCode({
        purpose: 'verification',
        user,
        now,
        send: (code) => mailer.sendVerification({ email: user.email, code }),
        diagnosticCode: 'verification_request_failed',
      });
    },

    createSession,

    async login({ email, password, userAgent = '' } = {}) {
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
      // I-4: require an integer verifiedAt — null, undefined, strings,
      // fractions, and NaN all fail closed with the existing 403
      // email_not_verified and create no session. Integer 0/negative/future
      // values remain accepted per the prior ruling; only non-integers are
      // rejected here.
      if (!Number.isInteger(user.verifiedAt)) {
        throw new CloudError(403, 'email_not_verified', 'Email address is not verified');
      }
      if (typeof repo.isUserDisabled === 'function' && (await repo.isUserDisabled(user.id))) {
        throw new CloudError(403, 'account_disabled', 'Account is disabled');
      }
      // Validate the full public shape before any session is issued (I-4): a
      // malformed adapter record (non-string id/email/role) gets a fixed,
      // leak-free server error rather than a session or a partial DTO.
      assertPublicUserShape(user);
      const totp = typeof repo.getUserTotp === 'function' ? await repo.getUserTotp(user.id) : null;
      if (totp?.enabledAt != null) {
        const now = readNow();
        const challengeToken = randomBytes(32).toString('base64url');
        await repo.createAuthChallenge({
          tokenHash: hashCode(challengeToken),
          kind: 'mfa_login',
          userId: user.id,
          payloadJson: JSON.stringify({ userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 256) : '' }),
          expiresAt: now + 5 * 60 * 1000,
          now,
        });
        return { mfaRequired: true, challengeToken, methods: ['totp', 'recovery'] };
      }
      const { sessionToken, expiresAt } = await createSession(user.id, { userAgent });
      return { user, sessionToken, expiresAt };
    },

    async verifyMfaLogin({ challengeToken, code, userAgent = '' } = {}) {
      if (typeof challengeToken !== 'string' || !challengeToken || typeof code !== 'string' || !code.trim()) {
        throw invalidCredentialsError();
      }
      const now = readNow();
      const challengeRef = { tokenHash: hashCode(challengeToken), kind: 'mfa_login', now };
      // A typo must not send the person back to the password, and a guesser must not get a thousand tries.
      const challenge = await repo.attemptAuthChallenge({ ...challengeRef, maxAttempts: MAX_CODE_ATTEMPTS });
      if (!challenge || !challenge.userId) {
        throw new CloudError(401, 'invalid_mfa_challenge', 'MFA challenge is invalid or expired');
      }
      const user = await repo.findUserById(challenge.userId);
      if (!user || !Number.isInteger(user.verifiedAt)) throw invalidCredentialsError();
      if (typeof repo.isUserDisabled === 'function' && (await repo.isUserDisabled(user.id))) {
        throw new CloudError(403, 'account_disabled', 'Account is disabled');
      }
      const totp = await repo.getUserTotp(user.id);
      if (!totp?.enabledAt) throw invalidCredentialsError();
      const { usedRecovery } = await checkSecondFactor({ userId: user.id, totp, code, now });
      if (!await repo.consumeAuthChallenge(challengeRef)) {
        throw new CloudError(401, 'invalid_mfa_challenge', 'MFA challenge is invalid or expired');
      }
      let storedUa = '';
      try { storedUa = JSON.parse(challenge.payloadJson || '{}').userAgent || ''; } catch { storedUa = ''; }
      assertPublicUserShape(user);
      const { sessionToken, expiresAt } = await createSession(user.id, { userAgent: userAgent || storedUa });
      return { user, sessionToken, expiresAt, usedRecovery };
    },

    async getMfaStatus({ userId }) {
      const totp = typeof repo.getUserTotp === 'function' ? await repo.getUserTotp(userId) : null;
      let remaining = 0;
      if (totp?.enabledAt) {
        try { remaining = JSON.parse(totp.recoveryCodesJson || '[]').length; } catch { remaining = 0; }
      }
      const passkeys = typeof repo.listPasskeysForUser === 'function' ? await repo.listPasskeysForUser(userId) : [];
      return {
        totpEnabled: Boolean(totp?.enabledAt),
        enabledAt: totp?.enabledAt ?? null,
        recoveryCodesRemaining: remaining,
        passkeysCount: passkeys.length,
      };
    },

    async setupTotp({ userId, password, code }) {
      const { user } = await confirmIdentity({ userId, password, code });
      const now = readNow();
      const secret = generateTotpSecret();
      const setupToken = randomBytes(32).toString('base64url');
      await repo.createAuthChallenge({
        tokenHash: hashCode(setupToken),
        kind: 'totp_setup',
        userId: user.id,
        payloadJson: JSON.stringify({ secret }),
        expiresAt: now + 10 * 60 * 1000,
        now,
      });
      return {
        setupToken,
        secret,
        otpauthUri: buildOtpAuthUri({ secret, email: user.email, issuer: 'Monos' }),
      };
    },

    async enableTotp({ userId, setupToken, code }) {
      if (typeof setupToken !== 'string' || !setupToken || typeof code !== 'string') {
        throw new CloudError(400, 'invalid_code', 'Invalid setup token or verification code');
      }
      const now = readNow();
      const challengeRef = { tokenHash: hashCode(setupToken), kind: 'totp_setup', now };
      const challenge = await repo.attemptAuthChallenge({ ...challengeRef, maxAttempts: MAX_CODE_ATTEMPTS });
      if (!challenge || challenge.userId !== userId) {
        throw new CloudError(400, 'invalid_code', 'Setup token is invalid or expired');
      }
      let secret = '';
      try { secret = JSON.parse(challenge.payloadJson || '{}').secret || ''; } catch { secret = ''; }
      if (!secret || !verifyTotp(secret, code, now)) {
        throw new CloudError(400, 'invalid_mfa_code', 'Verification code does not match');
      }
      if (!await repo.consumeAuthChallenge(challengeRef)) {
        throw new CloudError(400, 'invalid_code', 'Setup token is invalid or expired');
      }
      const recoveryCodes = generateRecoveryCodes(8);
      const hashes = recoveryCodes.map((c) => hashCode(normalizeRecoveryCode(c)));
      await repo.setUserTotp({
        userId,
        secret,
        enabledAt: now,
        recoveryCodesJson: JSON.stringify(hashes),
      });
      return { enabled: true, enabledAt: now, recoveryCodes };
    },

    async disableTotp({ userId, password, code }) {
      const { totp } = await confirmIdentity({ userId, password, code });
      if (totp) await repo.clearUserTotp(userId);
      return { disabled: true };
    },

    async regenerateRecoveryCodes({ userId, password, code }) {
      const { totp } = await confirmIdentity({ userId, password, code });
      if (!totp) throw new CloudError(400, 'totp_not_enabled', 'TOTP is not enabled');
      const recoveryCodes = generateRecoveryCodes(8);
      const hashes = recoveryCodes.map((c) => hashCode(normalizeRecoveryCode(c)));
      await repo.updateUserRecoveryCodes({ userId, recoveryCodesJson: JSON.stringify(hashes) });
      return { recoveryCodes };
    },

    async listPasskeys({ userId }) {
      return typeof repo.listPasskeysForUser === 'function' ? repo.listPasskeysForUser(userId) : [];
    },

    async beginPasskeyRegistration({ userId, password, code, requestOrigin = '' }) {
      const { user } = await confirmIdentity({ userId, password, code });
      const now = readNow();
      const rpId = deriveRpIdFromOrigins(config.allowedOrigins, requestOrigin);
      const challenge = randomBytes(32).toString('base64url');
      const challengeToken = randomBytes(32).toString('base64url');
      const existing = await repo.listPasskeysForUser(userId);
      await repo.createAuthChallenge({
        tokenHash: hashCode(challengeToken),
        kind: 'passkey_register',
        userId: user.id,
        payloadJson: JSON.stringify({ challenge, rpId }),
        expiresAt: now + 5 * 60 * 1000,
        now,
      });
      return {
        challengeToken,
        options: {
          challenge,
          rp: { name: 'Monos', id: rpId },
          user: {
            id: Buffer.from(user.id, 'utf8').toString('base64url'),
            name: user.email,
            displayName: user.email,
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -8 },
            { type: 'public-key', alg: -257 },
          ],
          excludeCredentials: existing.map((p) => ({
            type: 'public-key',
            id: p.credentialId,
            ...(p.transports?.length ? { transports: p.transports } : {}),
          })),
          authenticatorSelection: {
            // Sign-in asks for no address, so the key has to know whose it is.
            residentKey: 'required',
            requireResidentKey: true,
            userVerification: 'required',
          },
          timeout: 60000,
          attestation: 'none',
        },
      };
    },

    async finishPasskeyRegistration({ userId, challengeToken, name = '', response }) {
      if (typeof challengeToken !== 'string' || !challengeToken) {
        throw new CloudError(400, 'invalid_webauthn', 'Missing challenge token');
      }
      const now = readNow();
      const challengeRec = await repo.consumeAuthChallenge({
        tokenHash: hashCode(challengeToken),
        kind: 'passkey_register',
        now,
      });
      if (!challengeRec || challengeRec.userId !== userId) {
        throw new CloudError(400, 'invalid_webauthn', 'Passkey registration challenge expired or invalid');
      }
      const payload = JSON.parse(challengeRec.payloadJson || '{}');
      const verified = verifyRegistrationResponse({
        response,
        expectedChallenge: payload.challenge,
        expectedOrigins: config.allowedOrigins,
        expectedRpId: payload.rpId,
      });
      const created = await repo.createPasskey({
        userId,
        credentialId: verified.credentialId,
        publicKeySpki: verified.publicKeySpki,
        algorithm: verified.algorithm,
        signCount: verified.signCount,
        name: String(name || 'Passkey').trim().slice(0, 80) || 'Passkey',
        transports: verified.transports,
        createdAt: now,
      });
      const { publicKeySpki: _pk, ...pub } = created;
      return pub;
    },

    async deletePasskey({ userId, id, password, code }) {
      await confirmIdentity({ userId, password, code });
      return repo.deletePasskeyForUser({ userId, id });
    },

    async beginPasskeyLogin({ requestOrigin = '' } = {}) {
      const now = readNow();
      const rpId = deriveRpIdFromOrigins(config.allowedOrigins, requestOrigin);
      const challenge = randomBytes(32).toString('base64url');
      const challengeToken = randomBytes(32).toString('base64url');
      await repo.createAuthChallenge({
        tokenHash: hashCode(challengeToken),
        kind: 'passkey_login',
        userId: null,
        payloadJson: JSON.stringify({ challenge, rpId }),
        expiresAt: now + 5 * 60 * 1000,
        now,
      });
      return {
        challengeToken,
        options: {
          challenge,
          rpId,
          // Always empty: a list that depends on the address would tell a stranger who has an account here.
          allowCredentials: [],
          userVerification: 'required',
          timeout: 60000,
        },
      };
    },

    async finishPasskeyLogin({ challengeToken, response, userAgent = '' } = {}) {
      if (typeof challengeToken !== 'string' || !challengeToken || !response?.id) {
        throw new CloudError(401, 'invalid_webauthn', 'Passkey assertion is missing or invalid');
      }
      const now = readNow();
      const challengeRec = await repo.consumeAuthChallenge({
        tokenHash: hashCode(challengeToken),
        kind: 'passkey_login',
        now,
      });
      if (!challengeRec) {
        throw new CloudError(401, 'invalid_webauthn', 'Passkey challenge expired or invalid');
      }
      const payload = JSON.parse(challengeRec.payloadJson || '{}');
      const cred = await repo.findPasskeyByCredentialId(String(response.id));
      if (!cred) {
        throw new CloudError(401, 'invalid_webauthn', 'Passkey not recognized');
      }
      const { newSignCount } = verifyAuthenticationResponse({
        response,
        credential: cred,
        expectedChallenge: payload.challenge,
        expectedOrigins: config.allowedOrigins,
        expectedRpId: payload.rpId,
      });
      const user = await repo.findUserById(cred.userId);
      if (!user || !Number.isInteger(user.verifiedAt)) {
        throw invalidCredentialsError();
      }
      if (typeof repo.isUserDisabled === 'function' && (await repo.isUserDisabled(user.id))) {
        throw new CloudError(403, 'account_disabled', 'Account is disabled');
      }
      await repo.updatePasskeyUsage({ id: cred.id, signCount: newSignCount, lastUsedAt: now });
      assertPublicUserShape(user);
      const { sessionToken, expiresAt } = await createSession(user.id, { userAgent });
      return { user, sessionToken, expiresAt };
    },

    async me(sessionToken) {
      const { session } = await requireSession(sessionToken);
      const user = await repo.findUserById(session.userId);
      if (!user) {
        // Defensive: a session must address an existing user.
        throw unauthorizedError();
      }
      // I-4: a malformed adapter record never reaches a caller as a partial
      // user; it fails closed with a fixed, leak-free server error.
      return assertPublicUserShape(user);
    },

    async logout(sessionToken) {
      // The presented session is validated first; invalid tokens are rejected
      // rather than answered with an idempotent success. Only the exact
      // presented token hash is revoked.
      const { tokenHash } = await requireSession(sessionToken);
      await repo.revokeSession(tokenHash);
    },

    async requestRecovery({ email } = {}) {
      // I-2: uniform generic-request failure semantics, identical to
      // requestVerification. The clock is validated before the operational
      // catch boundary; known, unknown, malformed, and adapter/mailer-failure
      // paths all resolve to the same generic result. Unlike requestVerification,
      // unverified users are included because recovery is the path that restores
      // access to their account.
      const now = readNow();
      if (typeof email !== 'string') {
        return;
      }
      const normalizedEmail = normalizeEmail(email);
      if (!EMAIL_PATTERN.test(normalizedEmail)) {
        return;
      }
      let user;
      try {
        user = await repo.findUserByEmail(normalizedEmail);
      } catch {
        reportOperationalFailure('recovery_request_failed');
        return;
      }
      // I-4: a malformed adapter record is ineligible for recovery issuance
      // (fail closed, no mail); recovery otherwise includes unverified users.
      if (!user || !isPublicUserShape(user)) {
        return;
      }
      await deliverGenericCode({
        purpose: 'recovery',
        user,
        now,
        send: (code) => mailer.sendRecovery({ email: user.email, code }),
        diagnosticCode: 'recovery_request_failed',
      });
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
        now: readNow(),
      });
      if (!user) {
        throw invalidCodeError();
      }
      if (typeof onUserSessionsRevoked === 'function') {
        await onUserSessionsRevoked({ userId: user.id });
      }
    },

    async changePassword({ userId, currentPassword, newPassword, keepTokenHash = '', revokeOtherSessions = true } = {}) {
      if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
        throw invalidCredentialsError();
      }
      validatePassword(newPassword);
      const user = await repo.findUserById(userId);
      if (!user) throw unauthorizedError();
      let matches = false;
      try {
        matches = await verifyPassword(user.passwordHash, currentPassword);
      } catch {
        matches = false;
      }
      if (!matches) throw invalidCredentialsError();
      const nextHash = await hashPassword(newPassword);
      await repo.updatePassword(user.id, nextHash);
      let revoked = 0;
      if (revokeOtherSessions && keepTokenHash && typeof repo.revokeOtherUserSessions === 'function') {
        const res = await repo.revokeOtherUserSessions({ userId: user.id, keepTokenHash });
        revoked = res.count || 0;
      }
      if (typeof onUserSessionsRevoked === 'function') {
        await onUserSessionsRevoked({ userId: user.id });
      }
      return { changed: true, revokedSessions: revoked };
    },

    async listSessions({ userId, currentTokenHash }) {
      if (typeof repo.listUserSessions !== 'function') return [];
      const rows = await repo.listUserSessions(userId, readNow());
      return rows.map((row) => ({
        id: row.id,
        current: row.tokenHash === currentTokenHash,
        createdAt: row.createdAt,
        lastSeenAt: row.lastSeenAt,
        expiresAt: row.expiresAt,
        userAgent: row.userAgent || '',
      }));
    },

    async revokeSessionById({ userId, sessionId }) {
      if (typeof repo.revokeSessionById !== 'function') return null;
      return repo.revokeSessionById({ userId, sessionId });
    },

    async revokeOtherSessions({ userId, keepTokenHash }) {
      if (typeof repo.revokeOtherUserSessions !== 'function') return { count: 0, revokedTokenHashes: [] };
      return repo.revokeOtherUserSessions({ userId, keepTokenHash });
    },

    async listAdminUsers() {
      const now = readNow();
      const users = typeof repo.listUsers === 'function' ? await repo.listUsers() : [];
      const invitations = typeof repo.listActiveInvitations === 'function' ? await repo.listActiveInvitations(now) : [];
      return { users, invitations };
    },

    async createMember({ actor, email, password } = {}) {
      if (actor?.role !== 'owner') {
        throw new CloudError(403, 'owner_required', 'Owner role required');
      }
      const normalizedEmail = validateEmail(email);
      validatePassword(password);
      const passwordHash = await hashPassword(password);
      const user = await repo.createUser({
        email: normalizedEmail,
        passwordHash,
        role: 'member',
        verifiedAt: readNow(),
      });
      return assertPublicUserShape(user);
    },

    async revokeInvitation({ id }) {
      if (typeof repo.revokeInvitation !== 'function') return false;
      return repo.revokeInvitation({ id, now: readNow() });
    },

    async setUserDisabled({ actor, userId, disabled }) {
      if (actor?.role !== 'owner') {
        throw new CloudError(403, 'owner_required', 'Owner role required');
      }
      const target = await repo.findUserById(userId);
      if (!target) throw new CloudError(404, 'not_found', 'User not found');
      if (target.role === 'owner' || target.id === actor.id) {
        throw new CloudError(400, 'cannot_disable_owner', 'Cannot disable an owner account');
      }
      const now = readNow();
      const updated = await repo.setUserDisabled({ userId, disabledAt: disabled ? now : null, now });
      if (disabled && typeof onUserSessionsRevoked === 'function') {
        await onUserSessionsRevoked({ userId });
      }
      return updated;
    },
  };
}
