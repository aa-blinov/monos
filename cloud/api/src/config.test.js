import test from 'node:test';
import assert from 'node:assert/strict';
import { isLoadedConfig, loadConfig, SESSION_TTL_MS } from './config.js';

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

test('loadConfig brands its result; look-alikes and copies are not branded', () => {
  const config = loadConfig({});
  assert.equal(isLoadedConfig(config), true);
  assert.equal(isLoadedConfig({ ...config }), false);
  assert.equal(
    isLoadedConfig({ nodeEnv: 'development', isProduction: false, allowedOrigins: [], bootstrapToken: '' }),
    false,
  );
  assert.equal(isLoadedConfig({}), false);
  assert.equal(isLoadedConfig(null), false);
  assert.equal(isLoadedConfig(undefined), false);
});

test('loadConfig freezes its result against post-validation mutation', () => {
  const config = loadConfig({ CLOUD_ALLOWED_ORIGINS: 'https://app.example.com' });
  assert.throws(() => {
    config.isProduction = true;
  }, TypeError);
  assert.throws(() => {
    config.allowedOrigins.push('https://evil.example.com');
  }, TypeError);
  assert.equal(config.isProduction, false);
  assert.deepEqual(config.allowedOrigins, ['https://app.example.com']);
});

// --- M-1: startup errors never echo raw environment values or secrets ---

test('loadConfig error details never echo secret-bearing origins, NODE_ENV, or tokens', () => {
  const secretOrigin = 'https://user:secret-password@evil.example.com';
  const secretNodeEnv = 'production-secret-token-value';
  const cases = [
    () => loadConfig({ CLOUD_ALLOWED_ORIGINS: secretOrigin }),
    () => loadConfig({ CLOUD_ALLOWED_ORIGINS: 'https://example.com/*' }),
    () => loadConfig({ CLOUD_ALLOWED_ORIGINS: 'ftp://example.com' }),
    () => loadConfig({ NODE_ENV: secretNodeEnv }),
    () =>
      loadConfig({
        NODE_ENV: 'production',
        CLOUD_ALLOWED_ORIGINS: 'http://user:secret@evil.example.com',
        CLOUD_BOOTSTRAP_TOKEN: 'secret',
      }),
  ];
  for (const fn of cases) {
    try {
      fn();
      assert.fail('expected loadConfig to throw');
    } catch (err) {
      assert.equal(typeof err.code, 'string', 'a stable machine-readable code is preserved');
      const serialized = JSON.stringify({ detail: err.detail, message: err.message, code: err.code });
      assert.ok(!serialized.includes('secret-password'), `detail leaked a credential: ${serialized}`);
      assert.ok(!serialized.includes('secret-token-value'), `detail leaked NODE_ENV: ${serialized}`);
      assert.ok(!serialized.includes('user:secret'), `detail leaked userinfo: ${serialized}`);
      assert.ok(!serialized.includes(secretOrigin), `detail leaked the origin: ${serialized}`);
    }
  }
});

test('loadConfig validates env value types with fixed errors rather than raw TypeErrors', () => {
  for (const bad of [42, null, {}, [], true]) {
    assert.throws(
      () => loadConfig({ CLOUD_ALLOWED_ORIGINS: bad }),
      (err) => err.code === 'invalid_allowed_origins' && typeof err.detail === 'string',
      `expected non-string CLOUD_ALLOWED_ORIGINS ${JSON.stringify(bad)} to be refused cleanly`,
    );
    assert.throws(
      () => loadConfig({ NODE_ENV: bad }),
      (err) => err.code === 'invalid_config' && typeof err.detail === 'string',
      `expected non-string NODE_ENV ${JSON.stringify(bad)} to be refused cleanly`,
    );
  }
});

test('loadConfig parses and validates database, redis, and S3 config without leaking secrets', () => {
  const cfg = loadConfig({
    CLOUD_DATABASE_URL: 'postgres://monos:pw@127.0.0.1:5432/monos',
    CLOUD_REDIS_URL: 'redis://127.0.0.1:6379',
    CLOUD_S3_ENDPOINT: 'http://127.0.0.1:8333',
    CLOUD_S3_BUCKET: 'monos-vault',
    CLOUD_S3_ACCESS_KEY_ID: 'ak-test',
    CLOUD_S3_SECRET_ACCESS_KEY: 'sk-test',
  });
  assert.equal(cfg.databaseUrl, 'postgres://monos:pw@127.0.0.1:5432/monos');
  assert.equal(cfg.redisUrl, 'redis://127.0.0.1:6379');
  assert.deepEqual(cfg.s3, {
    endpoint: 'http://127.0.0.1:8333',
    region: 'us-east-1',
    bucket: 'monos-vault',
    accessKeyId: 'ak-test',
    secretAccessKey: 'sk-test',
    forcePathStyle: true,
  });

  for (const badEnv of [
    { CLOUD_DATABASE_URL: 'mysql://secret:pass@host/db' },
    { CLOUD_REDIS_URL: 'http://secret:pass@host:6379' },
    { CLOUD_S3_ENDPOINT: 'ftp://secret@host', CLOUD_S3_BUCKET: 'b', CLOUD_S3_ACCESS_KEY_ID: 'a', CLOUD_S3_SECRET_ACCESS_KEY: 's' },
    { CLOUD_S3_BUCKET: 'only-bucket' },
  ]) {
    try {
      loadConfig(badEnv);
      assert.fail('expected invalid_config');
    } catch (err) {
      assert.equal(err.code, 'invalid_config');
      assert.ok(!String(err.detail).includes('secret-val'));
      assert.ok(!String(err.detail).includes('secret@host'));
    }
  }
});

test('loadConfig derives s3Models defaults, supports overrides, and validates bucket names', () => {
  const baseCfg = loadConfig({});
  assert.equal(baseCfg.s3Models, null);
  assert.equal(baseCfg.asrPreload, true);
  assert.equal(baseCfg.asrModelsDir, '');

  const inherited = loadConfig({
    CLOUD_S3_ENDPOINT: 'http://127.0.0.1:8333',
    CLOUD_S3_BUCKET: 'monos-vault',
    CLOUD_S3_ACCESS_KEY_ID: 'ak-main',
    CLOUD_S3_SECRET_ACCESS_KEY: 'sk-main',
    CLOUD_ASR_PRELOAD: '0',
    CLOUD_ASR_MODELS_DIR: ' /tmp/asr-models ',
  });
  assert.deepEqual(inherited.s3Models, {
    endpoint: 'http://127.0.0.1:8333',
    region: 'us-east-1',
    bucket: 'models',
    accessKeyId: 'ak-main',
    secretAccessKey: 'sk-main',
    forcePathStyle: true,
  });
  assert.equal(inherited.asrPreload, false);
  assert.equal(inherited.asrModelsDir, '/tmp/asr-models');

  const overridden = loadConfig({
    CLOUD_S3_MODELS_ENDPOINT: 'https://models.s3.example.test',
    CLOUD_S3_MODELS_REGION: 'eu-central-1',
    CLOUD_S3_MODELS_BUCKET: 'custom-models',
    CLOUD_S3_MODELS_ACCESS_KEY_ID: 'ak-models',
    CLOUD_S3_MODELS_SECRET_ACCESS_KEY: 'sk-models',
    CLOUD_S3_MODELS_FORCE_PATH_STYLE: 'false',
  });
  assert.deepEqual(overridden.s3Models, {
    endpoint: 'https://models.s3.example.test',
    region: 'eu-central-1',
    bucket: 'custom-models',
    accessKeyId: 'ak-models',
    secretAccessKey: 'sk-models',
    forcePathStyle: false,
  });

  for (const badEnv of [
    {
      CLOUD_S3_MODELS_BUCKET: 'INVALID_BUCKET!',
      CLOUD_S3_MODELS_ACCESS_KEY_ID: 'ak',
      CLOUD_S3_MODELS_SECRET_ACCESS_KEY: 'secret-val',
    },
    {
      CLOUD_S3_MODELS_ENDPOINT: 'ftp://secret@host',
      CLOUD_S3_MODELS_BUCKET: 'models',
      CLOUD_S3_MODELS_ACCESS_KEY_ID: 'ak',
      CLOUD_S3_MODELS_SECRET_ACCESS_KEY: 'secret-val',
    },
    {
      CLOUD_S3_MODELS_BUCKET: 'models',
    },
  ]) {
    try {
      loadConfig(badEnv);
      assert.fail('expected invalid_config');
    } catch (err) {
      assert.equal(err.code, 'invalid_config');
      assert.ok(!String(err.detail).includes('secret-val'));
      assert.ok(!String(err.detail).includes('secret@host'));
    }
  }
});
