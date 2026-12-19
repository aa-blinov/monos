import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, SESSION_TTL_MS } from './config.js';

test('SESSION_TTL_MS is the fixed 30-day session lifetime', () => {
  assert.equal(SESSION_TTL_MS, 30 * 24 * 60 * 60 * 1000);
});

test('loadConfig defaults to non-production development values', () => {
  const config = loadConfig({});
  assert.equal(config.nodeEnv, 'development');
  assert.equal(config.isProduction, false);
  assert.deepEqual(config.allowedOrigins, []);
  assert.equal(config.bootstrapToken, '');
});

test('loadConfig parses a comma-separated exact-origin allow-list', () => {
  const config = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: 'https://app.example.com, http://localhost:5173,,https://other.example.com,',
    CLOUD_BOOTSTRAP_TOKEN: 'dev-bootstrap',
  });
  assert.deepEqual(config.allowedOrigins, [
    'https://app.example.com',
    'http://localhost:5173',
    'https://other.example.com',
  ]);
  assert.equal(config.bootstrapToken, 'dev-bootstrap');
});

test('loadConfig rejects wildcard origins', () => {
  for (const origins of ['*', 'https://*.example.com', 'https://example.com/*']) {
    assert.throws(
      () => loadConfig({ CLOUD_ALLOWED_ORIGINS: origins }),
      (err) => err.code === 'invalid_allowed_origins',
      `expected ${origins} to be rejected`,
    );
  }
});

test('loadConfig rejects origins that are not exact origins', () => {
  for (const origins of [
    'https://example.com/app',
    'https://example.com/',
    'ftp://example.com',
    'not-a-url',
  ]) {
    assert.throws(
      () => loadConfig({ CLOUD_ALLOWED_ORIGINS: origins }),
      (err) => err.code === 'invalid_allowed_origins',
      `expected ${origins} to be rejected`,
    );
  }
});

test('loadConfig rejects an unknown NODE_ENV rather than silently dropping production guards', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'prod' }),
    (err) => err.code === 'invalid_config',
  );
});

test('production requires at least one allowed origin', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'production', CLOUD_BOOTSTRAP_TOKEN: 'secret' }),
    (err) => err.code === 'missing_production_config',
  );
});

test('production rejects an empty bootstrap secret', () => {
  for (const token of [undefined, '', '   ']) {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: 'production',
          CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
          CLOUD_BOOTSTRAP_TOKEN: token,
        }),
      (err) => err.code === 'missing_production_config',
      `expected bootstrap token ${JSON.stringify(token)} to be rejected`,
    );
  }
});

test('production requires HTTPS origins', () => {
  assert.throws(
    () =>
      loadConfig({
        NODE_ENV: 'production',
        CLOUD_ALLOWED_ORIGINS: 'http://cloud.example.com',
        CLOUD_BOOTSTRAP_TOKEN: 'secret',
      }),
    (err) => err.code === 'invalid_allowed_origins',
  );
});

test('loadConfig returns a valid production config', () => {
  const config = loadConfig({
    NODE_ENV: 'production',
    CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
    CLOUD_BOOTSTRAP_TOKEN: 'secret',
  });
  assert.equal(config.nodeEnv, 'production');
  assert.equal(config.isProduction, true);
  assert.deepEqual(config.allowedOrigins, ['https://cloud.example.com']);
  assert.equal(config.bootstrapToken, 'secret');
});
