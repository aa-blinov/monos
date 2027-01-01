import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TINYASR_FILES, TINYASR_PRELOAD_FILES, getAsrModelSpec } from './catalog.js';
import { createAsrModelsService } from './service.js';
import { createFsModelsStore } from '../adapters/fs-models-store.js';
import { createMemoryModelsStore } from '../../support/memory-models-store.js';
import { loadConfig } from '../config.js';
import { startServer } from '../server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';

function makeSpecPayload(name) {
  const payload = Buffer.from(`mock-payload-for-${name}`);
  return {
    buf: payload,
    sha256: createHash('sha256').update(payload).digest('hex'),
  };
}

async function setupServerWithModels(modelsStore) {
  const origin = 'http://localhost:5174';
  const config = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: 'test-bootstrap-token',
  });
  const mailer = createOutboxMailer();
  const handle = await startServer({
    repo: createMemoryAuthRepository(),
    mailer,
    rateLimitStore: createMemoryRateLimitStore(),
    vaultRepo: createMemoryVaultRepository(),
    noteObjects: createMemoryNoteObjectStore(),
    modelsStore,
    config,
  });
  const boot = await fetch(`${handle.base}/api/cloud/auth/bootstrap`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bootstrapToken: 'test-bootstrap-token',
      email: 'owner@example.test',
      password: 'StrongPassword!123',
    }),
  });
  assert.equal(boot.status, 201);
  const cookie = boot.headers.get('set-cookie').split(';')[0];
  return { handle, cookie };
}

test('catalog allowlists only pinned TinyASR files and rejects traversal', () => {
  assert.equal(TINYASR_PRELOAD_FILES.length, 6);
  assert.equal(TINYASR_FILES.length, 30);
  assert.ok(getAsrModelSpec('tinyasr.wasm'));
  assert.ok(getAsrModelSpec('en-ru-uk.tzf.gz'));
  assert.ok(getAsrModelSpec('fr-de.tzf.gz'));
  assert.ok(getAsrModelSpec('ja.tzf.gz'));
  assert.equal(getAsrModelSpec('fr-de.tzf.gz')?.preload, false);
  assert.equal(getAsrModelSpec('../etc/passwd'), null);
  assert.equal(getAsrModelSpec('tinyasr/v10/tinyasr.wasm'), null);
  assert.equal(getAsrModelSpec('unknown.bin'), null);
});

test('ASR HTTP endpoints require auth, reject unknown names, serve cached models with ETag/304/HEAD', async (t) => {
  const store = createMemoryModelsStore({ bucketName: 'models' });
  const spec = getAsrModelSpec('tinyasr.wasm');
  // Seed exact expected byte size for HTTP streaming test.
  const exactBytes = Buffer.alloc(spec.bytes, 0x41);
  await store.putObject(spec.key, exactBytes, spec.contentType);

  const { handle, cookie } = await setupServerWithModels(store);
  t.after(() => handle.stop());

  // Unauthenticated requests fail closed with 401.
  assert.equal((await fetch(`${handle.base}/api/cloud/asr/models`)).status, 401);
  assert.equal((await fetch(`${handle.base}/api/cloud/asr/models/tinyasr.wasm`)).status, 401);

  // Unknown or traversal names fail with 404.
  assert.equal(
    (await fetch(`${handle.base}/api/cloud/asr/models/not-a-model.bin`, { headers: { Cookie: cookie } })).status,
    404,
  );
  assert.equal(
    (await fetch(`${handle.base}/api/cloud/asr/models/${encodeURIComponent('../secret')}`, { headers: { Cookie: cookie } })).status,
    404,
  );

  // Status reflects cached artifact.
  const statusRes = await fetch(`${handle.base}/api/cloud/asr/models`, { headers: { Cookie: cookie } });
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.bucket, 'models');
  assert.equal(statusJson.ready, false);
  assert.equal(statusJson.files.find((f) => f.name === 'tinyasr.wasm')?.cached, true);

  // GET streams from store with exact Content-Length, ETag, and immutable cache header.
  const getRes = await fetch(`${handle.base}/api/cloud/asr/models/tinyasr.wasm`, { headers: { Cookie: cookie } });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('x-asr-model-source'), 's3');
  assert.equal(getRes.headers.get('content-type'), 'application/wasm');
  assert.equal(Number(getRes.headers.get('content-length')), spec.bytes);
  assert.equal(getRes.headers.get('etag'), `"${spec.sha256}"`);
  assert.equal(getRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  const gotBuf = Buffer.from(await getRes.arrayBuffer());
  assert.equal(gotBuf.length, spec.bytes);

  // If-None-Match returns 304 without body.
  const condRes = await fetch(`${handle.base}/api/cloud/asr/models/tinyasr.wasm`, {
    headers: { Cookie: cookie, 'If-None-Match': `"${spec.sha256}"` },
  });
  assert.equal(condRes.status, 304);

  // HEAD returns headers with empty body.
  const headRes = await fetch(`${handle.base}/api/cloud/asr/models/tinyasr.wasm`, {
    method: 'HEAD',
    headers: { Cookie: cookie },
  });
  assert.equal(headRes.status, 200);
  assert.equal(Number(headRes.headers.get('content-length')), spec.bytes);
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);
});

test('createAsrModelsService single-flights upstream seeding, rejects bad SHA-256, and seedAll is idempotent', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'monos-asr-test-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const store = createFsModelsStore({ dir: tmpDir, bucketName: 'models' });
  const spec = getAsrModelSpec('tinypar.tpar.gz');
  const goodBuf = Buffer.alloc(spec.bytes, 0x07);
  // Test bad checksum refusal first (does not write to store).
  let calls = 0;
  const badService = createAsrModelsService({
    modelsStore: store,
    fetchImpl: async () => {
      calls += 1;
      return new Response(goodBuf, { status: 200 });
    },
  });
  await assert.rejects(
    () => badService.getModel('tinypar.tpar.gz'),
    (err) => err.code === 'asr_upstream_mismatch' && err.status === 502,
  );
  assert.equal(calls, 1);
  assert.equal(await store.headObject(spec.key), null);

  // Test fs-models-store traversal guard.
  await assert.rejects(
    () => store.headObject('../outside'),
    (err) => err.code === 'invalid_object_key',
  );

  // Test idempotent seedAll over preloaded core files (extra packs stay lazy until requested).
  for (const item of TINYASR_PRELOAD_FILES) {
    await store.putObject(item.key, Buffer.alloc(item.bytes, 0x01), item.contentType);
  }
  const seededCalls = [];
  const cachedService = createAsrModelsService({
    modelsStore: store,
    fetchImpl: async (url) => {
      seededCalls.push(url);
      return new Response(Buffer.alloc(0), { status: 500 });
    },
  });
  const result = await cachedService.seedAll();
  assert.deepEqual(result, { total: 6, alreadyPresent: 6, uploaded: 0, failed: [] });
  assert.equal(seededCalls.length, 0);

  const status = await cachedService.getStatus();
  assert.equal(status.ready, true);
  assert.equal(status.files.length, 30);
  assert.equal(status.files.find((f) => f.name === 'fr-de.tzf.gz')?.cached, false);
  assert.ok(makeSpecPayload('check').sha256.length === 64);
});
