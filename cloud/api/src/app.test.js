import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { CloudError, errorHandler } from './errors.js';
import { bootTestServer } from '../support/test-server.js';

// Marker fakes stand in for the support memory adapters without importing them:
// the production guard keys on the isMemoryAdapter marker alone.
const memoryAdapters = () => ({
  repo: { isMemoryAdapter: true },
  mailer: { isMemoryAdapter: true },
  rateLimitStore: { isMemoryAdapter: true },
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

test('production composition refuses a memory repo, mailer, or rate-limit store', () => {
  for (const name of ['repo', 'mailer', 'rateLimitStore']) {
    const adapters = { repo: {}, mailer: {}, rateLimitStore: {}, [name]: { isMemoryAdapter: true } };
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

test('development composition accepts explicit memory adapters', () => {
  assert.doesNotThrow(() => createApp({ ...memoryAdapters(), config: developmentConfig }));
});

test('production composition accepts adapters without the memory marker', () => {
  assert.doesNotThrow(() =>
    createApp({ repo: {}, mailer: {}, rateLimitStore: {}, config: productionConfig }),
  );
});
