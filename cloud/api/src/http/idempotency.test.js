import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createIdempotencyMiddleware } from './idempotency.js';
import { errorHandler } from '../errors.js';

async function startIdemApp(t, opts = {}) {
  let hits = 0;
  let shouldFail = false;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { user: { id: 'user-1' } };
    next();
  });
  app.post('/api/cloud/notes', createIdempotencyMiddleware(opts), (req, res) => {
    hits += 1;
    if (shouldFail) {
      res.status(500).json({ detail: 'boom', code: 'internal_error' });
      return;
    }
    res.status(201).json({ id: `note-${hits}`, echo: req.body });
  });
  app.use(errorHandler);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    getHits: () => hits,
    setFail: (v) => { shouldFail = v; },
  };
}

test('idempotency middleware replays matching payload, rejects mismatch and bad key, and releases on 5xx', async (t) => {
  const { base, getHits, setFail } = await startIdemApp(t);

  // Invalid header
  const bad = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'bad!' },
    body: JSON.stringify({ path: 'A.md' }),
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'invalid_idempotency_key');

  // First call creates resource
  const first = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-key-0001' },
    body: JSON.stringify({ a: 1, b: 2 }),
  });
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.id, 'note-1');
  assert.equal(first.headers.get('idempotency-replayed'), null);

  // Same key with reordered keys replays without calling handler again
  const replay = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-key-0001' },
    body: JSON.stringify({ b: 2, a: 1 }),
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('idempotency-replayed'), 'true');
  assert.deepEqual(await replay.json(), firstBody);
  assert.equal(getHits(), 1);

  // Same key with different payload returns 409
  const mismatch = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-key-0001' },
    body: JSON.stringify({ a: 9, b: 2 }),
  });
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).code, 'idempotency_key_reused');

  // 5xx releases pending lock so a retry executes cleanly
  setFail(true);
  const failed = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-retry-0002' },
    body: JSON.stringify({ retry: true }),
  });
  assert.equal(failed.status, 500);
  assert.equal(getHits(), 2);

  setFail(false);
  const retried = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-retry-0002' },
    body: JSON.stringify({ retry: true }),
  });
  assert.equal(retried.status, 201);
  assert.equal(getHits(), 3);
});

test('idempotency middleware works with Redis-like store across instances and detects in-progress', async (t) => {
  const store = new Map();
  const fakeRedis = {
    async get(k) { return store.get(k) ?? null; },
    async set(k, v, ...args) {
      if (args.includes('NX') && store.has(k)) return null;
      store.set(k, v);
      return 'OK';
    },
    async del(k) { store.delete(k); return 1; },
  };
  const { base, getHits } = await startIdemApp(t, { redis: fakeRedis });

  const first = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'redis-key-0001' },
    body: JSON.stringify({ title: 'Hello' }),
  });
  assert.equal(first.status, 201);
  assert.equal(getHits(), 1);
  assert.equal(store.size, 1);

  const second = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'redis-key-0001' },
    body: JSON.stringify({ title: 'Hello' }),
  });
  assert.equal(second.status, 201);
  assert.equal(second.headers.get('idempotency-replayed'), 'true');
  assert.equal(getHits(), 1);

  // Manually simulate in-progress lock
  const [existingKey] = [...store.keys()];
  const parsed = JSON.parse(store.get(existingKey));
  store.set(existingKey, JSON.stringify({ state: 'pending', hash: parsed.hash }));
  const inflight = await fetch(`${base}/api/cloud/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'redis-key-0001' },
    body: JSON.stringify({ title: 'Hello' }),
  });
  assert.equal(inflight.status, 409);
  assert.equal((await inflight.json()).code, 'idempotency_in_progress');
});
