import { CloudError } from '../errors.js';
import { hashCode } from './codes.js';
import { isValidEpochMs, readValidClock } from './time.js';
import { assertPublicUserShape } from './user-record.js';

// The only cookie this module reads or writes. The raw session token exists
// only transiently between the Cookie header and its SHA-256 hash: it is never
// logged, never stored, and never included in an error or response.
export const SESSION_COOKIE_NAME = 'monos_cloud_session';

function originError() {
  return new CloudError(403, 'origin', 'Origin is not allowed');
}

// One generic answer for missing, malformed, duplicate, empty, unknown,
// expired, and revoked session tokens so token failures never reveal which
// check failed.
function unauthorizedError() {
  return new CloudError(401, 'unauthorized', 'Authentication required');
}

function emailNotVerifiedError() {
  return new CloudError(403, 'email_not_verified', 'Email address is not verified');
}

function ownerRequiredError() {
  return new CloudError(403, 'owner_required', 'Owner role required');
}

function tooManyRequestsError() {
  return new CloudError(429, 'too_many_requests', 'Too many requests');
}

function invalidRateLimitConfig(detail) {
  return new CloudError(500, 'invalid_rate_limit_config', detail);
}

function invalidAdapterContract(detail) {
  return new CloudError(500, 'invalid_adapter_contract', detail);
}

function invalidSessionCookie(detail) {
  return new CloudError(500, 'invalid_session_cookie', detail);
}

// Cookie-authenticated mutations must arrive from an exact allowed origin. The
// comparison is plain string membership in config.allowedOrigins: no
// wildcards, no normalization, and no trust in forwarded headers. A missing,
// non-string, or foreign Origin fails closed with 403 origin; a broken config
// allows nothing rather than failing open.
export function requireOrigin(config) {
  const allowedOrigins = config?.allowedOrigins;
  return (req, res, next) => {
    const origin = req.headers?.origin;
    if (typeof origin !== 'string' || !Array.isArray(allowedOrigins) || !allowedOrigins.includes(origin)) {
      next(originError());
      return;
    }
    next();
  };
}

// Reads only the monos_cloud_session cookie from the raw Cookie header (no
// cookie-parser). Every failure — missing header, absent cookie, duplicate
// cookie, empty value, or undecodable value — throws the same generic 401.
// Duplicate session cookies are rejected outright rather than resolved by
// first/last wins, so a smuggled second value cannot shadow a real session.
function readSessionToken(cookieHeader) {
  if (typeof cookieHeader !== 'string') {
    throw unauthorizedError();
  }
  let value = null;
  for (const segment of cookieHeader.split(';')) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) continue;
    const separator = trimmed.indexOf('=');
    const name = (separator === -1 ? trimmed : trimmed.slice(0, separator)).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    if (value !== null) {
      throw unauthorizedError();
    }
    value = separator === -1 ? '' : trimmed.slice(separator + 1).trim();
  }
  if (value === null || value.length === 0) {
    throw unauthorizedError();
  }
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw unauthorizedError();
  }
  if (decoded.length === 0) {
    throw unauthorizedError();
  }
  return decoded;
}

// Resolves the session cookie to its session and user records. The token is
// hashed with hashCode before any repository lookup, the clock result is
// validated as a finite number before the lookup (a malformed clock fails
// closed with 500 invalid_session_clock rather than risking an expired
// session being accepted), both repository calls are awaited so synchronous
// memory adapters and asynchronous production adapters share one path, and
// req.auth = { session, user } is attached only after both records exist.
// Repository errors are forwarded with next(err); next is never called twice.
// Shared cookie session authentication for HTTP and WebSocket upgrades.
export async function authenticateSessionCookie({ cookieHeader, repo, clock = () => Date.now(), requireVerifiedUser = false } = {}) {
  const token = readSessionToken(cookieHeader);
  const tokenHash = hashCode(token);
  const now = readValidClock(clock, 'invalid_session_clock', 'Session clock must return a nonnegative safe-integer epoch');
  if (typeof repo.findActiveSessionWithUser === 'function') {
    const resolved = await repo.findActiveSessionWithUser({ tokenHash, now });
    if (!resolved?.session || !resolved?.user || resolved.disabled) {
      throw unauthorizedError();
    }
    const { session, user } = resolved;
    if (!isValidEpochMs(session.expiresAt) || typeof session.userId !== 'string') {
      throw unauthorizedError();
    }
    assertPublicUserShape(user);
    if (typeof repo.touchSession === 'function' && (!session.lastSeenAt || now - session.lastSeenAt > 5 * 60 * 1000)) {
      Promise.resolve(repo.touchSession({ tokenHash, now, minIntervalMs: 5 * 60 * 1000 })).catch(() => {});
    }
    if (requireVerifiedUser && !Number.isInteger(user.verifiedAt)) {
      throw emailNotVerifiedError();
    }
    return {
      session: { userId: session.userId, tokenHash: session.tokenHash, expiresAt: session.expiresAt },
      user,
    };
  }
  const session = await repo.findSession({ tokenHash, now });
  if (!session || !isValidEpochMs(session.expiresAt) || typeof session.userId !== 'string') {
    throw unauthorizedError();
  }
  const user = await repo.findUserById(session.userId);
  if (!user) {
    throw unauthorizedError();
  }
  if (typeof repo.isUserDisabled === 'function' && (await repo.isUserDisabled(user.id))) {
    throw unauthorizedError();
  }
  assertPublicUserShape(user);
  if (typeof repo.getSessionMeta === 'function' && typeof repo.touchSession === 'function') {
    try {
      const meta = await repo.getSessionMeta(tokenHash);
      if (!meta?.lastSeenAt || now - meta.lastSeenAt > 5 * 60 * 1000) {
        await repo.touchSession({ tokenHash, now });
      }
    } catch {
      // Best-effort session activity timestamp must never break requests.
    }
  }
  if (requireVerifiedUser && !Number.isInteger(user.verifiedAt)) {
    throw emailNotVerifiedError();
  }
  return { session, user };
}

export function requireSession(repo, options = {}) {
  const { clock = () => Date.now() } = options ?? {};
  return async (req, res, next) => {
    try {
      req.auth = await authenticateSessionCookie({
        cookieHeader: req.headers?.cookie,
        repo,
        clock,
      });
      next();
    } catch (err) {
      next(err);
    }
  };
}

// Both guards read req.auth and fail closed: a missing auth context (absent
// auth, session, or user) is 401 unauthorized before any specific check, so
// absence never implicitly counts as verified or owner.
function readAuth(req, next) {
  const auth = req.auth;
  if (!auth || !auth.session || !auth.user) {
    next(unauthorizedError());
    return null;
  }
  return auth;
}

export function requireVerified() {
  return (req, res, next) => {
    const auth = readAuth(req, next);
    if (!auth) return;
    if (!Number.isInteger(auth.user.verifiedAt)) {
      next(emailNotVerifiedError());
      return;
    }
    next();
  };
}

export function requireOwner() {
  return (req, res, next) => {
    const auth = readAuth(req, next);
    if (!auth) return;
    if (auth.user.role !== 'owner') {
      next(ownerRequiredError());
      return;
    }
    next();
  };
}

function invalidRequestTarget() {
  return new CloudError(400, 'invalid_request_target', 'Request target is malformed or unsupported');
}

// Extracts the literal request pathname from a raw request-target, mirroring
// how Express/parseurl routes the same target so that origin-form and
// absolute-form spellings of one Express resource always share a bucket. Both
// forms yield the literal path with the query and fragment stripped, no
// percent-decoding, and no dot-segment normalization (Express routes
// dot-segments and percent-encoding literally, so the key must too). For
// absolute-form (scheme://authority/path) only the path is kept: the scheme and
// authority never add cardinality, the Host header is never read, and the
// authority is never resolved. Malformed or unsupported forms — empty target,
// authority-form (CONNECT host:port), asterisk-form (*), a non-http(s) scheme,
// or an empty authority — fail closed with a fixed, leak-free CloudError rather
// than receiving an arbitrary fresh bucket.
function requestTargetPathname(rawTarget) {
  const target = typeof rawTarget === 'string' ? rawTarget : '';
  if (target.length === 0) {
    throw invalidRequestTarget();
  }
  let rest = target;
  if (!rest.startsWith('/')) {
    // Not origin-form: only absolute-form (scheme://authority/path) is supported.
    const schemeEnd = rest.indexOf('://');
    if (schemeEnd <= 0) {
      throw invalidRequestTarget();
    }
    const scheme = rest.slice(0, schemeEnd).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      throw invalidRequestTarget();
    }
    rest = rest.slice(schemeEnd + 3);
    // The authority ends at the first '/', '?', or '#'; it is discarded whole.
    const authorityEnd = rest.search(/[/?#]/);
    if (authorityEnd === -1) {
      // The whole remainder is the authority with no path/query/fragment.
      // "http://host" has authority "host" and path '/'; "http://" has no
      // authority at all and is malformed.
      if (rest.length === 0) {
        throw invalidRequestTarget();
      }
      return '/';
    }
    if (authorityEnd === 0) {
      // e.g. "http:///path" — an empty authority is malformed.
      throw invalidRequestTarget();
    }
    rest = rest.slice(authorityEnd);
    if (!rest.startsWith('/')) {
      // e.g. "http://host?x=1" — a query/fragment with no path means '/'.
      return '/';
    }
  }
  // Strip the query and fragment without decoding, mirroring parseurl.
  const queryIndex = rest.indexOf('?');
  const fragmentIndex = rest.indexOf('#');
  let end = rest.length;
  if (queryIndex !== -1) end = Math.min(end, queryIndex);
  if (fragmentIndex !== -1) end = Math.min(end, fragmentIndex);
  return rest.slice(0, end);
}

// Derives the bucket key from IP, method, and canonical pathname only. The
// request-target is first reduced to its literal pathname (origin-form and
// absolute-form alike), then the pathname is lowercased and trailing slashes
// are removed (root remains /) so URL spellings that Express routes
// equivalently share one bucket. This canonicalization belongs only to the key:
// Express routing is unchanged and percent-encoding is never decoded. Distinct
// canonical paths and methods stay separate. Forwarded headers are never read
// directly: req.ip already reflects the socket unless the app configured trust
// proxy.
//
// `route` replaces the pathname where the path carries an id the caller picks:
// otherwise every made-up id would open a fresh bucket.
function rateLimitKey(req, route) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const rawUrl = req.originalUrl ?? req.url ?? '';
  const pathname = route || requestTargetPathname(rawUrl).toLowerCase().replace(/\/+$/, '') || '/';
  return JSON.stringify([ip, req.method, pathname]);
}

// Fixed-window rate limiting against an explicitly injected store. Invalid
// composition (non-positive-integer windowMs/max, non-function clock, or a
// store without a hit function and boolean isMemoryAdapter marker) throws a
// server CloudError at composition time — never a silent memory fallback.
//
// The store contract stays two-argument compatible — hit(key, now,
// optionalWindowMs) -> { count, resetAt } — and rateLimit always supplies the
// third argument. The first max hits pass; hit max+1 fails with 429
// too_many_requests and a Retry-After header derived from resetAt (whole
// seconds, minimum 1). Malformed clock/store results and store errors fail
// closed via next(err); a request is never allowed by default.
export function rateLimit(args = {}) {
  const { windowMs, max, clock = () => Date.now(), store, route } = args ?? {};
  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw invalidRateLimitConfig('rateLimit requires a positive integer windowMs');
  }
  if (!Number.isInteger(max) || max <= 0) {
    throw invalidRateLimitConfig('rateLimit requires a positive integer max');
  }
  if (typeof clock !== 'function') {
    throw invalidRateLimitConfig('rateLimit requires a clock function');
  }
  if (typeof store?.hit !== 'function' || typeof store?.isMemoryAdapter !== 'boolean') {
    throw invalidAdapterContract(
      'rateLimit requires a store with a hit(key, now, windowMs) function and a boolean isMemoryAdapter marker',
    );
  }

  return async (req, res, next) => {
    try {
      // I-5: validate the clock against the shared safe-integer nonnegative
      // contract before recording a hit; a malformed clock fails closed with
      // the preserved invalid_rate_limit_clock server error.
      const now = readValidClock(clock, 'invalid_rate_limit_clock', 'Rate-limit clock must return a nonnegative safe-integer epoch');
      const result = await store.hit(rateLimitKey(req, route), now, windowMs);
      if (
        !result ||
        typeof result !== 'object' ||
        !Number.isInteger(result.count) ||
        // A hit-recording hit() returns count >= 1 after recording; count 0
        // (or a pre-increment adapter bug) must never disable limiting.
        result.count < 1 ||
        typeof result.resetAt !== 'number' ||
        !Number.isFinite(result.resetAt)
      ) {
        next(new CloudError(500, 'invalid_rate_limit_result', 'Rate-limit store returned a malformed result'));
        return;
      }
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - result.count)));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));
      if (result.count > max) {
        const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt - now) / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        next(tooManyRequestsError());
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

// Both cookie helpers require an explicit boolean isProduction (no default) so
// production can never silently emit a non-Secure session cookie: isProduction
// === true with secure !== true throws the documented server CloudError code
// insecure_production_cookie. Other invalid inputs throw invalid_session_cookie.
function assertCookieFlags({ secure, isProduction }) {
  if (typeof secure !== 'boolean') {
    throw invalidSessionCookie('secure must be an explicit boolean');
  }
  if (typeof isProduction !== 'boolean') {
    throw invalidSessionCookie('isProduction must be an explicit boolean');
  }
  if (isProduction === true && secure !== true) {
    throw new CloudError(500, 'insecure_production_cookie', 'Production session cookies must set Secure');
  }
}

// Host-only Set-Cookie string for monos_cloud_session: encoded token, Path=/,
// HttpOnly, SameSite=Lax, Expires=<UTC date>, and Secure iff secure === true.
// No Domain attribute is ever emitted.
export function sessionCookie(args = {}) {
  const { token, expiresAt, secure, isProduction } = args ?? {};
  if (typeof token !== 'string' || token.length === 0) {
    throw invalidSessionCookie('sessionCookie requires a non-empty string token');
  }
  // I-5: the cookie expiry must be a nonnegative safe-integer epoch that also
  // forms a valid Date, so a malformed or overflowing expiry is refused.
  if (!isValidEpochMs(expiresAt) || Number.isNaN(new Date(expiresAt).getTime())) {
    throw invalidSessionCookie('sessionCookie requires a valid integer expiresAt');
  }
  assertCookieFlags({ secure, isProduction });

  let cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(expiresAt).toUTCString()}`;
  if (secure === true) {
    cookie += '; Secure';
  }
  return cookie;
}

// Empty-value cookie that clears monos_cloud_session immediately: same
// explicit flag validation and production refusal as sessionCookie, with the
// epoch Expires and Max-Age=0. Task 7 uses this on logout, on success and on
// 401/403 alike, without changing the JSON error body.
export function clearSessionCookie(args = {}) {
  const { secure, isProduction } = args ?? {};
  assertCookieFlags({ secure, isProduction });

  let cookie = `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(0).toUTCString()}; Max-Age=0`;
  if (secure === true) {
    cookie += '; Secure';
  }
  return cookie;
}
