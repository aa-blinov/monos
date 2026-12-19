import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadConfig, SESSION_TTL_MS } from '../config.js';
import { CloudError } from '../errors.js';
import { bootTestServer } from '../../support/test-server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { hashCode } from './codes.js';
import { hashPassword } from './password.js';

const NOW = 1_800_000_000_000;
const ORIGIN = 'http://localhost:5173';
const PRODUCTION_ORIGIN = 'https://cloud.example.com';
const BOOTSTRAP_TOKEN = 'test-bootstrap-token';
const VALID_PASSWORD = 'correct-horse-battery-staple';
const NEW_PASSWORD = 'new-correct-horse-battery-staple';
const AUTH_PREFIX = '/api/cloud/auth';
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

// One real hash keeps the HTTP tests focused on transport behavior rather than
// repeatedly paying the Argon2id setup cost. Bootstrap and recovery still use
// the real service and therefore exercise their own hashing paths.
const PASSWORD_HASH = await hashPassword(VALID_PASSWORD);

async function createFixture(t, { production = false } = {}) {
  const memoryRepo = createMemoryAuthRepository();
  const memoryMailer = createOutboxMailer();
  const memoryRateLimitStore = createMemoryRateLimitStore();
  // Production cookie wiring needs a loaded production config. These explicit
  // non-memory test doubles isolate that wiring; the real memory-adapter
  // refusal assertions remain in app.test.js and repository tests.
  const repo = production ? { ...memoryRepo, isMemoryAdapter: false } : memoryRepo;
  const mailer = production ? { ...memoryMailer, isMemoryAdapter: false } : memoryMailer;
  const rateLimitStore = production
    ? { ...memoryRateLimitStore, isMemoryAdapter: false }
    : memoryRateLimitStore;
  const origin = production ? PRODUCTION_ORIGIN : ORIGIN;
  const config = loadConfig({
    NODE_ENV: production ? 'production' : 'test',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  let now = NOW;
  const clock = () => now;
  const server = await bootTestServer({ repo, mailer, rateLimitStore, config, clock });
  t.after(() => server.stop());

  return {
    repo,
    mailer,
    rateLimitStore,
    config,
    server,
    origin,
    clock,
    setNow(value) {
      now = value;
    },
  };
}

function request(fixture, method, path, { body, headers = {}, origin = true } = {}) {
  return fixture.server.call(method, `${AUTH_PREFIX}${path}`, {
    body,
    headers: { ...(origin ? { origin: fixture.origin } : {}), ...headers },
  });
}

function cookieHeader(sessionToken) {
  return { cookie: `monos_cloud_session=${encodeURIComponent(sessionToken)}` };
}

function readSessionToken(setCookie) {
  assert.equal(typeof setCookie, 'string');
  const match = setCookie.match(/monos_cloud_session=([^;]+)/);
  assert.ok(match, `expected a session cookie in ${setCookie}`);
  return decodeURIComponent(match[1]);
}

async function addUser(fixture, { email = 'member@example.com', role = 'member', verifiedAt = NOW } = {}) {
  return fixture.repo.createUser({
    email,
    passwordHash: PASSWORD_HASH,
    role,
    verifiedAt,
  });
}

async function addSession(fixture, user, { token = randomBytes(32).toString('base64url'), expiresAt } = {}) {
  const sessionToken = token;
  const sessionExpiresAt = expiresAt ?? fixture.clock() + SESSION_TTL_MS;
  await fixture.repo.createSession({
    userId: user.id,
    tokenHash: hashCode(sessionToken),
    expiresAt: sessionExpiresAt,
  });
  return { sessionToken, expiresAt: sessionExpiresAt };
}

function assertPublicUser(body, user) {
  assert.deepEqual(Object.keys(body), ['user']);
  assert.deepEqual(Object.keys(body.user).sort(), ['email', 'id', 'role', 'verifiedAt']);
  assert.deepEqual(body.user, {
    id: user.id,
    email: user.email,
    role: user.role,
    verifiedAt: user.verifiedAt,
  });
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes('passwordHash'));
  assert.ok(!serialized.includes('sessionToken'));
  assert.ok(!serialized.includes('tokenHash'));
  assert.ok(!serialized.includes(user.passwordHash));
}

function assertSessionCookie(setCookie, { secure = false, expiresAt } = {}) {
  assert.equal(typeof setCookie, 'string');
  assert.ok(setCookie.startsWith('monos_cloud_session='));
  assert.ok(setCookie.includes('; Path=/'));
  assert.ok(setCookie.includes('; HttpOnly'));
  assert.ok(setCookie.includes('; SameSite=Lax'));
  assert.ok(!setCookie.includes('; Domain='));
  assert.equal(setCookie.includes('; Secure'), secure);
  if (expiresAt !== undefined) {
    assert.ok(setCookie.includes(`; Expires=${new Date(expiresAt).toUTCString()}`));
  }
}

function assertClearedCookie(setCookie, { secure = false } = {}) {
  assert.equal(typeof setCookie, 'string');
  assert.ok(setCookie.startsWith('monos_cloud_session=;'));
  assert.ok(setCookie.includes('; Path=/'));
  assert.ok(setCookie.includes('; HttpOnly'));
  assert.ok(setCookie.includes('; SameSite=Lax'));
  assert.ok(setCookie.includes('; Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
  assert.ok(setCookie.includes('; Max-Age=0'));
  assert.ok(!setCookie.includes('; Domain='));
  assert.equal(setCookie.includes('; Secure'), secure);
}

function assertInvalidRequest(response) {
  assert.equal(response.status, 400);
  assert.deepEqual(response.body, { detail: 'Invalid request body', code: 'invalid_request' });
}

function assertNoContent(response) {
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
}

function assertGenericNoContent(response) {
  assertNoContent(response);
  assert.equal(response.headers.get('set-cookie'), null);
}

test('bootstrap returns only the public DTO and creates a usable session cookie', async (t) => {
  const fixture = await createFixture(t);
  const response = await request(fixture, 'POST', '/bootstrap', {
    body: {
      bootstrapToken: BOOTSTRAP_TOKEN,
      email: '  Owner@Example.COM ',
      password: VALID_PASSWORD,
    },
  });

  assert.equal(response.status, 201);
  const user = await fixture.repo.findUserByEmail('owner@example.com');
  assertPublicUser(response.body, user);
  const setCookie = response.headers.get('set-cookie');
  assertSessionCookie(setCookie, { expiresAt: NOW + SESSION_TTL_MS });
  const sessionToken = readSessionToken(setCookie);
  assert.ok(!JSON.stringify(response.body).includes(sessionToken));

  const me = await request(fixture, 'GET', '/me', {
    headers: cookieHeader(sessionToken),
    origin: false,
  });
  assert.equal(me.status, 200);
  assertPublicUser(me.body, user);
});

test('bootstrap leaves email format and password policy to the domain service', async (t) => {
  const fixture = await createFixture(t);
  const invalidEmail = await request(fixture, 'POST', '/bootstrap', {
    body: { bootstrapToken: BOOTSTRAP_TOKEN, email: 'not-an-email', password: VALID_PASSWORD },
  });
  assert.equal(invalidEmail.status, 400);
  assert.equal(invalidEmail.body.code, 'invalid_email');

  const weakPassword = await request(fixture, 'POST', '/bootstrap', {
    body: { bootstrapToken: BOOTSTRAP_TOKEN, email: 'owner@example.com', password: 'short' },
  });
  assert.equal(weakPassword.status, 400);
  assert.equal(weakPassword.body.code, 'weak_password');
  assert.equal(await fixture.repo.countOwners(), 0);
});

test('invitations require a verified owner session and use that authenticated actor', async (t) => {
  const fixture = await createFixture(t);
  const owner = await addUser(fixture, { email: 'owner@example.com', role: 'owner' });
  const ownerSession = await addSession(fixture, owner);
  const unverifiedOwner = await addUser(fixture, {
    email: 'unverified-owner@example.com',
    role: 'owner',
    verifiedAt: null,
  });
  const unverifiedSession = await addSession(fixture, unverifiedOwner);
  const member = await addUser(fixture, { email: 'member@example.com' });
  const memberSession = await addSession(fixture, member);

  const success = await request(fixture, 'POST', '/invitations', {
    headers: cookieHeader(ownerSession.sessionToken),
    body: { email: 'invitee@example.com' },
  });
  assertGenericNoContent(success);
  assert.equal(fixture.mailer.messages.length, 1);
  assert.equal(fixture.mailer.messages[0].purpose, 'invite');
  assert.equal(fixture.mailer.messages[0].email, 'invitee@example.com');

  const unverified = await request(fixture, 'POST', '/invitations', {
    headers: cookieHeader(unverifiedSession.sessionToken),
    body: { email: 'other@example.com' },
  });
  assert.equal(unverified.status, 403);
  assert.equal(unverified.body.code, 'email_not_verified');

  const nonOwner = await request(fixture, 'POST', '/invitations', {
    headers: cookieHeader(memberSession.sessionToken),
    body: { email: 'other@example.com' },
  });
  assert.equal(nonOwner.status, 403);
  assert.equal(nonOwner.body.code, 'owner_required');

  const anonymous = await request(fixture, 'POST', '/invitations', {
    body: { email: 'other@example.com' },
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.code, 'unauthorized');
});

test('accept-invite is sessionless and verify-email creates the first session', async (t) => {
  const fixture = await createFixture(t);
  const inviteCode = 'raw-invite-code';
  await fixture.repo.createCode({
    purpose: 'invite',
    email: 'member@example.com',
    userId: null,
    codeHash: hashCode(inviteCode),
    expiresAt: NOW + 1000,
  });

  const accepted = await request(fixture, 'POST', '/accept-invite', {
    body: { code: inviteCode, password: VALID_PASSWORD },
  });
  assertGenericNoContent(accepted);
  const member = await fixture.repo.findUserByEmail('member@example.com');
  assert.equal(member.verifiedAt, null);
  const verificationMessage = fixture.mailer.messages.find((message) => message.purpose === 'verification');
  assert.ok(verificationMessage);

  const verified = await request(fixture, 'POST', '/verify-email', {
    body: { code: verificationMessage.code },
  });
  assert.equal(verified.status, 200);
  const verifiedUser = await fixture.repo.findUserById(member.id);
  assertPublicUser(verified.body, verifiedUser);
  assert.ok(!JSON.stringify(verified.body).includes(verificationMessage.code));
  const setCookie = verified.headers.get('set-cookie');
  assertSessionCookie(setCookie, { expiresAt: NOW + SESSION_TTL_MS });
  const sessionToken = readSessionToken(setCookie);
  assert.ok(!JSON.stringify(verified.body).includes(sessionToken));

  const me = await request(fixture, 'GET', '/me', {
    headers: cookieHeader(sessionToken),
    origin: false,
  });
  assert.equal(me.status, 200);
  assertPublicUser(me.body, verifiedUser);
});

test('recovery confirmation returns 204 without a session and revokes the old session', async (t) => {
  const fixture = await createFixture(t);
  const user = await addUser(fixture);
  const session = await addSession(fixture, user);
  const requested = await request(fixture, 'POST', '/recovery/request', {
    body: { email: user.email },
  });
  assertGenericNoContent(requested);
  const message = fixture.mailer.messages.find((entry) => entry.purpose === 'recovery');
  assert.ok(message);

  const confirmed = await request(fixture, 'POST', '/recovery/confirm', {
    body: { code: message.code, password: NEW_PASSWORD },
  });
  assertGenericNoContent(confirmed);
  assert.ok(!JSON.stringify(confirmed.body).includes(message.code));
  assert.equal(await fixture.repo.findSession({ tokenHash: hashCode(session.sessionToken), now: NOW }), null);

  const login = await request(fixture, 'POST', '/login', {
    body: { email: user.email, password: NEW_PASSWORD },
  });
  assert.equal(login.status, 200);
  const updatedUser = await fixture.repo.findUserById(user.id);
  assertPublicUser(login.body, updatedUser);
});

test('login returns a fresh cookie session and logout revokes only the authenticated token hash', async (t) => {
  const fixture = await createFixture(t);
  const user = await addUser(fixture);
  const firstLogin = await request(fixture, 'POST', '/login', {
    body: { email: user.email, password: VALID_PASSWORD },
  });
  assert.equal(firstLogin.status, 200);
  assertPublicUser(firstLogin.body, user);
  const firstCookie = firstLogin.headers.get('set-cookie');
  assertSessionCookie(firstCookie, { expiresAt: NOW + SESSION_TTL_MS });
  const firstToken = readSessionToken(firstCookie);
  assert.ok(!JSON.stringify(firstLogin.body).includes(firstToken));

  const secondLogin = await request(fixture, 'POST', '/login', {
    body: { email: user.email, password: VALID_PASSWORD },
  });
  assert.equal(secondLogin.status, 200);
  const secondToken = readSessionToken(secondLogin.headers.get('set-cookie'));
  assert.notEqual(firstToken, secondToken);

  let findSessionCalls = 0;
  let revokeSessionCalls = 0;
  const originalFindSession = fixture.repo.findSession;
  const originalRevokeSession = fixture.repo.revokeSession;
  fixture.repo.findSession = (input) => {
    findSessionCalls += 1;
    return originalFindSession(input);
  };
  fixture.repo.revokeSession = (tokenHash) => {
    revokeSessionCalls += 1;
    assert.equal(tokenHash, hashCode(firstToken));
    return originalRevokeSession(tokenHash);
  };

  const logout = await request(fixture, 'POST', '/logout', {
    headers: cookieHeader(firstToken),
  });
  assertNoContent(logout);
  assertClearedCookie(logout.headers.get('set-cookie'));
  assert.equal(findSessionCalls, 1, 'logout must not validate the raw cookie a second time through service.logout');
  assert.equal(revokeSessionCalls, 1);
  assert.equal(await fixture.repo.findSession({ tokenHash: hashCode(firstToken), now: NOW }), null);
  assert.ok(await fixture.repo.findSession({ tokenHash: hashCode(secondToken), now: NOW }));

  const oldMe = await request(fixture, 'GET', '/me', {
    headers: cookieHeader(firstToken),
    origin: false,
  });
  assert.equal(oldMe.status, 401);
  const newMe = await request(fixture, 'GET', '/me', {
    headers: cookieHeader(secondToken),
    origin: false,
  });
  assert.equal(newMe.status, 200);
});

test('logout clears the cookie on session and Origin errors without changing JSON errors', async (t) => {
  const fixture = await createFixture(t);
  const user = await addUser(fixture);
  const validSession = await addSession(fixture, user);
  const expiredToken = 'expired-session-token';
  await fixture.repo.createSession({
    userId: user.id,
    tokenHash: hashCode(expiredToken),
    expiresAt: NOW - 1,
  });

  const missing = await request(fixture, 'POST', '/logout');
  assert.equal(missing.status, 401);
  assert.deepEqual(missing.body, { detail: 'Authentication required', code: 'unauthorized' });
  assertClearedCookie(missing.headers.get('set-cookie'));

  const expired = await request(fixture, 'POST', '/logout', {
    headers: cookieHeader(expiredToken),
  });
  assert.equal(expired.status, 401);
  assert.deepEqual(expired.body, { detail: 'Authentication required', code: 'unauthorized' });
  assertClearedCookie(expired.headers.get('set-cookie'));

  const foreign = await request(fixture, 'POST', '/logout', {
    headers: { ...cookieHeader(validSession.sessionToken), origin: 'https://evil.example.com' },
  });
  assert.equal(foreign.status, 403);
  assert.deepEqual(foreign.body, { detail: 'Origin is not allowed', code: 'origin' });
  assertClearedCookie(foreign.headers.get('set-cookie'));
  assert.ok(await fixture.repo.findSession({ tokenHash: hashCode(validSession.sessionToken), now: NOW }));

  const noOrigin = await request(fixture, 'POST', '/logout', {
    headers: cookieHeader(validSession.sessionToken),
    origin: false,
  });
  assert.equal(noOrigin.status, 403);
  assert.deepEqual(noOrigin.body, { detail: 'Origin is not allowed', code: 'origin' });
  assertClearedCookie(noOrigin.headers.get('set-cookie'));
});

test('logout also clears the cookie when its handler returns 401 or 403', async (t) => {
  for (const status of [401, 403]) {
    const fixture = await createFixture(t);
    const user = await addUser(fixture);
    const session = await addSession(fixture, user);
    const detail = status === 401 ? 'Authentication required' : 'Owner role required';
    const code = status === 401 ? 'unauthorized' : 'owner_required';
    fixture.repo.revokeSession = () => {
      throw new CloudError(status, code, detail);
    };

    const response = await request(fixture, 'POST', '/logout', {
      headers: cookieHeader(session.sessionToken),
    });
    assert.equal(response.status, status);
    assert.deepEqual(response.body, { detail, code });
    assertClearedCookie(response.headers.get('set-cookie'));
  }
});

test('me needs a session but neither Origin nor a rate-limit bucket', async (t) => {
  const fixture = await createFixture(t);
  const user = await addUser(fixture);
  const session = await addSession(fixture, user);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await request(fixture, 'GET', '/me', {
      headers: cookieHeader(session.sessionToken),
      origin: false,
    });
    assert.equal(response.status, 200);
    assertPublicUser(response.body, user);
    assert.equal(response.headers.get('retry-after'), null);
  }

  const anonymous = await request(fixture, 'GET', '/me', { origin: false });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.code, 'unauthorized');
});

test('verification and recovery requests stay generic for known, unknown, malformed, and schema-invalid email input', async (t) => {
  for (const path of ['/verification/request', '/recovery/request']) {
    const fixture = await createFixture(t);
    const user = await addUser(fixture, {
      verifiedAt: path === '/verification/request' ? null : NOW,
    });
    const bodies = [
      { email: user.email },
      { email: 'unknown@example.com' },
      { email: 'not-an-email' },
      { email: 42 },
      { email: 'unknown@example.com', unknownKey: true },
    ];
    for (const body of bodies) {
      const response = await request(fixture, 'POST', path, { body });
      assertGenericNoContent(response);
    }
    assert.equal(fixture.mailer.messages.length, 1, `${path} should mail only the known address`);
  }
});

test('verification and recovery requests also hide missing and array bodies behind 204', async (t) => {
  // Primitive null is rejected earlier by express.json's existing strict
  // body-parser mode; that separate invalid_json behavior is covered below.
  for (const path of ['/verification/request', '/recovery/request']) {
    for (const body of [undefined, {}, []]) {
      const fixture = await createFixture(t);
      const response = await request(fixture, 'POST', path, { body });
      assertGenericNoContent(response);
      assert.equal(fixture.mailer.messages.length, 0);
    }
  }
});

test('login schema failures use the same generic 401 invalid_credentials response as service failures', async (t) => {
  const bodies = [
    undefined,
    {},
    { email: 42, password: VALID_PASSWORD },
    { email: 'member@example.com', password: 42 },
    { email: 'member@example.com', password: VALID_PASSWORD, unknownKey: true },
    { email: 'not-an-email', password: VALID_PASSWORD },
  ];
  for (const body of bodies) {
    const fixture = await createFixture(t);
    const response = await request(fixture, 'POST', '/login', { body });
    assert.equal(response.status, 401);
    assert.deepEqual(response.body, { detail: 'Invalid email or password', code: 'invalid_credentials' });
    assert.equal(response.headers.get('set-cookie'), null);
  }
});

test('strict structural failures on other body routes use fixed 400 invalid_request responses', async (t) => {
  const definitions = [
    {
      path: '/bootstrap',
      valid: { bootstrapToken: BOOTSTRAP_TOKEN, email: 'owner@example.com', password: VALID_PASSWORD },
      wrongType: { bootstrapToken: 42, email: 'owner@example.com', password: VALID_PASSWORD },
      missing: { email: 'owner@example.com', password: VALID_PASSWORD },
    },
    {
      path: '/invitations',
      valid: { email: 'invitee@example.com' },
      wrongType: { email: 42 },
      missing: {},
      session: true,
    },
    {
      path: '/accept-invite',
      valid: { code: 'invite-code', password: VALID_PASSWORD },
      wrongType: { code: 42, password: VALID_PASSWORD },
      missing: { code: 'invite-code' },
    },
    {
      path: '/verify-email',
      valid: { code: 'verification-code' },
      wrongType: { code: 42 },
      missing: {},
    },
    {
      path: '/recovery/confirm',
      valid: { code: 'recovery-code', password: NEW_PASSWORD },
      wrongType: { code: 42, password: NEW_PASSWORD },
      missing: { code: 'recovery-code' },
    },
  ];

  for (const definition of definitions) {
    const fixture = await createFixture(t);
    let headers = {};
    if (definition.session) {
      const owner = await addUser(fixture, { email: 'owner@example.com', role: 'owner' });
      const session = await addSession(fixture, owner);
      headers = cookieHeader(session.sessionToken);
    }
    const bodies = [
      definition.wrongType,
      definition.missing,
      { ...definition.valid, unknownKey: true },
    ];
    for (const body of bodies) {
      const response = await request(fixture, 'POST', definition.path, { headers, body });
      assertInvalidRequest(response);
    }
  }
});

test('every listed POST requires an exact allowed Origin before body or service work', async (t) => {
  const publicPaths = [
    '/bootstrap',
    '/accept-invite',
    '/verify-email',
    '/verification/request',
    '/login',
    '/recovery/request',
    '/recovery/confirm',
  ];
  const fixture = await createFixture(t);
  for (const path of publicPaths) {
    const response = await request(fixture, 'POST', path, { body: {}, origin: false });
    assert.equal(response.status, 403, path);
    assert.deepEqual(response.body, { detail: 'Origin is not allowed', code: 'origin' });
  }

  const owner = await addUser(fixture, { email: 'owner@example.com', role: 'owner' });
  const session = await addSession(fixture, owner);
  for (const path of ['/invitations', '/logout']) {
    const response = await request(fixture, 'POST', path, {
      headers: cookieHeader(session.sessionToken),
      body: path === '/invitations' ? { email: 'invitee@example.com' } : undefined,
      origin: false,
    });
    assert.equal(response.status, 403, path);
    assert.deepEqual(response.body, { detail: 'Origin is not allowed', code: 'origin' });
  }
});

test('limited routes allow five hits and the sixth gets 429 while me and logout stay unlimited', async (t) => {
  const fixture = await createFixture(t);
  const user = await addUser(fixture);
  const session = await addSession(fixture, user);

  const statuses = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await request(fixture, 'POST', '/verification/request', {
      body: { email: 'unknown@example.com' },
    });
    statuses.push(response.status);
    if (attempt === 5) {
      assert.equal(response.body.code, 'too_many_requests');
      assert.ok(Number(response.headers.get('retry-after')) >= 1);
    }
  }
  assert.deepEqual(statuses, [204, 204, 204, 204, 204, 429]);

  const otherRoute = await request(fixture, 'POST', '/recovery/request', {
    body: { email: 'unknown@example.com' },
  });
  assertGenericNoContent(otherRoute);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await request(fixture, 'GET', '/me', {
      headers: cookieHeader(session.sessionToken),
      origin: false,
    });
    assert.equal(response.status, 200);
  }

  const logoutStatuses = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await request(fixture, 'POST', '/logout', {
      headers: cookieHeader(session.sessionToken),
    });
    logoutStatuses.push(response.status);
    assert.notEqual(response.status, 429);
  }
  assert.deepEqual(logoutStatuses, [204, 401, 401, 401, 401, 401]);
});

test('login exhaustion shares one canonical bucket with case and trailing-slash variants', async (t) => {
  const fixture = await createFixture(t);
  const body = { email: 'unknown@example.com', password: VALID_PASSWORD };

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await request(fixture, 'POST', '/login', { body });
    assert.equal(response.status, 401, `canonical login attempt ${attempt}`);
    assert.equal(response.body.code, 'invalid_credentials');
  }

  const uppercase = await request(fixture, 'POST', '/LOGIN', { body });
  const trailingSlash = await request(fixture, 'POST', '/login/', { body });
  assert.deepEqual([uppercase.status, trailingSlash.status], [429, 429]);
  for (const response of [uppercase, trailingSlash]) {
    assert.equal(response.body.code, 'too_many_requests');
    assert.ok(Number(response.headers.get('retry-after')) >= 1);
  }

  // Canonicalizing only the key must not change Express route matching or the
  // fixed-window reset: the same uppercase URL reaches login after reset.
  fixture.setNow(NOW + RATE_LIMIT_WINDOW_MS);
  const afterReset = await request(fixture, 'POST', '/LOGIN', { body });
  assert.equal(afterReset.status, 401);
  assert.equal(afterReset.body.code, 'invalid_credentials');
});

test('recovery confirmation also shares its canonical bucket across URL spellings', async (t) => {
  const fixture = await createFixture(t);
  const body = { code: 'unknown-recovery-code', password: NEW_PASSWORD };

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await request(fixture, 'POST', '/recovery/confirm', { body });
    assert.equal(response.status, 400, `canonical recovery attempt ${attempt}`);
    assert.equal(response.body.code, 'invalid_code');
  }

  const uppercase = await request(fixture, 'POST', '/RECOVERY/CONFIRM', { body });
  const trailingSlash = await request(fixture, 'POST', '/recovery/confirm/', { body });
  assert.deepEqual([uppercase.status, trailingSlash.status], [429, 429]);
  for (const response of [uppercase, trailingSlash]) {
    assert.equal(response.body.code, 'too_many_requests');
    assert.ok(Number(response.headers.get('retry-after')) >= 1);
  }
});

test('one injected clock drives the service, session guard, and every limiter', async (t) => {
  const fixture = await createFixture(t);
  const hits = [];
  const originalHit = fixture.rateLimitStore.hit;
  fixture.rateLimitStore.hit = (key, now, windowMs) => {
    hits.push({ key, now, windowMs });
    return originalHit(key, now, windowMs);
  };
  const bootstrapNow = NOW + 5000;
  fixture.setNow(bootstrapNow);

  const bootstrap = await request(fixture, 'POST', '/bootstrap', {
    body: { bootstrapToken: BOOTSTRAP_TOKEN, email: 'owner@example.com', password: VALID_PASSWORD },
  });
  assert.equal(bootstrap.status, 201);
  assert.equal(bootstrap.body.user.verifiedAt, bootstrapNow);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].now, bootstrapNow);
  assert.equal(hits[0].windowMs, RATE_LIMIT_WINDOW_MS);
  const cookie = bootstrap.headers.get('set-cookie');
  const expiresAt = bootstrapNow + SESSION_TTL_MS;
  assertSessionCookie(cookie, { expiresAt });
  const sessionToken = readSessionToken(cookie);

  fixture.setNow(expiresAt);
  const expired = await request(fixture, 'GET', '/me', {
    headers: cookieHeader(sessionToken),
    origin: false,
  });
  assert.equal(expired.status, 401);
  assert.equal(expired.body.code, 'unauthorized');
});

test('production composition passes Secure and isProduction to both cookie helpers', async (t) => {
  const fixture = await createFixture(t, { production: true });
  const user = await addUser(fixture);
  const login = await request(fixture, 'POST', '/login', {
    body: { email: user.email, password: VALID_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assertSessionCookie(cookie, { secure: true, expiresAt: NOW + SESSION_TTL_MS });
  const sessionToken = readSessionToken(cookie);

  const logout = await request(fixture, 'POST', '/logout', {
    headers: cookieHeader(sessionToken),
  });
  assert.equal(logout.status, 204);
  assertClearedCookie(logout.headers.get('set-cookie'), { secure: true });
});

test('malformed JSON and strict primitive bodies remain body-parser 400 invalid_json responses', async (t) => {
  const fixture = await createFixture(t);
  for (const body of ['{not valid json', 'null']) {
    const response = await fetch(`${fixture.server.base}${AUTH_PREFIX}/verification/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: fixture.origin },
      body,
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      detail: 'Request body must be valid JSON',
      code: 'invalid_json',
    });
  }
});
