import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { CloudError, errorHandler } from './errors.js';
import { bootTestServer } from '../support/test-server.js';
import { createMemoryRateLimitStore } from '../support/memory-rate-limit-store.js';

// Repo/mailer marker fakes stand in for the support adapters without importing
// them: the composition guard keys on the declared isMemoryAdapter contract
// alone. The rate-limit fake uses the real hit implementation because Task 7
// constructs its limiters eagerly; its marker remains explicit for guard tests.
const markedRateLimitStore = (isMemoryAdapter) => ({
  ...createMemoryRateLimitStore(),
  isMemoryAdapter,
});

const memoryAdapters = () => ({
  repo: { isMemoryAdapter: true },
  mailer: { isMemoryAdapter: true },
  rateLimitStore: markedRateLimitStore(true),
  vaultRepo: { isMemoryAdapter: true },
  noteObjects: { isMemoryAdapter: true },
});

// Fakes standing in for real production adapters: they declare the contract
// with an explicit isMemoryAdapter: false.
const nonMemoryAdapters = () => ({
  repo: { isMemoryAdapter: false },
  mailer: { isMemoryAdapter: false },
  rateLimitStore: markedRateLimitStore(false),
  vaultRepo: { isMemoryAdapter: false },
  noteObjects: { isMemoryAdapter: false },
});

const developmentConfig = loadConfig({
  NODE_ENV: 'development',
  CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
  CLOUD_BOOTSTRAP_TOKEN: 'dev-bootstrap',
});

const productionConfig = loadConfig({
  NODE_ENV: 'production',
  CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
  CLOUD_BOOTSTRAP_TOKEN: 'prod-bootstrap',
});

test('GET /api/cloud/health returns 200 with { status: "ok" }', async (t) => {
  const server = await bootTestServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => server.stop());
  const response = await server.call('GET', '/api/cloud/health');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: 'ok' });
});

test('an unknown API route answers 404 with the JSON { detail, code } shape', async (t) => {
  const server = await bootTestServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => server.stop());
  const response = await server.call('GET', '/api/cloud/no-such-route');
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { detail: 'Not found', code: 'not_found' });
});

test('a malformed JSON body answers 400 invalid_json, not a stack trace', async (t) => {
  const server = await bootTestServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => server.stop());
  const response = await fetch(`${server.base}/api/cloud/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not valid json',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    detail: 'Request body must be valid JSON',
    code: 'invalid_json',
  });
});

test('the JSON body limit answers 413 payload_too_large for oversized bodies', async (t) => {
  const server = await bootTestServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => server.stop());
  const response = await fetch(`${server.base}/api/cloud/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a'.repeat(11 * 1024) }),
  });
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), {
    detail: 'Request body is too large',
    code: 'payload_too_large',
  });
});

test('CloudError carries status, code, and detail', () => {
  const err = new CloudError(403, 'owner_required', 'Owner role required');
  assert.ok(err instanceof Error);
  assert.equal(err.status, 403);
  assert.equal(err.code, 'owner_required');
  assert.equal(err.detail, 'Owner role required');
  assert.equal(err.message, 'Owner role required');
});

test('unexpected errors answer a generic 500 without stacks, secrets, or local paths', () => {
  const res = {
    statusCode: undefined,
    body: undefined,
    headersSent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  errorHandler(new Error('boom at /Users/secret/project/secret.js:42'), {}, res, () => {});
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { detail: 'Internal server error', code: 'internal_error' });
  assert.ok(!JSON.stringify(res.body).includes('/Users'));
  assert.ok(!JSON.stringify(res.body).includes('boom'));
});

test('the error handler delegates to the default handler once headers are sent', () => {
  const err = new Error('late failure');
  let forwarded = null;
  errorHandler(err, {}, { headersSent: true }, (forwardedErr) => {
    forwarded = forwardedErr;
  });
  assert.equal(forwarded, err);
});

test('createApp refuses an omitted config with invalid_config', () => {
  for (const args of [undefined, null, { ...memoryAdapters() }, { ...nonMemoryAdapters() }]) {
    assert.throws(
      () => createApp(args),
      (err) => err instanceof CloudError && err.code === 'invalid_config',
      `expected args ${JSON.stringify(args)} to be refused`,
    );
  }
});

test('createApp refuses a forged config look-alike with invalid_config', () => {
  const forgedDevelopment = {
    nodeEnv: 'development',
    isProduction: false,
    allowedOrigins: [],
    bootstrapToken: '',
  };
  const forgedProduction = {
    nodeEnv: 'production',
    isProduction: true,
    allowedOrigins: ['https://cloud.example.com'],
    bootstrapToken: 'x',
  };
  // A forged non-production config must not let memory adapters compose.
  assert.throws(
    () => createApp({ ...memoryAdapters(), config: forgedDevelopment }),
    (err) => err.code === 'invalid_config',
  );
  assert.throws(
    () => createApp({ ...nonMemoryAdapters(), config: forgedProduction }),
    (err) => err.code === 'invalid_config',
  );
});

test('createApp refuses a tampered copy of a loaded config with invalid_config', () => {
  const flippedToDevelopment = { ...productionConfig, isProduction: false };
  const flippedToProduction = { ...developmentConfig, isProduction: true };
  // Flipping the production flag on a copy must not re-open composition.
  assert.throws(
    () => createApp({ ...memoryAdapters(), config: flippedToDevelopment }),
    (err) => err.code === 'invalid_config',
  );
  assert.throws(
    () => createApp({ ...nonMemoryAdapters(), config: flippedToProduction }),
    (err) => err.code === 'invalid_config',
  );
});

test('createApp refuses unmarked adapters in every environment with invalid_adapter_contract', () => {
  for (const config of [developmentConfig, productionConfig]) {
    const unmarked = { repo: {}, mailer: { isMemoryAdapter: false }, rateLimitStore: { isMemoryAdapter: false } };
    assert.throws(
      () => createApp({ ...unmarked, config }),
      (err) => err.code === 'invalid_adapter_contract',
      'expected an unmarked repo to be refused',
    );
    const nonBoolean = {
      repo: { isMemoryAdapter: 'yes' },
      mailer: { isMemoryAdapter: false },
      rateLimitStore: { isMemoryAdapter: false },
    };
    assert.throws(
      () => createApp({ ...nonBoolean, config }),
      (err) => err.code === 'invalid_adapter_contract',
      'expected a non-boolean marker to be refused',
    );
    const omitted = { mailer: { isMemoryAdapter: false }, rateLimitStore: { isMemoryAdapter: false } };
    assert.throws(
      () => createApp({ ...omitted, config }),
      (err) => err.code === 'invalid_adapter_contract',
      'expected an omitted repo to be refused',
    );
  }
});

test('production composition refuses a memory repo, mailer, or rate-limit store', () => {
  for (const name of ['repo', 'mailer', 'rateLimitStore']) {
    const adapters = { ...nonMemoryAdapters(), [name]: { isMemoryAdapter: true } };
    assert.throws(
      () => createApp({ ...adapters, config: productionConfig }),
      (err) => err instanceof CloudError && err.code === 'development_adapters_forbidden',
      `expected a memory ${name} to be refused in production`,
    );
  }
});

test('production composition refuses memory adapters before opening a listener', async () => {
  await assert.rejects(
    () => bootTestServer({ ...memoryAdapters(), config: productionConfig }),
    (err) => err.code === 'development_adapters_forbidden',
  );
});

test('bootTestServer refuses an omitted config before opening a listener', async () => {
  let server;
  try {
    server = await bootTestServer({ ...memoryAdapters() });
  } catch (err) {
    assert.equal(err.code, 'invalid_config');
    return;
  }
  // Pre-fix behavior composes anyway; release the listener before failing so
  // the test run cannot hang on an open server.
  await server.stop();
  assert.fail('bootTestServer composed without a config');
});

test('development composition accepts explicit memory adapters', () => {
  assert.doesNotThrow(() => createApp({ ...memoryAdapters(), config: developmentConfig }));
});

test('production composition accepts adapters that explicitly declare isMemoryAdapter: false', () => {
  assert.doesNotThrow(() => createApp({ ...nonMemoryAdapters(), config: productionConfig }));
});

test('development composition accepts adapters that explicitly declare isMemoryAdapter: false', () => {
  assert.doesNotThrow(() => createApp({ ...nonMemoryAdapters(), config: developmentConfig }));
});

test('createApp refuses a missing, unmarked, or non-boolean vaultRepo or noteObjects in every environment', () => {
  for (const config of [developmentConfig, productionConfig]) {
    for (const name of ['vaultRepo', 'noteObjects']) {
      const omitted = { ...nonMemoryAdapters() };
      delete omitted[name];
      assert.throws(
        () => createApp({ ...omitted, config }),
        (err) => err instanceof CloudError && err.code === 'invalid_adapter_contract',
        `expected an omitted ${name} to be refused`,
      );
      assert.throws(
        () => createApp({ ...nonMemoryAdapters(), [name]: {}, config }),
        (err) => err.code === 'invalid_adapter_contract',
        `expected an unmarked ${name} to be refused`,
      );
      assert.throws(
        () => createApp({ ...nonMemoryAdapters(), [name]: { isMemoryAdapter: 'yes' }, config }),
        (err) => err.code === 'invalid_adapter_contract',
        `expected a non-boolean ${name} marker to be refused`,
      );
    }
  }
});

test('production composition refuses a memory vaultRepo or noteObjects', () => {
  for (const name of ['vaultRepo', 'noteObjects']) {
    assert.throws(
      () => createApp({ ...nonMemoryAdapters(), [name]: { isMemoryAdapter: true }, config: productionConfig }),
      (err) => err instanceof CloudError && err.code === 'development_adapters_forbidden',
      `expected a memory ${name} to be refused in production`,
    );
    // Development accepts the same explicit memory marker.
    assert.doesNotThrow(() => createApp({ ...nonMemoryAdapters(), [name]: { isMemoryAdapter: true }, config: developmentConfig }));
  }
});

test('production composition refuses memory vault adapters before opening a listener', async () => {
  for (const name of ['vaultRepo', 'noteObjects']) {
    let server;
    try {
      server = await bootTestServer({ ...nonMemoryAdapters(), [name]: { isMemoryAdapter: true }, config: productionConfig });
    } catch (err) {
      assert.equal(err.code, 'development_adapters_forbidden', `expected a memory ${name} to be refused`);
      continue;
    }
    // Pre-fix behavior composes anyway; release the listener before failing so
    // the test run cannot hang on an open server.
    await server.stop();
    assert.fail(`expected a memory ${name} to be refused before listen`);
  }
});

test('the notes JSON parser accepts bodies above the global 10kb limit while auth keeps it', async (t) => {
  const server = await bootTestServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => server.stop());

  // An 11kb body on the notes boundary passes the 20mb notes parser and meets
  // the session guard (401), not the 10kb parser (413).
  const notesResponse = await fetch(`${server.base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'a.md', content: 'x'.repeat(11 * 1024) }),
  });
  assert.equal(notesResponse.status, 401);
  assert.deepEqual(await notesResponse.json(), { detail: 'Authentication required', code: 'unauthorized' });

  // The same 11kb body on an auth route is still refused by the 10kb parser.
  const authResponse = await fetch(`${server.base}/api/cloud/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a'.repeat(11 * 1024), password: 'unused' }),
  });
  assert.equal(authResponse.status, 413);
  assert.deepEqual(await authResponse.json(), { detail: 'Request body is too large', code: 'payload_too_large' });
});

test('the notes JSON parser refuses bodies above 20mb with 413 payload_too_large', async (t) => {
  const server = await bootTestServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => server.stop());
  const response = await fetch(`${server.base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'huge.md', content: 'x'.repeat(21 * 1024 * 1024) }),
  });
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { detail: 'Request body is too large', code: 'payload_too_large' });
});

test('missing /assets/* file returns 404 text/plain instead of falling back to cloud.html', async (t) => {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-cloud-static-'));
  fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'cloud.html'), '<!doctype html><html><body>ok</body></html>');
  t.after(() => fs.rmSync(staticDir, { recursive: true, force: true }));

  const server = await bootTestServer({ ...memoryAdapters(), config: developmentConfig, staticDir });
  t.after(() => server.stop());

  const missingAsset = await fetch(`${server.base}/assets/missing-chunk.js`);
  assert.equal(missingAsset.status, 404);
  assert.match(String(missingAsset.headers.get('content-type') || ''), /text\/plain/);

  const spaRoute = await fetch(`${server.base}/notes/some-id`);
  assert.equal(spaRoute.status, 200);
  assert.match(String(spaRoute.headers.get('content-type') || ''), /text\/html/);
});

test('X-Request-Id header is generated/echoed, OpenAPI 3.1 is served, and /api/cloud/metrics is owner-only', async (t) => {
  const { createMemoryAuthRepository } = await import('../support/memory-auth-repository.js');
  const { hashCode } = await import('./auth/codes.js');
  const { SESSION_TTL_MS } = await import('./config.js');
  const repo = createMemoryAuthRepository();
  const now = 1_800_000_000_000;
  const owner = repo.createUser({ email: 'owner@metrics.test', passwordHash: 'h', role: 'owner', verifiedAt: now });
  const member = repo.createUser({ email: 'member@metrics.test', passwordHash: 'h', role: 'member', verifiedAt: now });
  const ownerTok = 'owner-sess-metrics';
  const memberTok = 'member-sess-metrics';
  repo.createSession({ userId: owner.id, tokenHash: hashCode(ownerTok), expiresAt: now + SESSION_TTL_MS });
  repo.createSession({ userId: member.id, tokenHash: hashCode(memberTok), expiresAt: now + SESSION_TTL_MS });

  const server = await bootTestServer({
    ...memoryAdapters(),
    repo,
    config: developmentConfig,
    clock: () => now,
  });
  t.after(() => server.stop());

  const health = await fetch(`${server.base}/api/cloud/health`, {
    headers: { 'X-Request-Id': 'req-app-test-1' },
  });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-request-id'), 'req-app-test-1');

  const specRes = await fetch(`${server.base}/api/cloud/openapi.json`);
  assert.equal(specRes.status, 200);
  const spec = await specRes.json();
  assert.equal(spec.openapi, '3.1.0');
  assert.ok(spec.paths['/api/cloud/metrics']);
  assert.ok(spec.paths['/mcp']);

  const anonMetrics = await fetch(`${server.base}/api/cloud/metrics`);
  assert.equal(anonMetrics.status, 401);

  const memberMetrics = await fetch(`${server.base}/api/cloud/metrics`, {
    headers: { cookie: `monos_cloud_session=${memberTok}` },
  });
  assert.equal(memberMetrics.status, 403);

  const ownerJson = await fetch(`${server.base}/api/cloud/metrics`, {
    headers: { cookie: `monos_cloud_session=${ownerTok}` },
  });
  assert.equal(ownerJson.status, 200);
  const snap = await ownerJson.json();
  assert.ok(snap.http.total >= 4);
  assert.equal(typeof snap.uptimeSeconds, 'number');

  const ownerProm = await fetch(`${server.base}/api/cloud/metrics?format=prometheus`, {
    headers: { cookie: `monos_cloud_session=${ownerTok}` },
  });
  assert.equal(ownerProm.status, 200);
  assert.match(String(ownerProm.headers.get('content-type') || ''), /text\/plain/);
  const promText = await ownerProm.text();
  assert.match(promText, /monos_http_requests_total/);
  assert.match(promText, /monos_http_request_duration_ms_count/);
});

test('assetlinks.json serves Digital Asset Links when configured and note GET supports ETag 304', async (t) => {
  const { createMemoryAuthRepository } = await import('../support/memory-auth-repository.js');
  const { createMemoryVaultRepository } = await import('../support/memory-vault-repository.js');
  const { createMemoryNoteObjectStore } = await import('../support/memory-note-object-store.js');
  const { hashCode } = await import('./auth/codes.js');
  const { SESSION_TTL_MS } = await import('./config.js');
  const fp = 'D9:80:96:7B:8D:86:B9:B1:39:E3:B0:22:7A:FF:B3:B4:FC:FA:8E:26:9E:56:8E:D1:66:2B:64:31:15:F1:2E:A5';
  const cfg = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: 'http://127.0.0.1:8001',
    CLOUD_ANDROID_PACKAGE_NAME: 'monster.blinov.monos',
    CLOUD_ANDROID_SHA256_CERT_FINGERPRINTS: fp,
  });
  const now = 1_737_000_000_000;
  const repo = createMemoryAuthRepository();
  const owner = repo.createUser({ email: 'owner@example.com', passwordHash: 'x', role: 'owner', verifiedAt: now });
  const tok = 'owner-sess-etag';
  repo.createSession({ userId: owner.id, tokenHash: hashCode(tok), expiresAt: now + SESSION_TTL_MS });

  const server = await bootTestServer({
    repo,
    mailer: { isMemoryAdapter: true },
    rateLimitStore: markedRateLimitStore(true),
    vaultRepo: createMemoryVaultRepository(),
    noteObjects: createMemoryNoteObjectStore(),
    config: cfg,
    clock: () => now,
  });
  t.after(() => server.stop());

  const alRes = await fetch(`${server.base}/.well-known/assetlinks.json`);
  assert.equal(alRes.status, 200);
  assert.match(String(alRes.headers.get('content-type') || ''), /application\/json/);
  const al = await alRes.json();
  assert.equal(al.length, 1);
  assert.equal(al[0].target.package_name, 'monster.blinov.monos');
  assert.deepEqual(al[0].target.sha256_cert_fingerprints, [fp]);

  const createRes = await fetch(`${server.base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8001', cookie: `monos_cloud_session=${tok}` },
    body: JSON.stringify({ path: 'EtagNote.md', content: '# Hello ETag\n' }),
  });
  assert.equal(createRes.status, 201);
  const { note } = await createRes.json();

  const firstGet = await fetch(`${server.base}/api/cloud/notes/${note.id}`, {
    headers: { cookie: `monos_cloud_session=${tok}` },
  });
  assert.equal(firstGet.status, 200);
  const etag = firstGet.headers.get('etag');
  assert.ok(etag, 'GET /notes/:id must return an ETag header');
  assert.equal(firstGet.headers.get('cache-control'), 'private, no-cache');

  const secondGet = await fetch(`${server.base}/api/cloud/notes/${note.id}`, {
    headers: { cookie: `monos_cloud_session=${tok}`, 'If-None-Match': etag },
  });
  assert.equal(secondGet.status, 304);
});
