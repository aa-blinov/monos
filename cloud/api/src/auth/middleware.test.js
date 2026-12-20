import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { CloudError, errorHandler } from '../errors.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { hashCode } from './codes.js';
import {
  requireOrigin,
  requireSession,
  requireVerified,
  requireOwner,
  rateLimit,
  sessionCookie,
  clearSessionCookie,
} from './middleware.js';

const NOW = 1_800_000_000_000;
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const ALLOWED_ORIGIN = 'http://localhost:5173';
const SECOND_ORIGIN = 'https://app.example.com';

function createConfig(origins = ALLOWED_ORIGIN) {
  return loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: origins,
    CLOUD_BOOTSTRAP_TOKEN: 'test-bootstrap-token',
  });
}

function createAuthFixture({ role = 'member', verifiedAt = NOW, expiresAt = NOW + QUARTER_HOUR_MS } = {}) {
  const repo = createMemoryAuthRepository();
  const user = repo.createUser({
    email: 'user@example.com',
    passwordHash: 'unused-in-these-tests',
    role,
    verifiedAt,
  });
  const sessionToken = randomBytes(32).toString('base64url');
  repo.createSession({ userId: user.id, tokenHash: hashCode(sessionToken), expiresAt });
  return { repo, user, sessionToken };
}

function sessionCookieHeader(sessionToken) {
  return { cookie: `monos_cloud_session=${encodeURIComponent(sessionToken)}` };
}

// Boots a plain Express app that mounts the middleware under test on throwaway
// routes (never the real composition root — auth routes arrive in Task 7) and
// speaks real HTTP against it, mirroring support/test-server.js.
async function boot(app) {
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections();
    });
  }
  async function call(method, path, { body, headers } = {}) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: response.status, headers: response.headers, body: parsed };
  }
  return { base, call, stop };
}

function createMiddlewareApp({ repo, config, clock = () => NOW }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  app.get('/test/origin', requireOrigin(config), (req, res) => res.json({ ok: true }));

  app.get('/test/session', requireSession(repo, { clock }), (req, res) => {
    res.json({
      authKeys: Object.keys(req.auth),
      userId: req.auth.user.id,
      sessionUserId: req.auth.session.userId,
      tokenHash: req.auth.session.tokenHash,
    });
  });

  app.get('/test/verified', requireSession(repo, { clock }), requireVerified(), (req, res) =>
    res.json({ ok: true, userId: req.auth.user.id }),
  );

  app.get('/test/owner', requireSession(repo, { clock }), requireOwner(), (req, res) =>
    res.json({ ok: true, userId: req.auth.user.id }),
  );

  // Guard-only routes: no session middleware runs, so req.auth is always absent.
  app.get('/test/verified-alone', requireVerified(), (req, res) => res.json({ ok: true }));
  app.get('/test/owner-alone', requireOwner(), (req, res) => res.json({ ok: true }));

  app.use(errorHandler);
  return app;
}

async function bootRateLimitedApp(t, { store, windowMs = QUARTER_HOUR_MS, max = 5, clock = () => NOW }) {
  const limiter = rateLimit({ windowMs, max, clock, store });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.post('/test/limited', limiter, (req, res) => res.json({ ok: true }));
  app.get('/test/limited', limiter, (req, res) => res.json({ ok: true }));
  app.post('/test/other', limiter, (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  const server = await boot(app);
  t.after(() => server.stop());
  return server;
}

function createMockRes() {
  const headers = {};
  return {
    headers,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    set(name, value) {
      headers[name.toLowerCase()] = value;
    },
  };
}

function createNextSpy() {
  const calls = [];
  const next = (...args) => {
    calls.push(args);
  };
  next.calls = calls;
  return next;
}

function isCloudError(status, code) {
  return (err) => err instanceof CloudError && err.status === status && err.code === code;
}

// --- requireOrigin ---

test('requireOrigin rejects a missing or foreign Origin with 403 origin', async (t) => {
  const server = await boot(createMiddlewareApp({ repo: createMemoryAuthRepository(), config: createConfig() }));
  t.after(() => server.stop());
  for (const headers of [{}, { origin: 'https://evil.example.com' }, { origin: 'null' }]) {
    const response = await server.call('GET', '/test/origin', { headers });
    assert.equal(response.status, 403, `expected 403 for headers ${JSON.stringify(headers)}`);
    assert.equal(response.body.code, 'origin');
    assert.equal(typeof response.body.detail, 'string');
  }
});

test('requireOrigin accepts an exact allowed Origin', async (t) => {
  const server = await boot(createMiddlewareApp({ repo: createMemoryAuthRepository(), config: createConfig() }));
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/origin', { headers: { origin: ALLOWED_ORIGIN } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ok: true });
});

test('requireOrigin accepts every configured origin and no other', async (t) => {
  const config = createConfig(`${ALLOWED_ORIGIN}, ${SECOND_ORIGIN}`);
  const server = await boot(createMiddlewareApp({ repo: createMemoryAuthRepository(), config }));
  t.after(() => server.stop());
  for (const origin of [ALLOWED_ORIGIN, SECOND_ORIGIN]) {
    assert.equal((await server.call('GET', '/test/origin', { headers: { origin } })).status, 200);
  }
  assert.equal(
    (await server.call('GET', '/test/origin', { headers: { origin: 'https://other.example.com' } })).status,
    403,
  );
});

test('requireOrigin compares the Origin by exact string membership only', () => {
  const middleware = requireOrigin(createConfig());
  const rejected = [
    'http://localhost:5173/', // trailing slash
    'HTTP://LOCALHOST:5173', // case change
    'http://localhost:5173, https://evil.example.com', // combined value
    'http://localhost:5174', // different port
    'https://localhost:5173', // different scheme
  ];
  for (const origin of rejected) {
    const next = createNextSpy();
    middleware({ headers: { origin } }, createMockRes(), next);
    assert.equal(next.calls.length, 1);
    assert.ok(isCloudError(403, 'origin')(next.calls[0][0]), `expected ${origin} to be rejected`);
  }
  const next = createNextSpy();
  middleware({ headers: { origin: ALLOWED_ORIGIN } }, createMockRes(), next);
  assert.deepEqual(next.calls, [[]]);
});

test('requireOrigin rejects a non-string Origin with 403 origin', () => {
  const middleware = requireOrigin(createConfig());
  for (const origin of [undefined, null, 42, [ALLOWED_ORIGIN], { url: ALLOWED_ORIGIN }]) {
    const next = createNextSpy();
    middleware({ headers: { origin } }, createMockRes(), next);
    assert.equal(next.calls.length, 1);
    assert.ok(isCloudError(403, 'origin')(next.calls[0][0]), `expected ${JSON.stringify(origin)} to be rejected`);
  }
});

test('requireOrigin does not trust forwarded headers', async (t) => {
  const server = await boot(createMiddlewareApp({ repo: createMemoryAuthRepository(), config: createConfig() }));
  t.after(() => server.stop());
  // Forwarded headers alone never substitute for a missing Origin.
  const forwardedOnly = await server.call('GET', '/test/origin', {
    headers: { 'x-forwarded-host': ALLOWED_ORIGIN, forwarded: `host=${ALLOWED_ORIGIN}` },
  });
  assert.equal(forwardedOnly.status, 403);
  assert.equal(forwardedOnly.body.code, 'origin');
  // An allowed Origin still passes when forwarded headers disagree.
  const allowed = await server.call('GET', '/test/origin', {
    headers: { origin: ALLOWED_ORIGIN, 'x-forwarded-host': 'evil.example.com' },
  });
  assert.equal(allowed.status, 200);
});

// --- requireSession ---

test('requireSession rejects missing, malformed, duplicate, empty, and unknown cookies with 401', async (t) => {
  const fixture = createAuthFixture();
  const server = await boot(createMiddlewareApp({ repo: fixture.repo, config: createConfig() }));
  t.after(() => server.stop());
  const valid = fixture.sessionToken;
  const badCookies = [
    undefined, // no Cookie header at all
    'other=abc', // session cookie absent
    'monos_cloud_session=', // empty value
    'monos_cloud_session', // no value separator
    'monos_cloud_session=%E0%A4%A', // undecodable percent-encoding
    `monos_cloud_session=${valid}; monos_cloud_session=${valid}`, // duplicate
    `monos_cloud_session=${valid}; monos_cloud_session=other`, // smuggled second value
    'monos_cloud_session=unknown-token', // well-formed but unknown
  ];
  for (const cookie of badCookies) {
    const response = await server.call('GET', '/test/session', {
      headers: cookie === undefined ? {} : { cookie },
    });
    assert.equal(response.status, 401, `expected 401 for cookie ${String(cookie)}`);
    assert.equal(response.body.code, 'unauthorized');
    assert.equal(typeof response.body.detail, 'string');
  }
});

test('requireSession rejects expired sessions, including the exact expiry boundary', async (t) => {
  for (const expiresAt of [NOW - 1, NOW]) {
    const repo = createMemoryAuthRepository();
    const user = repo.createUser({ email: 'user@example.com', passwordHash: 'x', role: 'member', verifiedAt: NOW });
    const sessionToken = randomBytes(32).toString('base64url');
    repo.createSession({ userId: user.id, tokenHash: hashCode(sessionToken), expiresAt });
    const server = await boot(createMiddlewareApp({ repo, config: createConfig() }));
    t.after(() => server.stop());
    const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(sessionToken) });
    assert.equal(response.status, 401, `expected expiresAt ${expiresAt} to be rejected`);
    assert.equal(response.body.code, 'unauthorized');
  }
});

test('requireSession rejects a revoked session', async (t) => {
  const fixture = createAuthFixture();
  fixture.repo.revokeSession(hashCode(fixture.sessionToken));
  const server = await boot(createMiddlewareApp({ repo: fixture.repo, config: createConfig() }));
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(fixture.sessionToken) });
  assert.equal(response.status, 401);
  assert.equal(response.body.code, 'unauthorized');
});

test('requireSession rejects a session whose user no longer exists', async (t) => {
  const repo = createMemoryAuthRepository();
  const sessionToken = randomBytes(32).toString('base64url');
  repo.createSession({
    userId: '00000000-0000-0000-0000-000000000000',
    tokenHash: hashCode(sessionToken),
    expiresAt: NOW + QUARTER_HOUR_MS,
  });
  const server = await boot(createMiddlewareApp({ repo, config: createConfig() }));
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(sessionToken) });
  assert.equal(response.status, 401);
  assert.equal(response.body.code, 'unauthorized');
});

test('requireSession attaches exactly { session, user } for a valid session cookie', async (t) => {
  const fixture = createAuthFixture();
  const server = await boot(createMiddlewareApp({ repo: fixture.repo, config: createConfig() }));
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(fixture.sessionToken) });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.authKeys, ['session', 'user']);
  assert.equal(response.body.userId, fixture.user.id);
  assert.equal(response.body.sessionUserId, fixture.user.id);
  assert.equal(response.body.tokenHash, hashCode(fixture.sessionToken));
  assert.notEqual(response.body.tokenHash, fixture.sessionToken);
  // The raw token never appears in the response.
  assert.ok(!JSON.stringify(response.body).includes(fixture.sessionToken));
});

test('requireSession decodes the cookie value safely before hashing', async (t) => {
  const repo = createMemoryAuthRepository();
  const user = repo.createUser({ email: 'user@example.com', passwordHash: 'x', role: 'member', verifiedAt: NOW });
  const rawToken = 'tok en+with/chars=and%signs';
  repo.createSession({ userId: user.id, tokenHash: hashCode(rawToken), expiresAt: NOW + QUARTER_HOUR_MS });
  const server = await boot(createMiddlewareApp({ repo, config: createConfig() }));
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(rawToken) });
  assert.equal(response.status, 200);
  assert.equal(response.body.userId, user.id);
});

test('requireSession hashes the token before lookup and never exposes the raw token', async () => {
  const fixture = createAuthFixture();
  const captured = [];
  const spyRepo = {
    isMemoryAdapter: true,
    findSession(input) {
      captured.push({ method: 'findSession', input });
      return fixture.repo.findSession(input);
    },
    findUserById(id) {
      captured.push({ method: 'findUserById', id });
      return fixture.repo.findUserById(id);
    },
  };
  const middleware = requireSession(spyRepo, { clock: () => NOW });
  const req = { headers: { cookie: `monos_cloud_session=${encodeURIComponent(fixture.sessionToken)}` } };
  const next = createNextSpy();
  await middleware(req, createMockRes(), next);
  assert.deepEqual(next.calls, [[]]);
  assert.equal(captured[0].method, 'findSession');
  assert.equal(captured[0].input.tokenHash, hashCode(fixture.sessionToken));
  assert.equal(captured[0].input.now, NOW);
  assert.equal(captured[1].method, 'findUserById');
  assert.equal(captured[1].id, fixture.user.id);
  // The raw token never crosses the repository boundary or an error path.
  assert.ok(!JSON.stringify(captured).includes(fixture.sessionToken));
  assert.ok(!JSON.stringify(next.calls).includes(fixture.sessionToken));
});

test('requireSession awaits asynchronous repository adapters', async (t) => {
  const fixture = createAuthFixture();
  const asyncRepo = {
    isMemoryAdapter: true,
    findSession: async (input) => fixture.repo.findSession(input),
    findUserById: async (id) => fixture.repo.findUserById(id),
  };
  const app = express();
  app.get('/test/session', requireSession(asyncRepo, { clock: () => NOW }), (req, res) =>
    res.json({ userId: req.auth.user.id }),
  );
  app.use(errorHandler);
  const server = await boot(app);
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(fixture.sessionToken) });
  assert.equal(response.status, 200);
  assert.equal(response.body.userId, fixture.user.id);
});

test('requireSession forwards repository errors to next exactly once', async () => {
  const failure = new Error('database unavailable');
  const req = { headers: { cookie: 'monos_cloud_session=some-token' } };

  const findSessionFailure = requireSession(
    {
      isMemoryAdapter: true,
      async findSession() {
        throw failure;
      },
      async findUserById() {
        throw new Error('must not be called');
      },
    },
    { clock: () => NOW },
  );
  const nextA = createNextSpy();
  await findSessionFailure(req, createMockRes(), nextA);
  assert.equal(nextA.calls.length, 1);
  assert.equal(nextA.calls[0][0], failure);

  const findUserFailure = requireSession(
    {
      isMemoryAdapter: true,
      async findSession() {
        return { userId: 'u1', tokenHash: 'h', expiresAt: NOW + 1000 };
      },
      async findUserById() {
        throw failure;
      },
    },
    { clock: () => NOW },
  );
  const nextB = createNextSpy();
  await findUserFailure(req, createMockRes(), nextB);
  assert.equal(nextB.calls.length, 1);
  assert.equal(nextB.calls[0][0], failure);

  // The unauthorized path also calls next exactly once, with the CloudError.
  const unknownToken = requireSession(
    { isMemoryAdapter: true, async findSession() { return null; } },
    { clock: () => NOW },
  );
  const nextC = createNextSpy();
  await unknownToken(req, createMockRes(), nextC);
  assert.equal(nextC.calls.length, 1);
  assert.ok(isCloudError(401, 'unauthorized')(nextC.calls[0][0]));
});

test('requireSession fails closed on a malformed clock result against an expired session', async (t) => {
  // An expired session plus a NaN/string clock used to make expiresAt <= now
  // false, attaching req.auth and answering 200. No malformed clock may yield
  // 200 or attach auth; each fails closed with a server error instead.
  for (const clock of [() => NaN, () => 'now', () => Infinity]) {
    const repo = createMemoryAuthRepository();
    const user = repo.createUser({ email: 'user@example.com', passwordHash: 'x', role: 'member', verifiedAt: NOW });
    const sessionToken = randomBytes(32).toString('base64url');
    repo.createSession({ userId: user.id, tokenHash: hashCode(sessionToken), expiresAt: NOW - 1000 });
    const app = express();
    app.get('/test/session', requireSession(repo, { clock }), (req, res) =>
      res.json({ ok: true, authAttached: Boolean(req.auth), userId: req.auth?.user?.id ?? null }),
    );
    app.use(errorHandler);
    const server = await boot(app);
    t.after(() => server.stop());
    const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(sessionToken) });
    assert.notEqual(response.status, 200, `clock returning ${String(clock())} must not yield 200`);
    assert.equal(response.status, 500);
    assert.equal(response.body.code, 'invalid_session_clock');
  }
});

test('requireSession never attaches req.auth when the clock result is malformed', async () => {
  for (const clock of [() => NaN, () => 'now', () => Infinity, () => undefined]) {
    const repo = createMemoryAuthRepository();
    const user = repo.createUser({ email: 'user@example.com', passwordHash: 'x', role: 'member', verifiedAt: NOW });
    const sessionToken = randomBytes(32).toString('base64url');
    // Expired session: without clock validation, expiresAt <= NaN is false and
    // the session would be accepted and auth attached.
    repo.createSession({ userId: user.id, tokenHash: hashCode(sessionToken), expiresAt: NOW - 1000 });
    const middleware = requireSession(repo, { clock });
    const req = { headers: { cookie: `monos_cloud_session=${encodeURIComponent(sessionToken)}` } };
    const next = createNextSpy();
    await middleware(req, createMockRes(), next);
    assert.equal(req.auth, undefined, `clock returning ${String(clock())} must not attach req.auth`);
    assert.equal(next.calls.length, 1);
    assert.ok(isCloudError(500, 'invalid_session_clock')(next.calls[0][0]));
  }
});

// --- requireVerified / requireOwner ---

test('requireVerified and requireOwner fail closed with 401 when the auth context is incomplete', () => {
  const incomplete = [
    undefined,
    null,
    {},
    { session: null, user: { id: 'u', role: 'owner', verifiedAt: NOW } },
    { session: { userId: 'u' }, user: null },
    { session: { userId: 'u' } },
    { user: { id: 'u', role: 'owner', verifiedAt: NOW } },
  ];
  for (const auth of incomplete) {
    for (const guard of [requireVerified(), requireOwner()]) {
      const next = createNextSpy();
      guard({ auth }, createMockRes(), next);
      assert.equal(next.calls.length, 1);
      assert.ok(
        isCloudError(401, 'unauthorized')(next.calls[0][0]),
        `expected 401 unauthorized for auth ${JSON.stringify(auth)}`,
      );
    }
  }
});

test('requireVerified rejects null or invalid verifiedAt with 403 email_not_verified', () => {
  const guard = requireVerified();
  for (const verifiedAt of [null, undefined, 'yes', NaN, 1.5, {}, [], true]) {
    const next = createNextSpy();
    guard({ auth: { session: { userId: 'u' }, user: { id: 'u', verifiedAt } } }, createMockRes(), next);
    assert.equal(next.calls.length, 1);
    assert.ok(
      isCloudError(403, 'email_not_verified')(next.calls[0][0]),
      `expected 403 email_not_verified for verifiedAt ${String(verifiedAt)}`,
    );
  }
});

test('requireVerified passes an integer verifiedAt', () => {
  const next = createNextSpy();
  requireVerified()(
    { auth: { session: { userId: 'u' }, user: { id: 'u', verifiedAt: NOW } } },
    createMockRes(),
    next,
  );
  assert.deepEqual(next.calls, [[]]);
});

test('requireOwner rejects any role other than exact owner with 403 owner_required', () => {
  for (const role of ['member', 'Owner', 'OWNER', 'admin', '', null, undefined, 42]) {
    const next = createNextSpy();
    requireOwner()({ auth: { session: { userId: 'u' }, user: { id: 'u', role } } }, createMockRes(), next);
    assert.equal(next.calls.length, 1);
    assert.ok(isCloudError(403, 'owner_required')(next.calls[0][0]), `expected 403 for role ${String(role)}`);
  }
});

test('requireOwner passes the exact owner role', () => {
  const next = createNextSpy();
  requireOwner()({ auth: { session: { userId: 'u' }, user: { id: 'u', role: 'owner' } } }, createMockRes(), next);
  assert.deepEqual(next.calls, [[]]);
});

test('requireVerified fails closed with 401 over HTTP when req.auth is missing', async (t) => {
  const server = await boot(createMiddlewareApp({ repo: createMemoryAuthRepository(), config: createConfig() }));
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/verified-alone');
  assert.equal(response.status, 401);
  assert.equal(response.body.code, 'unauthorized');
});

test('requireOwner fails closed with 401 over HTTP when req.auth is missing', async (t) => {
  const server = await boot(createMiddlewareApp({ repo: createMemoryAuthRepository(), config: createConfig() }));
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/owner-alone');
  assert.equal(response.status, 401);
  assert.equal(response.body.code, 'unauthorized');
});

test('requireVerified rejects an unverified user with 403 and passes a verified one', async (t) => {
  const unverified = createAuthFixture({ verifiedAt: null });
  const deniedServer = await boot(createMiddlewareApp({ repo: unverified.repo, config: createConfig() }));
  t.after(() => deniedServer.stop());
  const denied = await deniedServer.call('GET', '/test/verified', {
    headers: sessionCookieHeader(unverified.sessionToken),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'email_not_verified');

  const verified = createAuthFixture({ verifiedAt: NOW });
  const allowedServer = await boot(createMiddlewareApp({ repo: verified.repo, config: createConfig() }));
  t.after(() => allowedServer.stop());
  const allowed = await allowedServer.call('GET', '/test/verified', {
    headers: sessionCookieHeader(verified.sessionToken),
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.userId, verified.user.id);
});

test('requireOwner rejects a non-owner with 403 and passes an owner', async (t) => {
  const member = createAuthFixture({ role: 'member' });
  const deniedServer = await boot(createMiddlewareApp({ repo: member.repo, config: createConfig() }));
  t.after(() => deniedServer.stop());
  const denied = await deniedServer.call('GET', '/test/owner', {
    headers: sessionCookieHeader(member.sessionToken),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'owner_required');

  const owner = createAuthFixture({ role: 'owner' });
  const allowedServer = await boot(createMiddlewareApp({ repo: owner.repo, config: createConfig() }));
  t.after(() => allowedServer.stop());
  const allowed = await allowedServer.call('GET', '/test/owner', {
    headers: sessionCookieHeader(owner.sessionToken),
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.userId, owner.user.id);
});

// --- rateLimit ---

test('rateLimit refuses an invalid composition with a server CloudError', () => {
  const store = createMemoryRateLimitStore();
  const valid = { windowMs: 60000, max: 5, clock: () => NOW, store };

  for (const windowMs of [0, -1, 1.5, NaN, Infinity, '60000', undefined, null]) {
    assert.throws(
      () => rateLimit({ ...valid, windowMs }),
      isCloudError(500, 'invalid_rate_limit_config'),
      `expected windowMs ${String(windowMs)} to be refused`,
    );
  }
  for (const max of [0, -1, 2.5, NaN, '5', undefined, null]) {
    assert.throws(
      () => rateLimit({ ...valid, max }),
      isCloudError(500, 'invalid_rate_limit_config'),
      `expected max ${String(max)} to be refused`,
    );
  }
  for (const clock of ['now', null, 42, {}]) {
    assert.throws(
      () => rateLimit({ ...valid, clock }),
      isCloudError(500, 'invalid_rate_limit_config'),
      `expected clock ${String(clock)} to be refused`,
    );
  }
  const badStores = [
    undefined,
    null,
    {},
    { hit: 'no' },
    { hit() {} },
    { hit() {}, isMemoryAdapter: 'yes' },
    { hit() {}, isMemoryAdapter: 1 },
    { isMemoryAdapter: true },
  ];
  for (const badStore of badStores) {
    assert.throws(
      () => rateLimit({ ...valid, store: badStore }),
      isCloudError(500, 'invalid_adapter_contract'),
      `expected store ${JSON.stringify(badStore)} to be refused`,
    );
  }
  assert.throws(() => rateLimit(), isCloudError(500, 'invalid_rate_limit_config'));
  assert.throws(() => rateLimit(null), isCloudError(500, 'invalid_rate_limit_config'));

  // Valid compositions are accepted, including a two-argument store and an
  // omitted clock (which defaults to Date.now()).
  assert.doesNotThrow(() => rateLimit(valid));
  assert.doesNotThrow(() => rateLimit({ windowMs: 60000, max: 5, store }));
  assert.doesNotThrow(() =>
    rateLimit({
      ...valid,
      store: {
        isMemoryAdapter: false,
        hit(key, now) {
          return { count: 1, resetAt: now + 1000 };
        },
      },
    }),
  );
});

test('rateLimit derives the bucket key from IP, method, and pathname without the query', async () => {
  const hits = [];
  const store = {
    isMemoryAdapter: false,
    hit(...args) {
      hits.push(args);
      return { count: 1, resetAt: args[1] + 1000 };
    },
  };
  const middleware = rateLimit({ windowMs: 60000, max: 5, clock: () => NOW, store });
  const cases = [
    {
      req: { ip: '1.2.3.4', method: 'POST', originalUrl: '/api/cloud/auth/login?email=a%40b.c', headers: {} },
      expected: ['1.2.3.4', 'POST', '/api/cloud/auth/login'],
    },
    {
      req: { method: 'GET', originalUrl: '/x?y=1', socket: { remoteAddress: '10.0.0.1' }, headers: {} },
      expected: ['10.0.0.1', 'GET', '/x'],
    },
    { req: { method: 'GET', originalUrl: '/x', headers: {} }, expected: ['unknown', 'GET', '/x'] },
    {
      req: { ip: '1.2.3.4', method: 'GET', url: '/fallback?z=2', socket: { remoteAddress: '10.0.0.1' }, headers: {} },
      expected: ['1.2.3.4', 'GET', '/fallback'],
    },
  ];
  for (const { req, expected } of cases) {
    hits.length = 0;
    const next = createNextSpy();
    await middleware(req, createMockRes(), next);
    assert.deepEqual(next.calls, [[]]);
    assert.equal(hits.length, 1);
    assert.deepEqual(JSON.parse(hits[0][0]), expected);
  }
});

test('rateLimit canonicalizes case and trailing slashes only in the key pathname', async () => {
  const hits = [];
  const store = {
    isMemoryAdapter: false,
    hit(...args) {
      hits.push(args);
      return { count: 1, resetAt: args[1] + 1000 };
    },
  };
  const middleware = rateLimit({ windowMs: 60000, max: 5, clock: () => NOW, store });
  const requests = [
    { method: 'POST', originalUrl: '/api/cloud/auth/login?email=a%40b.c' },
    { method: 'POST', originalUrl: '/api/cloud/auth/LOGIN/?email=a%40b.c' },
    { method: 'POST', originalUrl: '/api/cloud/auth/login///?email=a%40b.c' },
    { method: 'GET', originalUrl: '/api/cloud/auth/LOGIN/' },
    { method: 'POST', originalUrl: '/api/cloud/auth/logout/' },
    { method: 'POST', originalUrl: '/api/cloud/auth/%6Cogin/' },
    { method: 'POST', originalUrl: '/' },
    { method: 'POST', originalUrl: '///?x=1' },
  ];

  for (const req of requests) {
    const next = createNextSpy();
    await middleware({ ip: '1.2.3.4', headers: {}, ...req }, createMockRes(), next);
    assert.deepEqual(next.calls, [[]]);
  }

  const keys = hits.map(([key]) => JSON.parse(key));
  const loginKey = ['1.2.3.4', 'POST', '/api/cloud/auth/login'];
  assert.deepEqual(keys, [
    loginKey,
    loginKey,
    loginKey,
    ['1.2.3.4', 'GET', '/api/cloud/auth/login'],
    ['1.2.3.4', 'POST', '/api/cloud/auth/logout'],
    ['1.2.3.4', 'POST', '/api/cloud/auth/%6cogin'],
    ['1.2.3.4', 'POST', '/'],
    ['1.2.3.4', 'POST', '/'],
  ]);
  assert.notDeepEqual(keys[3], keys[0], 'methods must remain distinct');
  assert.notDeepEqual(keys[4], keys[0], 'distinct canonical paths must remain distinct');
  assert.notDeepEqual(keys[5], keys[0], 'percent-encoding must not be decoded into the literal route');
});

test('rateLimit always supplies windowMs as the third store argument', async () => {
  const hits = [];
  const store = {
    isMemoryAdapter: false,
    hit(...args) {
      hits.push(args);
      return { count: 1, resetAt: args[1] + 1000 };
    },
  };
  const middleware = rateLimit({ windowMs: 60000, max: 5, clock: () => NOW, store });
  const next = createNextSpy();
  await middleware({ ip: '1.2.3.4', method: 'GET', originalUrl: '/x', headers: {} }, createMockRes(), next);
  assert.deepEqual(next.calls, [[]]);
  assert.equal(hits[0].length, 3);
  assert.equal(hits[0][1], NOW);
  assert.equal(hits[0][2], 60000);
});

test('rateLimit derives Retry-After from resetAt in whole seconds with a minimum of 1', async () => {
  const cases = [
    { resetAt: NOW + 61500, expected: '62' },
    { resetAt: NOW + 60000, expected: '60' },
    { resetAt: NOW - 5000, expected: '1' },
  ];
  for (const { resetAt, expected } of cases) {
    const store = { isMemoryAdapter: false, hit: (key, now) => ({ count: 99, resetAt }) };
    const middleware = rateLimit({ windowMs: 60000, max: 5, clock: () => NOW, store });
    const res = createMockRes();
    const next = createNextSpy();
    await middleware({ ip: '1.2.3.4', method: 'GET', originalUrl: '/x', headers: {} }, res, next);
    assert.equal(res.headers['retry-after'], expected, `expected Retry-After ${expected} for resetAt ${resetAt}`);
    assert.equal(next.calls.length, 1);
    assert.ok(isCloudError(429, 'too_many_requests')(next.calls[0][0]));
  }
});

test('rateLimit allows the first max hits and rejects hit max+1 with 429 and Retry-After', async (t) => {
  const server = await bootRateLimitedApp(t, {
    store: createMemoryRateLimitStore(),
    windowMs: QUARTER_HOUR_MS,
    max: 5,
    clock: () => NOW,
  });
  for (let i = 1; i <= 5; i++) {
    const response = await server.call('POST', '/test/limited');
    assert.equal(response.status, 200, `hit ${i} should pass`);
  }
  const rejected = await server.call('POST', '/test/limited');
  assert.equal(rejected.status, 429);
  assert.equal(rejected.body.code, 'too_many_requests');
  assert.equal(typeof rejected.body.detail, 'string');
  assert.equal(rejected.headers.get('retry-after'), '900');
});

test('rateLimit opens a new window exactly at resetAt', async (t) => {
  let now = NOW;
  const server = await bootRateLimitedApp(t, {
    store: createMemoryRateLimitStore(),
    windowMs: 60000,
    max: 2,
    clock: () => now,
  });
  assert.equal((await server.call('POST', '/test/limited')).status, 200);
  assert.equal((await server.call('POST', '/test/limited')).status, 200);
  assert.equal((await server.call('POST', '/test/limited')).status, 429);
  now = NOW + 59999;
  assert.equal((await server.call('POST', '/test/limited')).status, 429);
  now = NOW + 60000; // exactly resetAt
  assert.equal((await server.call('POST', '/test/limited')).status, 200);
});

test('rateLimit shares one bucket across query strings', async (t) => {
  const server = await bootRateLimitedApp(t, {
    store: createMemoryRateLimitStore(),
    windowMs: 60000,
    max: 2,
    clock: () => NOW,
  });
  assert.equal((await server.call('POST', '/test/limited?a=1')).status, 200);
  assert.equal((await server.call('POST', '/test/limited?a=2')).status, 200);
  assert.equal((await server.call('POST', '/test/limited?a=3')).status, 429);
});

test('rateLimit separates buckets by method and pathname', async (t) => {
  const server = await bootRateLimitedApp(t, {
    store: createMemoryRateLimitStore(),
    windowMs: 60000,
    max: 1,
    clock: () => NOW,
  });
  assert.equal((await server.call('POST', '/test/limited')).status, 200);
  assert.equal((await server.call('POST', '/test/limited')).status, 429);
  assert.equal((await server.call('GET', '/test/limited')).status, 200);
  assert.equal((await server.call('POST', '/test/other')).status, 200);
});

test('rateLimit does not read X-Forwarded-For directly', async (t) => {
  const server = await bootRateLimitedApp(t, {
    store: createMemoryRateLimitStore(),
    windowMs: 60000,
    max: 2,
    clock: () => NOW,
  });
  const withForwardedFor = (ip) => ({ headers: { 'x-forwarded-for': ip } });
  assert.equal((await server.call('POST', '/test/limited', withForwardedFor('1.1.1.1'))).status, 200);
  assert.equal((await server.call('POST', '/test/limited', withForwardedFor('2.2.2.2'))).status, 200);
  assert.equal((await server.call('POST', '/test/limited', withForwardedFor('3.3.3.3'))).status, 429);
});

test('rateLimit fails closed when the store throws or rejects', async (t) => {
  const hits = [
    () => {
      throw new Error('store down');
    },
    async () => {
      throw new Error('store down');
    },
  ];
  for (const hit of hits) {
    const server = await bootRateLimitedApp(t, {
      store: { isMemoryAdapter: false, hit },
      windowMs: 60000,
      max: 5,
      clock: () => NOW,
    });
    const response = await server.call('POST', '/test/limited');
    assert.equal(response.status, 500);
    assert.equal(response.body.code, 'internal_error');
  }
});

test('rateLimit fails closed on malformed store results', async (t) => {
  const malformed = [
    null,
    undefined,
    {},
    { count: 'x', resetAt: NOW + 1000 },
    { count: 1 },
    { count: 1.5, resetAt: NOW + 1000 },
    { count: -1, resetAt: NOW + 1000 },
    { count: 0, resetAt: NOW + 1000 },
    { count: 1, resetAt: NaN },
    { count: NaN, resetAt: NOW + 1000 },
  ];
  for (const result of malformed) {
    const server = await bootRateLimitedApp(t, {
      store: { isMemoryAdapter: false, hit: () => result },
      windowMs: 60000,
      max: 5,
      clock: () => NOW,
    });
    const response = await server.call('POST', '/test/limited');
    assert.equal(response.status, 500, `expected fail-closed for ${JSON.stringify(result)}`);
    assert.equal(response.body.code, 'invalid_rate_limit_result');
  }
});

test('rateLimit rejects a count:0 store result instead of failing open', async (t) => {
  // A hit-recording hit() must return count >= 1 after recording. A store
  // reporting count 0 (or a pre-increment adapter bug) must never silently
  // disable brute-force protection: every request fails closed, none is allowed.
  const server = await bootRateLimitedApp(t, {
    store: { isMemoryAdapter: false, hit: (key, now) => ({ count: 0, resetAt: now + 60000 }) },
    windowMs: 60000,
    max: 5,
    clock: () => NOW,
  });
  for (let i = 1; i <= 8; i++) {
    const response = await server.call('POST', '/test/limited');
    assert.equal(response.status, 500, `request ${i} must fail closed, never be allowed`);
    assert.equal(response.body.code, 'invalid_rate_limit_result');
  }
});

test('rateLimit fails closed on a malformed clock result', async (t) => {
  for (const clock of [() => NaN, () => 'now', () => undefined, () => Infinity]) {
    const server = await bootRateLimitedApp(t, {
      store: createMemoryRateLimitStore(),
      windowMs: 60000,
      max: 5,
      clock,
    });
    const response = await server.call('POST', '/test/limited');
    assert.equal(response.status, 500);
    assert.equal(response.body.code, 'invalid_rate_limit_clock');
  }
});

test('rateLimit calls next exactly once when the store fails', async () => {
  const failure = new Error('store down');
  const middleware = rateLimit({
    windowMs: 60000,
    max: 5,
    clock: () => NOW,
    store: {
      isMemoryAdapter: false,
      hit: async () => {
        throw failure;
      },
    },
  });
  const next = createNextSpy();
  await middleware({ ip: '1.2.3.4', method: 'GET', originalUrl: '/x', headers: {} }, createMockRes(), next);
  assert.equal(next.calls.length, 1);
  assert.equal(next.calls[0][0], failure);
});

test('rateLimit remains compatible with a two-argument store', async (t) => {
  const server = await bootRateLimitedApp(t, {
    store: {
      isMemoryAdapter: false,
      hit(key, now) {
        return { count: 1, resetAt: now + 1000 };
      },
    },
    windowMs: 60000,
    max: 5,
    clock: () => NOW,
  });
  const response = await server.call('POST', '/test/limited');
  assert.equal(response.status, 200);
});

// --- sessionCookie / clearSessionCookie ---

test('sessionCookie returns a host-only cookie with the required attributes', () => {
  const cookie = sessionCookie({
    token: 'abc123',
    expiresAt: Date.UTC(2030, 0, 1),
    secure: false,
    isProduction: false,
  });
  assert.equal(
    cookie,
    'monos_cloud_session=abc123; Path=/; HttpOnly; SameSite=Lax; Expires=Tue, 01 Jan 2030 00:00:00 GMT',
  );
  assert.ok(!cookie.includes('Domain'));
  assert.ok(!cookie.includes('Secure'));
});

test('sessionCookie encodes the token value', () => {
  const token = 'a b+c/d=e';
  const cookie = sessionCookie({ token, expiresAt: 0, secure: false, isProduction: false });
  assert.equal(
    cookie,
    'monos_cloud_session=a%20b%2Bc%2Fd%3De; Path=/; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  );
  assert.ok(!cookie.includes(token));
});

test('sessionCookie adds Secure only when secure is true', () => {
  const base = { token: 'abc123', expiresAt: Date.UTC(2030, 0, 1), isProduction: false };
  assert.ok(sessionCookie({ ...base, secure: true }).endsWith('; Secure'));
  assert.ok(!sessionCookie({ ...base, secure: false }).includes('Secure'));
});

test('sessionCookie requires valid explicit inputs', () => {
  const valid = { token: 'abc123', expiresAt: Date.UTC(2030, 0, 1), secure: false, isProduction: false };
  const invalidCases = [
    { ...valid, token: '' },
    { ...valid, token: undefined },
    { ...valid, token: null },
    { ...valid, token: 42 },
    { ...valid, expiresAt: 1.5 },
    { ...valid, expiresAt: NaN },
    { ...valid, expiresAt: 'soon' },
    { ...valid, expiresAt: undefined },
    { ...valid, expiresAt: null },
    { ...valid, secure: undefined },
    { ...valid, secure: 'yes' },
    { ...valid, secure: 0 },
    { ...valid, secure: null },
    { ...valid, isProduction: undefined },
    { ...valid, isProduction: 'false' },
    { ...valid, isProduction: 0 },
    { ...valid, isProduction: null },
  ];
  for (const input of invalidCases) {
    assert.throws(
      () => sessionCookie(input),
      isCloudError(500, 'invalid_session_cookie'),
      `expected refusal for ${JSON.stringify(input)}`,
    );
  }
  assert.throws(() => sessionCookie(), isCloudError(500, 'invalid_session_cookie'));
  assert.throws(() => sessionCookie(null), isCloudError(500, 'invalid_session_cookie'));
});

test('sessionCookie refuses a non-Secure cookie in production', () => {
  const base = { token: 'abc123', expiresAt: Date.UTC(2030, 0, 1), isProduction: true };
  assert.throws(() => sessionCookie({ ...base, secure: false }), isCloudError(500, 'insecure_production_cookie'));
  assert.ok(sessionCookie({ ...base, secure: true }).endsWith('; Secure'));
});

test('clearSessionCookie returns an empty host-only cookie that expires immediately', () => {
  const cookie = clearSessionCookie({ secure: false, isProduction: false });
  assert.equal(
    cookie,
    'monos_cloud_session=; Path=/; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0',
  );
  assert.ok(!cookie.includes('Domain'));
  assert.ok(!cookie.includes('Secure'));
});

test('clearSessionCookie adds Secure only when requested', () => {
  assert.ok(clearSessionCookie({ secure: true, isProduction: false }).endsWith('; Secure'));
});

test('clearSessionCookie requires explicit flags and refuses non-Secure in production', () => {
  const invalidCases = [
    { secure: undefined, isProduction: false },
    { secure: 'yes', isProduction: false },
    { secure: false, isProduction: undefined },
    { secure: false, isProduction: 'true' },
    { secure: false },
  ];
  for (const input of invalidCases) {
    assert.throws(
      () => clearSessionCookie(input),
      isCloudError(500, 'invalid_session_cookie'),
      `expected refusal for ${JSON.stringify(input)}`,
    );
  }
  assert.throws(() => clearSessionCookie(), isCloudError(500, 'invalid_session_cookie'));
  assert.throws(() => clearSessionCookie(null), isCloudError(500, 'invalid_session_cookie'));
  assert.throws(
    () => clearSessionCookie({ secure: false, isProduction: true }),
    isCloudError(500, 'insecure_production_cookie'),
  );
  assert.ok(clearSessionCookie({ secure: true, isProduction: true }).endsWith('; Secure'));
});

// --- I-1: request-target canonicalization (absolute-form / fragment / malformed) ---

test('rateLimit keys origin-form and absolute-form targets for the same resource identically', async () => {
  const hits = [];
  const store = {
    isMemoryAdapter: false,
    hit(...args) {
      hits.push(args);
      return { count: 1, resetAt: args[1] + 1000 };
    },
  };
  const middleware = rateLimit({ windowMs: 60000, max: 5, clock: () => NOW, store });
  const targets = [
    '/api/cloud/auth/login',
    '/api/cloud/auth/login?email=a%40b.c',
    '/api/cloud/auth/login#frag',
    'http://attacker.invalid:1234/api/cloud/auth/login',
    'http://evil.example.com/api/cloud/auth/login?x=1',
    'http://attacker.invalid:1234/api/cloud/auth/login#frag',
    'https://proxy.internal/api/cloud/auth/login',
    'HTTP://UPPER.example.com/api/cloud/auth/login',
  ];
  for (const originalUrl of targets) {
    hits.length = 0;
    const next = createNextSpy();
    await middleware({ ip: '1.2.3.4', method: 'POST', originalUrl, headers: {} }, createMockRes(), next);
    assert.deepEqual(next.calls, [[]], `expected ${originalUrl} to pass the limiter`);
    assert.equal(hits.length, 1);
    assert.deepEqual(
      JSON.parse(hits[0][0]),
      ['1.2.3.4', 'POST', '/api/cloud/auth/login'],
      `expected one shared canonical key for ${originalUrl}`,
    );
  }
});

test('rateLimit absolute-form preserves percent-encoding, case, and trailing-slash canonicalization', async () => {
  const hits = [];
  const store = {
    isMemoryAdapter: false,
    hit(...args) {
      hits.push(args);
      return { count: 1, resetAt: args[1] + 1000 };
    },
  };
  const middleware = rateLimit({ windowMs: 60000, max: 5, clock: () => NOW, store });
  const cases = [
    { originalUrl: 'http://h/api/cloud/auth/LOGIN/', expected: '/api/cloud/auth/login' },
    { originalUrl: 'http://h/api/cloud/auth/%6Cogin/', expected: '/api/cloud/auth/%6cogin' },
    { originalUrl: 'http://h/', expected: '/' },
    { originalUrl: 'http://h', expected: '/' },
    { originalUrl: 'http://h?x=1', expected: '/' },
    // Dot segments are NOT normalized (Express routes them literally), so the
    // key keeps them literal too rather than collapsing onto another route.
    { originalUrl: 'http://h/api/cloud/auth/../auth/login', expected: '/api/cloud/auth/../auth/login' },
    { originalUrl: '/api/cloud/auth/../auth/login', expected: '/api/cloud/auth/../auth/login' },
  ];
  for (const { originalUrl, expected } of cases) {
    hits.length = 0;
    const next = createNextSpy();
    await middleware({ ip: '1.2.3.4', method: 'POST', originalUrl, headers: {} }, createMockRes(), next);
    assert.deepEqual(next.calls, [[]], `expected ${originalUrl} to pass`);
    assert.deepEqual(JSON.parse(hits[0][0]), ['1.2.3.4', 'POST', expected], `key for ${originalUrl}`);
  }
});

test('rateLimit fails closed on malformed or unsupported request targets', async () => {
  const store = { isMemoryAdapter: false, hit: () => ({ count: 1, resetAt: NOW + 1000 }) };
  const middleware = rateLimit({ windowMs: 60000, max: 5, clock: () => NOW, store });
  const malformed = [
    '',
    '*',
    'localhost:3000',
    'example.com:8080',
    'ftp://host/api/cloud/auth/login',
    'http:///path',
    '://bad',
    'http://',
  ];
  for (const originalUrl of malformed) {
    const next = createNextSpy();
    await middleware({ ip: '1.2.3.4', method: 'POST', originalUrl, headers: {} }, createMockRes(), next);
    assert.equal(next.calls.length, 1, `expected exactly one next call for ${JSON.stringify(originalUrl)}`);
    assert.ok(
      isCloudError(400, 'invalid_request_target')(next.calls[0][0]),
      `expected ${JSON.stringify(originalUrl)} to fail closed with invalid_request_target`,
    );
    // The fixed error never echoes the submitted target (skip the empty target,
    // which every string trivially "includes").
    if (originalUrl.length > 0) {
      assert.ok(!String(next.calls[0][0].detail).includes(originalUrl));
    }
  }
});

// --- I-4: requireSession validates the user shape before attaching auth ---

test('requireSession fails closed with invalid_user_record for a malformed user record and never attaches auth', async () => {
  const malformedUsers = [
    (u) => ({ ...u, id: 42 }),
    (u) => ({ ...u, email: null }),
    (u) => ({ ...u, role: undefined }),
    (u) => ({ ...u, verifiedAt: 'yes' }),
    (u) => ({ ...u, verifiedAt: NaN }),
    (u) => ({ ...u, verifiedAt: 1.5 }),
    (u) => ({ ...u, verifiedAt: undefined }),
  ];
  for (const mutate of malformedUsers) {
    const fixture = createAuthFixture();
    const malformedRepo = {
      isMemoryAdapter: true,
      findSession: (input) => fixture.repo.findSession(input),
      findUserById: async (id) => {
        const found = await fixture.repo.findUserById(id);
        return found ? mutate(found) : null;
      },
    };
    const middleware = requireSession(malformedRepo, { clock: () => NOW });
    const req = { headers: { cookie: `monos_cloud_session=${encodeURIComponent(fixture.sessionToken)}` } };
    const next = createNextSpy();
    await middleware(req, createMockRes(), next);
    assert.equal(req.auth, undefined, 'a malformed user record must never attach req.auth');
    assert.equal(next.calls.length, 1);
    assert.ok(
      isCloudError(500, 'invalid_user_record')(next.calls[0][0]),
      `expected invalid_user_record, got ${next.calls[0][0]}`,
    );
    // The fixed error never echoes the record or any secret field.
    assert.ok(!JSON.stringify(next.calls[0][0]).includes('passwordHash'));
  }
});

test('requireSession fails closed over HTTP with invalid_user_record for a malformed adapter user', async (t) => {
  const fixture = createAuthFixture();
  const malformedRepo = {
    isMemoryAdapter: true,
    findSession: (input) => fixture.repo.findSession(input),
    findUserById: async (id) => {
      const found = await fixture.repo.findUserById(id);
      return found ? { ...found, verifiedAt: NaN } : null;
    },
  };
  const app = express();
  app.get('/test/session', requireSession(malformedRepo, { clock: () => NOW }), (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  const server = await boot(app);
  t.after(() => server.stop());
  const response = await server.call('GET', '/test/session', { headers: sessionCookieHeader(fixture.sessionToken) });
  assert.equal(response.status, 500);
  assert.equal(response.body.code, 'invalid_user_record');
  assert.ok(!JSON.stringify(response.body).includes('NaN'));
});

// --- I-5: tightened safe-integer clock contract in the middleware ---

test('requireSession and rateLimit reject fractional and negative clocks (safe-integer contract)', async () => {
  for (const clock of [() => 1.5, () => -1, () => Number.MAX_SAFE_INTEGER + 1]) {
    // requireSession
    const fixture = createAuthFixture();
    const sessionMiddleware = requireSession(fixture.repo, { clock });
    const req = { headers: { cookie: `monos_cloud_session=${encodeURIComponent(fixture.sessionToken)}` } };
    const nextSession = createNextSpy();
    await sessionMiddleware(req, createMockRes(), nextSession);
    assert.equal(req.auth, undefined);
    assert.ok(isCloudError(500, 'invalid_session_clock')(nextSession.calls[0][0]), `session clock ${clock()}`);

    // rateLimit
    const limitMiddleware = rateLimit({ windowMs: 60000, max: 5, clock, store: createMemoryRateLimitStore() });
    const nextLimit = createNextSpy();
    await limitMiddleware({ ip: '1.2.3.4', method: 'GET', originalUrl: '/x', headers: {} }, createMockRes(), nextLimit);
    assert.ok(isCloudError(500, 'invalid_rate_limit_clock')(nextLimit.calls[0][0]), `rate-limit clock ${clock()}`);
  }
});

test('sessionCookie refuses a non-safe-integer or invalid-date expiry', () => {
  const base = { token: 'abc123', secure: false, isProduction: false };
  for (const expiresAt of [1.5, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 'soon']) {
    assert.throws(
      () => sessionCookie({ ...base, expiresAt }),
      isCloudError(500, 'invalid_session_cookie'),
      `expected expiresAt ${String(expiresAt)} to be refused`,
    );
  }
  assert.doesNotThrow(() => sessionCookie({ ...base, expiresAt: 0 }));
  assert.doesNotThrow(() => sessionCookie({ ...base, expiresAt: NOW }));
});

// --- createApp wiring ---

test('createApp exposes the validated explicit rate-limit store as app.locals.rateLimitStore', () => {
  const config = createConfig();
  const rateLimitStore = createMemoryRateLimitStore();
  const app = createApp({
    repo: createMemoryAuthRepository(),
    mailer: createOutboxMailer(),
    rateLimitStore,
    vaultRepo: { isMemoryAdapter: true },
    noteObjects: { isMemoryAdapter: true },
    config,
  });
  assert.equal(app.locals.rateLimitStore, rateLimitStore);

  // A marked fake with the real hit contract is exposed by identity too: no
  // default store is instantiated behind the composition root's back, while
  // eager Task 7 limiter construction still receives its required hit method.
  const markerOnly = { ...createMemoryRateLimitStore(), isMemoryAdapter: true };
  const markerApp = createApp({
    repo: { isMemoryAdapter: true },
    mailer: { isMemoryAdapter: true },
    rateLimitStore: markerOnly,
    vaultRepo: { isMemoryAdapter: true },
    noteObjects: { isMemoryAdapter: true },
    config,
  });
  assert.equal(markerApp.locals.rateLimitStore, markerOnly);
});
