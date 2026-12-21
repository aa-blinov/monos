import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CloudError } from '../src/errors.js';
import { loadConfig } from '../src/config.js';
import { bootTestServer } from './test-server.js';
import { createMemoryAuthRepository } from './memory-auth-repository.js';
import { createMemoryVaultRepository } from './memory-vault-repository.js';
import { createMemoryNoteObjectStore } from './memory-note-object-store.js';
import { createMemoryRateLimitStore } from './memory-rate-limit-store.js';
import { createOutboxMailer } from './outbox-mailer.js';
import { startDevOutboxServer } from './dev-outbox-server.js';

// The support-only development outbox HTTP server. It exists so a developer (and
// the Cloud browser acceptance run) can read invite/verification/recovery codes
// without those codes ever appearing in API responses or logs. These tests pin
// its whole security boundary: loopback-only bind with no host option, messages
// only from the explicit composed outbox instance, exactly two read routes with
// no mutation surface, an idempotent stop that releases the port and keep-alive
// sockets, no import/mount from the production composition, and codes that never
// leak into normal API responses or logs.

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = 'http://localhost:5174';
const BOOTSTRAP_TOKEN = 'unit-test-bootstrap-token';

function hasCode(code) {
  return (err) => err instanceof CloudError && err.code === code;
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.listen(0, '127.0.0.1', resolve);
    probe.once('error', reject);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function assertPortClosed(port) {
  await assert.rejects(
    new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', reject);
    }),
    /ECONNREFUSED/,
    `port ${port} must refuse connections`,
  );
}

async function getJson(base, path) {
  const response = await fetch(`${base}${path}`);
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, body: text ? JSON.parse(text) : null };
}

test('binds only the loopback address and exposes no host option', async () => {
  const mailer = createOutboxMailer();
  const handle = await startDevOutboxServer({ mailer, port: 0 });
  try {
    assert.equal(handle.server.address().address, '127.0.0.1');
    assert.match(handle.base, /^http:\/\/127\.0\.0\.1:\d+$/);
  } finally {
    await handle.stop();
  }
  // There is deliberately no host option: passing one changes nothing, so a
  // development outbox cannot be exposed to the network by configuration.
  const withHost = await startDevOutboxServer({ mailer, port: 0, host: '0.0.0.0' });
  try {
    assert.equal(withHost.server.address().address, '127.0.0.1');
  } finally {
    await withHost.stop();
  }
});

test('refuses anything that is not the explicit development outbox instance, before any listener', async () => {
  const port = await freePort();
  const refused = [
    undefined,
    null,
    {},
    { isMemoryAdapter: false, messages: [] },
    { isMemoryAdapter: true },
    { messages: [] },
    { isMemoryAdapter: 'true', messages: [] },
    { isMemoryAdapter: true, messages: 'not-an-array' },
  ];
  for (const mailer of refused) {
    await assert.rejects(startDevOutboxServer({ mailer, port }), hasCode('invalid_outbox_mailer'));
  }
  await assertPortClosed(port);
});

test('serves only GET /health and GET /messages, reading only its explicit instance', async () => {
  const mailerA = createOutboxMailer();
  const mailerB = createOutboxMailer();
  mailerA.sendInvite({ email: 'a@example.test', code: 'code-a-invite' });
  mailerA.sendVerification({ email: 'a@example.test', code: 'code-a-verify' });
  mailerB.sendRecovery({ email: 'b@example.test', code: 'code-b-recovery' });

  const handle = await startDevOutboxServer({ mailer: mailerA, port: 0 });
  try {
    const health = await getJson(handle.base, '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { status: 'ok' });
    assert.match(health.headers.get('cache-control') ?? '', /no-store/);

    // Only this instance's messages: mailer B's recovery code never appears.
    const all = await getJson(handle.base, '/messages');
    assert.equal(all.status, 200);
    assert.deepEqual(
      all.body.messages.map((m) => m.code).sort(),
      ['code-a-invite', 'code-a-verify'],
    );
    assert.match(all.headers.get('cache-control') ?? '', /no-store/);

    // The snapshot is a copy: mutating the answer cannot touch the instance.
    all.body.messages[0].code = 'mutated';
    const again = await getJson(handle.base, '/messages');
    assert.deepEqual(
      again.body.messages.map((m) => m.code).sort(),
      ['code-a-invite', 'code-a-verify'],
    );

    // Optional exact filters, and only those two keys.
    const byPurpose = await getJson(handle.base, '/messages?purpose=invite');
    assert.deepEqual(byPurpose.body.messages.map((m) => m.code), ['code-a-invite']);
    const byEmail = await getJson(handle.base, '/messages?email=a%40example.test');
    assert.equal(byEmail.body.messages.length, 2);
    const byBoth = await getJson(handle.base, '/messages?purpose=verification&email=a%40example.test');
    assert.deepEqual(byBoth.body.messages.map((m) => m.code), ['code-a-verify']);
    const byMiss = await getJson(handle.base, '/messages?purpose=invite&email=nobody%40example.test');
    assert.deepEqual(byMiss.body.messages, []);

    const unknownKey = await getJson(handle.base, '/messages?format=csv');
    assert.equal(unknownKey.status, 400);
    assert.deepEqual(unknownKey.body, { detail: 'Invalid request query', code: 'invalid_request' });
    const duplicateKey = await getJson(handle.base, '/messages?purpose=invite&purpose=verification');
    assert.equal(duplicateKey.status, 400);
    assert.equal(duplicateKey.body.code, 'invalid_request');

    // No mutation routes and no other listeners: every other method and path
    // is the same fixed 404, so the surface cannot grow by accident.
    for (const [method, path] of [
      ['POST', '/messages'],
      ['PUT', '/messages'],
      ['DELETE', '/messages'],
      ['POST', '/reset'],
      ['GET', '/'],
      ['GET', '/messages/'],
      ['GET', '/health/'],
      ['GET', '/api/cloud/auth/me'],
    ]) {
      const response = await fetch(`${handle.base}${path}`, { method });
      const body = await response.json();
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.deepEqual(body, { detail: 'Not found', code: 'not_found' }, `${method} ${path}`);
    }
  } finally {
    await handle.stop();
  }

  // A second server over the other instance sees only that instance.
  const other = await startDevOutboxServer({ mailer: mailerB, port: 0 });
  try {
    const response = await getJson(other.base, '/messages');
    assert.deepEqual(response.body.messages.map((m) => m.code), ['code-b-recovery']);
  } finally {
    await other.stop();
  }
});

test('stop() is idempotent and releases the port and keep-alive connections', async () => {
  const mailer = createOutboxMailer();
  const port = await freePort();
  const handle = await startDevOutboxServer({ mailer, port });
  // A keep-alive fetch leaves a socket open; stop() must still release everything.
  const response = await fetch(`${handle.base}/health`);
  await response.text();
  await handle.stop();
  await handle.stop();
  await assertPortClosed(port);
  // The port is genuinely free: a fresh listener binds it immediately.
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.listen(port, '127.0.0.1', resolve);
    probe.once('error', reject);
  });
  await new Promise((resolve) => probe.close(resolve));
});

test('is never imported or mounted by the production CLI, createApp, or the route modules', () => {
  const sources = [
    'src/server.js',
    'src/app.js',
    'src/config.js',
    'src/errors.js',
    'src/auth/routes.js',
    'src/auth/service.js',
    'src/auth/middleware.js',
    'src/vault/routes.js',
    'src/vault/service.js',
    'src/vault/presenter.js',
  ];
  for (const relative of sources) {
    const text = readFileSync(`${packageRoot}${relative}`, 'utf8');
    assert.ok(!text.includes('dev-outbox-server'), `${relative} must not reference the dev outbox server`);
  }
  const pkg = JSON.parse(readFileSync(`${packageRoot}package.json`, 'utf8'));
  assert.equal(pkg.scripts.start, 'node src/server.js', 'the production CLI entry is unchanged');
});

test('invite/verification/recovery/session codes never appear in normal API responses or logs', async () => {
  const mailer = createOutboxMailer();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: ORIGIN,
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  const app = await bootTestServer({
    repo: createMemoryAuthRepository(),
    mailer,
    rateLimitStore: createMemoryRateLimitStore(),
    vaultRepo: createMemoryVaultRepository(),
    noteObjects: createMemoryNoteObjectStore(),
    config,
  });

  // Capture every log line the composition emits during the flow.
  const logs = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  for (const key of ['log', 'error', 'warn']) {
    console[key] = (...args) => logs.push(args.map(String).join(' '));
  }

  const apiBodies = [];
  const call = async (method, path, { body, cookie, origin = true } = {}) => {
    const response = await app.call(method, path, {
      body,
      headers: {
        ...(origin ? { origin: ORIGIN } : {}),
        ...(cookie ? { cookie } : {}),
      },
    });
    apiBodies.push(JSON.stringify(response.body));
    return response;
  };
  const sessionCookieOf = (response) => {
    const setCookie = response.headers.get('set-cookie') ?? '';
    const match = setCookie.match(/monos_cloud_session=([^;]*)/);
    assert.ok(match, 'a session cookie is set');
    return `monos_cloud_session=${match[1]}`;
  };

  try {
    const bootstrap = await call('POST', '/api/cloud/auth/bootstrap', {
      body: { bootstrapToken: BOOTSTRAP_TOKEN, email: 'owner@example.test', password: 'owner-password-123' },
      origin: true,
    });
    assert.equal(bootstrap.status, 201);
    const ownerCookie = sessionCookieOf(bootstrap);
    const ownerToken = ownerCookie.split('=')[1];

    const invite = await call('POST', '/api/cloud/auth/invitations', {
      body: { email: 'member@example.test' },
      cookie: ownerCookie,
    });
    assert.equal(invite.status, 204);
    const inviteCode = mailer.messages.find((m) => m.purpose === 'invite')?.code;
    assert.ok(inviteCode, 'the outbox recorded the invite code');

    const accept = await call('POST', '/api/cloud/auth/accept-invite', {
      body: { code: inviteCode, password: 'member-password-123' },
    });
    assert.equal(accept.status, 204);
    const verificationCode = mailer.messages.find((m) => m.purpose === 'verification')?.code;
    assert.ok(verificationCode, 'the outbox recorded the verification code');

    const verify = await call('POST', '/api/cloud/auth/verify-email', { body: { code: verificationCode } });
    assert.equal(verify.status, 200);
    const memberCookie = sessionCookieOf(verify);
    const memberToken = memberCookie.split('=')[1];

    const login = await call('POST', '/api/cloud/auth/login', {
      body: { email: 'member@example.test', password: 'member-password-123' },
    });
    assert.equal(login.status, 200);
    const loginCookie = sessionCookieOf(login);
    const loginToken = loginCookie.split('=')[1];

    assert.equal((await call('GET', '/api/cloud/auth/me', { cookie: memberCookie, origin: false })).status, 200);
    assert.equal((await call('GET', '/api/cloud/vault', { cookie: memberCookie, origin: false })).status, 200);
    const created = await call('POST', '/api/cloud/notes', {
      body: { path: 'Note.md', content: '# Hello\n' },
      cookie: memberCookie,
    });
    assert.equal(created.status, 201);
    const noteId = created.body.note.id;
    assert.equal((await call('GET', '/api/cloud/notes', { cookie: memberCookie, origin: false })).status, 200);
    assert.equal((await call('GET', `/api/cloud/notes/${noteId}`, { cookie: memberCookie, origin: false })).status, 200);
    assert.equal(
      (
        await call('PUT', `/api/cloud/notes/${noteId}`, {
          body: { content: '# Hello again\n', baseVersion: created.body.note.version },
          cookie: memberCookie,
        })
      ).status,
      200,
    );

    assert.equal(
      (await call('POST', '/api/cloud/auth/recovery/request', { body: { email: 'member@example.test' } })).status,
      204,
    );
    const recoveryCode = mailer.messages.find((m) => m.purpose === 'recovery')?.code;
    assert.ok(recoveryCode, 'the outbox recorded the recovery code');
    assert.equal(
      (
        await call('POST', '/api/cloud/auth/recovery/confirm', {
          body: { code: recoveryCode, password: 'member-password-456' },
        })
      ).status,
      204,
    );

    // The explicit outbox HTTP surface is the one place the codes do appear.
    const outbox = await startDevOutboxServer({ mailer, port: 0 });
    try {
      const exposed = await getJson(outbox.base, '/messages');
      assert.ok(exposed.text.includes(inviteCode), 'the outbox surface exposes the codes on purpose');
      const health = await getJson(outbox.base, '/health');
      assert.deepEqual(health.body, { status: 'ok' });
      // The outbox surface itself never echoes the bootstrap token or session tokens.
      for (const secret of [BOOTSTRAP_TOKEN, ownerToken, memberToken, loginToken]) {
        assert.ok(!exposed.text.includes(secret), 'the outbox surface never exposes tokens');
        assert.ok(!health.text.includes(secret));
      }
    } finally {
      await outbox.stop();
    }

    const secrets = [inviteCode, verificationCode, recoveryCode, ownerToken, memberToken, loginToken, BOOTSTRAP_TOKEN];
    for (const secret of secrets) {
      for (const body of apiBodies) {
        assert.ok(!body.includes(secret), `a normal API response leaked a secret: ${body.slice(0, 120)}`);
      }
      for (const line of logs) {
        assert.ok(!line.includes(secret), `a log line leaked a secret: ${line.slice(0, 120)}`);
      }
    }
  } finally {
    for (const key of ['log', 'error', 'warn']) console[key] = original[key];
    await app.stop();
  }
});
