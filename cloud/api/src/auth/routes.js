import express from 'express';
import { z } from 'zod';
import { CloudError } from '../errors.js';
import { asyncRoute, validateBody } from '../http/route-helpers.js';
import { assertPublicUserShape } from './user-record.js';
import {
  clearSessionCookie,
  rateLimit,
  requireOrigin,
  requireOwner,
  requireSession,
  requireVerified,
  sessionCookie,
} from './middleware.js';

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const INVALID_REQUEST_DETAIL = 'Invalid request body';
const INVALID_CREDENTIALS_DETAIL = 'Invalid email or password';

// These schemas deliberately describe structure only. In particular, they do
// not impose email format, password length, or code format rules: service.js
// remains the authority for those domain decisions and their error codes.
const bootstrapBody = z
  .object({
    bootstrapToken: z.string(),
    email: z.string(),
    password: z.string(),
  })
  .strict();
const emailBody = z.object({ email: z.string() }).strict();
const acceptInviteBody = z
  .object({
    code: z.string(),
    password: z.string(),
  })
  .strict();
const verifyEmailBody = z.object({ code: z.string() }).strict();
const loginBody = z
  .object({
    email: z.string(),
    password: z.string(),
  })
  .strict();
const recoveryConfirmBody = z
  .object({
    code: z.string(),
    password: z.string(),
  })
  .strict();
const changePasswordBody = z
  .object({
    currentPassword: z.string(),
    newPassword: z.string(),
    revokeOtherSessions: z.boolean().optional(),
  })
  .strict();
const adminCreateUserBody = z
  .object({
    email: z.string(),
    password: z.string(),
  })
  .strict();
const mfaVerifyBody = z.object({ challengeToken: z.string(), code: z.string() }).strict();
const mfaEnableBody = z.object({ setupToken: z.string(), code: z.string() }).strict();
const mfaConfirmBody = z.object({ password: z.string(), code: z.string() }).strict();
// The code is asked for only when two-factor sign-in is on; the service says so itself.
const identityBody = z.object({ password: z.string(), code: z.string().optional() }).strict();
const passkeyRegVerifyBody = z.object({
  challengeToken: z.string(),
  name: z.string().max(80).optional(),
  response: z.object({
    clientDataJSON: z.string(),
    attestationObject: z.string(),
    transports: z.array(z.string()).max(8).optional(),
  }),
}).strict();
const passkeyLoginOptionsBody = z.object({ email: z.string().optional() }).strict();
const passkeyLoginVerifyBody = z.object({
  challengeToken: z.string(),
  response: z.object({
    id: z.string(),
    clientDataJSON: z.string(),
    authenticatorData: z.string(),
    signature: z.string(),
  }),
}).strict();

function invalidRequestError() {
  return new CloudError(400, 'invalid_request', INVALID_REQUEST_DETAIL);
}

function invalidCredentialsError() {
  // Keep this byte-for-byte aligned with service.js's generic login failure.
  return new CloudError(401, 'invalid_credentials', INVALID_CREDENTIALS_DETAIL);
}

function validateGenericEmailBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      // Verification/recovery requests intentionally collapse wrong types,
      // missing fields, unknown keys, and malformed email values to the same
      // empty 204 as unknown accounts. This prevents structural probes from
      // becoming an account-enumeration oracle. Malformed JSON and oversized
      // bodies never reach this middleware; the app's body-parser error
      // handler separately returns invalid_json or payload_too_large.
      res.status(204).end();
      return;
    }
    req.body = parsed.data;
    next();
  };
}

// The only JSON representation of a user leaving the HTTP boundary. Do not
// replace this with a spread of UserRecord: service records intentionally
// contain passwordHash and may later contain other internal fields. I-4: the
// public shape is validated at this DTO boundary so a malformed adapter record
// (non-string id/email/role, or a verifiedAt that is neither null nor an
// integer) fails closed with a fixed, leak-free server error rather than
// serializing a partial DTO — JSON would silently drop an undefined verifiedAt
// or turn NaN into null.
function publicUserDto(user) {
  assertPublicUserShape(user);
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    verifiedAt: user.verifiedAt,
  };
}

function sendUser(res, status, user) {
  res.status(status).json({ user: publicUserDto(user) });
}

function setSessionCookie(res, config, { sessionToken, expiresAt }) {
  res.setHeader(
    'Set-Cookie',
    sessionCookie({
      token: sessionToken,
      expiresAt,
      secure: config.isProduction,
      isProduction: config.isProduction,
    }),
  );
}

function clearCookie(res, config) {
  res.setHeader(
    'Set-Cookie',
    clearSessionCookie({
      secure: config.isProduction,
      isProduction: config.isProduction,
    }),
  );
}

// Creates the single auth router mounted by createApp. All dependencies are
// explicit: there is no memory repository, mailer, rate-limit store, or clock
// fallback hidden in this module. The caller supplies one shared clock for the
// service, session middleware, and every limiter.
export function createAuthRouter({ service, repo, config, rateLimitStore, clock = () => Date.now(), onSessionRevoked = null } = {}) {
  const router = express.Router();
  const origin = requireOrigin(config);
  const session = requireSession(repo, { clock });
  const verified = requireVerified();
  const owner = requireOwner();
  const limiter = (route) =>
    rateLimit({
      windowMs: RATE_LIMIT_WINDOW_MS,
      max: RATE_LIMIT_MAX,
      clock,
      store: rateLimitStore,
      route,
    });

  router.post(
    '/bootstrap',
    origin,
    limiter(),
    validateBody(bootstrapBody),
    asyncRoute(async (req, res) => {
      const user = await service.bootstrap(req.body);
      const session = await service.createSession(user.id, { userAgent: req.get('user-agent') || '' });
      setSessionCookie(res, config, session);
      sendUser(res, 201, user);
    }),
  );

  router.post(
    '/invitations',
    session,
    verified,
    owner,
    origin,
    limiter(),
    validateBody(emailBody),
    asyncRoute(async (req, res) => {
      await service.invite({ actor: req.auth.user, email: req.body.email });
      res.status(204).end();
    }),
  );

  router.post(
    '/accept-invite',
    origin,
    limiter(),
    validateBody(acceptInviteBody),
    asyncRoute(async (req, res) => {
      const user = await service.acceptInvite(req.body);
      const session = await service.createSession(user.id, { userAgent: req.get('user-agent') || '' });
      setSessionCookie(res, config, session);
      sendUser(res, 201, user);
    }),
  );

  router.post(
    '/verify-email',
    origin,
    limiter(),
    validateBody(verifyEmailBody),
    asyncRoute(async (req, res) => {
      const user = await service.verifyEmail(req.body);
      const session = await service.createSession(user.id, { userAgent: req.get('user-agent') || '' });
      setSessionCookie(res, config, session);
      sendUser(res, 200, user);
    }),
  );

  router.post(
    '/verification/request',
    origin,
    limiter(),
    validateGenericEmailBody(emailBody),
    asyncRoute(async (req, res) => {
      await service.requestVerification(req.body);
      res.status(204).end();
    }),
  );

  router.post(
    '/login',
    origin,
    limiter(),
    validateBody(loginBody, invalidCredentialsError),
    asyncRoute(async (req, res) => {
      const result = await service.login({
        ...req.body,
        userAgent: req.get('user-agent') || '',
      });
      if (result.mfaRequired) {
        res.status(200).json({
          mfaRequired: true,
          challengeToken: result.challengeToken,
          methods: result.methods,
        });
        return;
      }
      // Login returns its own fresh session; never create a second one here.
      setSessionCookie(res, config, { sessionToken: result.sessionToken, expiresAt: result.expiresAt });
      sendUser(res, 200, result.user);
    }),
  );

  router.post(
    '/mfa/verify',
    origin,
    limiter(),
    validateBody(mfaVerifyBody),
    asyncRoute(async (req, res) => {
      const { user, sessionToken, expiresAt, usedRecovery } = await service.verifyMfaLogin({
        challengeToken: req.body.challengeToken,
        code: req.body.code,
        userAgent: req.get('user-agent') || '',
      });
      setSessionCookie(res, config, { sessionToken, expiresAt });
      assertPublicUserShape(user);
      res.status(200).json({ user: publicUserDto(user), usedRecovery });
    }),
  );

  router.get(
    '/mfa/status',
    session,
    verified,
    asyncRoute(async (req, res) => {
      res.json(await service.getMfaStatus({ userId: req.auth.user.id }));
    }),
  );

  router.post(
    '/mfa/totp/setup',
    session,
    verified,
    origin,
    limiter(),
    validateBody(identityBody),
    asyncRoute(async (req, res) => {
      res.json(await service.setupTotp({ userId: req.auth.user.id, ...req.body }));
    }),
  );

  router.post(
    '/mfa/totp/enable',
    session,
    verified,
    origin,
    limiter(),
    validateBody(mfaEnableBody),
    asyncRoute(async (req, res) => {
      res.json(await service.enableTotp({
        userId: req.auth.user.id,
        setupToken: req.body.setupToken,
        code: req.body.code,
      }));
    }),
  );

  router.post(
    '/mfa/totp/disable',
    session,
    verified,
    origin,
    limiter(),
    validateBody(mfaConfirmBody),
    asyncRoute(async (req, res) => {
      res.json(await service.disableTotp({
        userId: req.auth.user.id,
        password: req.body.password,
        code: req.body.code,
      }));
    }),
  );

  router.post(
    '/mfa/recovery-codes/regenerate',
    session,
    verified,
    origin,
    limiter(),
    validateBody(mfaConfirmBody),
    asyncRoute(async (req, res) => {
      res.json(await service.regenerateRecoveryCodes({
        userId: req.auth.user.id,
        password: req.body.password,
        code: req.body.code,
      }));
    }),
  );

  router.get(
    '/passkeys',
    session,
    verified,
    asyncRoute(async (req, res) => {
      res.json({ passkeys: await service.listPasskeys({ userId: req.auth.user.id }) });
    }),
  );

  router.post(
    '/passkeys/register/options',
    session,
    verified,
    origin,
    limiter(),
    validateBody(identityBody),
    asyncRoute(async (req, res) => {
      res.json(await service.beginPasskeyRegistration({
        userId: req.auth.user.id,
        ...req.body,
        requestOrigin: req.get('origin') || '',
      }));
    }),
  );

  router.post(
    '/passkeys/register/verify',
    session,
    verified,
    origin,
    validateBody(passkeyRegVerifyBody),
    asyncRoute(async (req, res) => {
      const passkey = await service.finishPasskeyRegistration({
        userId: req.auth.user.id,
        challengeToken: req.body.challengeToken,
        name: req.body.name || 'Passkey',
        response: req.body.response,
      });
      res.status(201).json({ passkey });
    }),
  );

  router.delete(
    '/passkeys/:id',
    session,
    verified,
    origin,
    limiter('/passkeys/:id'),
    validateBody(identityBody),
    asyncRoute(async (req, res) => {
      const deleted = await service.deletePasskey({ userId: req.auth.user.id, id: req.params.id, ...req.body });
      if (!deleted) throw new CloudError(404, 'not_found', 'Passkey not found');
      res.json({ deleted: true });
    }),
  );

  router.post(
    '/passkeys/login/options',
    origin,
    limiter(),
    validateBody(passkeyLoginOptionsBody),
    asyncRoute(async (req, res) => {
      res.json(await service.beginPasskeyLogin({
        requestOrigin: req.get('origin') || '',
      }));
    }),
  );

  router.post(
    '/passkeys/login/verify',
    origin,
    limiter(),
    validateBody(passkeyLoginVerifyBody),
    asyncRoute(async (req, res) => {
      const { user, sessionToken, expiresAt } = await service.finishPasskeyLogin({
        challengeToken: req.body.challengeToken,
        response: req.body.response,
        userAgent: req.get('user-agent') || '',
      });
      setSessionCookie(res, config, { sessionToken, expiresAt });
      sendUser(res, 200, user);
    }),
  );

  // Logout intentionally composes at the HTTP boundary: requireSession has
  // already parsed, hashed, and validated the cookie and attached req.auth.
  // Revoke that exact token hash directly instead of re-parsing the raw cookie
  // or calling service.logout, which would perform a second validation. The
  // domain service.logout remains available to non-HTTP callers.
  router.post(
    '/logout',
    session,
    origin,
    asyncRoute(async (req, res) => {
      await repo.revokeSession(req.auth.session.tokenHash);
      if (typeof onSessionRevoked === 'function') {
        await onSessionRevoked({ sessionKey: req.auth.session.tokenHash, userId: req.auth.user.id });
      }
      clearCookie(res, config);
      res.status(204).end();
    }),
    (err, req, res, next) => {
      // This route-local error middleware covers Origin, session, and handler
      // failures. Set only the clearing cookie, then forward the original
      // error so the app's normal {detail, code} JSON body is preserved.
      if (err?.status === 401 || err?.status === 403 || err?.statusCode === 401 || err?.statusCode === 403) {
        clearCookie(res, config);
      }
      next(err);
    },
  );

  router.get('/me', session, (req, res) => {
    // No Origin check and no limiter apply to this read-only session route.
    sendUser(res, 200, req.auth.user);
  });

  router.post(
    '/recovery/request',
    origin,
    limiter(),
    validateGenericEmailBody(emailBody),
    asyncRoute(async (req, res) => {
      await service.requestRecovery(req.body);
      res.status(204).end();
    }),
  );

  router.post(
    '/recovery/confirm',
    origin,
    limiter(),
    validateBody(recoveryConfirmBody),
    asyncRoute(async (req, res) => {
      await service.confirmRecovery(req.body);
      // Recovery revokes existing sessions in the domain repository operation;
      // confirmation itself never issues a replacement session.
      res.status(204).end();
    }),
  );

  router.post(
    '/change-password',
    session,
    verified,
    origin,
    limiter(),
    validateBody(changePasswordBody),
    asyncRoute(async (req, res) => {
      const result = await service.changePassword({
        userId: req.auth.user.id,
        currentPassword: req.body.currentPassword,
        newPassword: req.body.newPassword,
        keepTokenHash: req.auth.session.tokenHash,
        revokeOtherSessions: req.body.revokeOtherSessions !== false,
      });
      res.json(result);
    }),
  );

  router.get(
    '/sessions',
    session,
    verified,
    asyncRoute(async (req, res) => {
      const sessions = await service.listSessions({
        userId: req.auth.user.id,
        currentTokenHash: req.auth.session.tokenHash,
      });
      res.json({ sessions });
    }),
  );

  router.delete(
    '/sessions/:id',
    session,
    verified,
    origin,
    asyncRoute(async (req, res) => {
      const revokedHash = await service.revokeSessionById({
        userId: req.auth.user.id,
        sessionId: req.params.id,
      });
      if (!revokedHash) throw new CloudError(404, 'not_found', 'Session not found');
      if (typeof onSessionRevoked === 'function') {
        await onSessionRevoked({ sessionKey: revokedHash, userId: req.auth.user.id });
      }
      if (revokedHash === req.auth.session.tokenHash) {
        clearCookie(res, config);
      }
      res.json({ revoked: true, current: revokedHash === req.auth.session.tokenHash });
    }),
  );

  router.post(
    '/sessions/revoke-others',
    session,
    verified,
    origin,
    asyncRoute(async (req, res) => {
      const result = await service.revokeOtherSessions({
        userId: req.auth.user.id,
        keepTokenHash: req.auth.session.tokenHash,
      });
      if (typeof onSessionRevoked === 'function') {
        for (const hash of result.revokedTokenHashes || []) {
          await onSessionRevoked({ sessionKey: hash, userId: req.auth.user.id });
        }
      }
      res.json({ revoked: result.count || 0 });
    }),
  );

  router.get(
    '/admin/users',
    session,
    verified,
    owner,
    asyncRoute(async (req, res) => {
      res.json(await service.listAdminUsers());
    }),
  );

  router.post(
    '/admin/users',
    session,
    verified,
    owner,
    origin,
    limiter(),
    validateBody(adminCreateUserBody),
    asyncRoute(async (req, res) => {
      const user = await service.createMember({
        actor: req.auth.user,
        email: req.body.email,
        password: req.body.password,
      });
      sendUser(res, 201, user);
    }),
  );

  router.delete(
    '/invitations/:id',
    session,
    verified,
    owner,
    origin,
    asyncRoute(async (req, res) => {
      const ok = await service.revokeInvitation({ id: req.params.id });
      if (!ok) throw new CloudError(404, 'not_found', 'Invitation not found');
      res.json({ revoked: true });
    }),
  );

  router.post(
    '/admin/users/:id/disable',
    session,
    verified,
    owner,
    origin,
    asyncRoute(async (req, res) => {
      const user = await service.setUserDisabled({ actor: req.auth.user, userId: req.params.id, disabled: true });
      res.json({ user });
    }),
  );

  router.post(
    '/admin/users/:id/enable',
    session,
    verified,
    owner,
    origin,
    asyncRoute(async (req, res) => {
      const user = await service.setUserDisabled({ actor: req.auth.user, userId: req.params.id, disabled: false });
      res.json({ user });
    }),
  );

  return router;
}
