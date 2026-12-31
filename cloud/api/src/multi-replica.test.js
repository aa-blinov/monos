import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { loadConfig } from './config.js';
import { startServer } from './server.js';
import { createPostgresClient } from './db/client.js';
import { createDrizzleAuthRepository } from './db/repositories/auth-repository.js';
import { createDrizzleVaultRepository } from './db/repositories/vault-repository.js';
import { createS3NoteObjectStore } from './adapters/s3-note-object-store.js';
import { createRedisClients } from './adapters/redis-client.js';
import { createRedisRateLimitStore } from './adapters/redis-rate-limit-store.js';
import { createRedisLockSessionStore } from './adapters/redis-lock-session-store.js';
import { createRedisPubSub } from './adapters/redis-pubsub.js';
import { createOutboxMailer } from '../support/outbox-mailer.js';
import { createApp } from './app.js';

const PG_URL = process.env.TEST_DATABASE_URL || '';
const REDIS_URL = process.env.TEST_REDIS_URL || '';
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT || '';

const MSG_SYNC = 0;
const MSG_META = 2;

function waitForWsOpen(ws) {
  return new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

function sendMeta(ws, payload) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_META);
  encoding.writeVarString(enc, JSON.stringify(payload));
  ws.send(encoding.toUint8Array(enc));
}

function sendYjsUpdate(ws, update) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_SYNC);
  syncProtocol.writeUpdate(enc, update);
  ws.send(encoding.toUint8Array(enc));
}

function attachYjsClient(ws, doc) {
  const state = { init: null, peers: [], resolveSeeded: null, resolveText: null };
  ws.on('message', (raw, isBinary) => {
    if (!isBinary) return;
    const dec = decoding.createDecoder(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.readSyncMessage(dec, enc, doc, 'server');
      if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
      if (state.resolveText) state.resolveText(doc.getText('body').toString());
    } else if (type === MSG_META) {
      const msg = JSON.parse(decoding.readVarString(dec));
      if (msg.type === 'init') {
        state.init = msg;
        state.peers = msg.peers || [];
        if (msg.shouldSeed) {
          doc.transact(() => {
            doc.getText('body').insert(0, msg.initialBody || '');
          }, 'seed');
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, MSG_SYNC);
          syncProtocol.writeUpdate(enc, Y.encodeStateAsUpdate(doc));
          ws.send(encoding.toUint8Array(enc));
          sendMeta(ws, { type: 'seeded' });
        }
        state.resolveSeeded?.(msg);
      } else if (msg.type === 'peers') {
        state.peers = msg.peers || [];
      }
    }
  });
  return state;
}

async function waitUntil(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for condition');
}

async function bootReplica({ instanceId, pgClient, s3Store, origin, bootstrapToken }) {
  const redisClients = createRedisClients({ url: REDIS_URL });
  const pubsub = createRedisPubSub({ command: redisClients.command, subscriber: redisClients.subscriber });
  const lockStore = createRedisLockSessionStore({ redis: redisClients.command });
  const rateLimitStore = createRedisRateLimitStore({ redis: redisClients.command });
  const authRepo = createDrizzleAuthRepository(pgClient);
  const vaultRepo = createDrizzleVaultRepository(pgClient, { lockSessionStore: lockStore });
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: bootstrapToken,
  });

  const app = createApp({
    repo: authRepo,
    mailer: createOutboxMailer(),
    rateLimitStore,
    vaultRepo,
    noteObjects: s3Store,
    config,
    pubsub,
    redis: redisClients.command,
    instanceId,
    readinessCheck: async () => {
      await Promise.all([pgClient.ping(), redisClients.ping(), s3Store.ping()]);
    },
  });

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => {
      app.locals.attachCollab(listener);
      resolve(listener);
    });
  });
  const port = server.address().port;
  return {
    base: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}`,
    app,
    async stop() {
      app.locals.closeCollab?.();
      app.locals.closeEvents?.();
      await new Promise((r) => {
        server.close(r);
        server.closeAllConnections?.();
      });
      await app.locals.closeMcp?.();
      await pubsub.close();
      await redisClients.close();
    },
  };
}

test('two API replicas share Postgres, S3, Redis lock sessions, SSE events, Yjs collab, and rate limits', { skip: !PG_URL || !REDIS_URL || !S3_ENDPOINT }, async (t) => {
  const origin = 'http://127.0.0.1:5174';
  const bootstrapToken = 'multi-replica-boot-token';
  const pgClient = createPostgresClient({ connectionString: PG_URL, max: 10 });
  await pgClient.migrate();
  await pgClient.pool.query(`
    TRUNCATE TABLE
      users, codes, sessions, mcp_tokens, mcp_api_tokens, mcp_audit_log,
      vaults, notes, note_versions, trashed_notes, folders, folder_configs,
      attachments, attachment_trash, note_index, vault_kv, app_kv,
      push_subscriptions, sent_reminders, note_shares, folder_shares,
      inbound_email_tokens, attachment_text, note_comments,
      folder_public_shares, notifications, note_user_shares
    RESTART IDENTITY CASCADE
  `);

  const s3Store = createS3NoteObjectStore({
    endpoint: S3_ENDPOINT,
    region: 'us-east-1',
    bucket: `monos-replica-${Date.now()}`,
    accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID || 'monos',
    secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY || 'monos-secret',
    forcePathStyle: true,
  });
  await s3Store.ensureBucket();

  const cleanupRedis = createRedisClients({ url: REDIS_URL });
  await cleanupRedis.command.flushdb();

  const replicaA = await bootReplica({ instanceId: 'replica-a', pgClient, s3Store, origin, bootstrapToken });
  const replicaB = await bootReplica({ instanceId: 'replica-b', pgClient, s3Store, origin, bootstrapToken });
  t.after(async () => {
    await replicaA.stop();
    await replicaB.stop();
    await cleanupRedis.close();
    s3Store.close();
    await pgClient.close();
  });

  const req = async (replica, method, urlPath, { body, headers = {} } = {}) => {
    const res = await fetch(`${replica.base}${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Origin: origin,
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, headers: res.headers, json, text };
  };

  // 1. Distinct readiness probes.
  const readyA = await req(replicaA, 'GET', '/api/cloud/ready');
  const readyB = await req(replicaB, 'GET', '/api/cloud/ready');
  assert.equal(readyA.status, 200);
  assert.equal(readyB.status, 200);
  assert.equal(readyA.json.instanceId, 'replica-a');
  assert.equal(readyB.json.instanceId, 'replica-b');

  // 2. Auth on Replica A, read/write note on Replica B.
  const boot = await req(replicaA, 'POST', '/api/cloud/auth/bootstrap', {
    body: { bootstrapToken, email: 'owner@replica.test', password: 'StrongPassword!123' },
  });
  assert.equal(boot.status, 201);
  const ownerCookie = boot.headers.get('set-cookie').split(';')[0];
  const ownerHeaders = { Cookie: ownerCookie };

  const memberRes = await req(replicaA, 'POST', '/api/cloud/auth/admin/users', {
    headers: ownerHeaders,
    body: { email: 'bob@replica.test', password: 'StrongPassword!456' },
  });
  assert.equal(memberRes.status, 201);
  const bobLogin = await req(replicaB, 'POST', '/api/cloud/auth/login', {
    body: { email: 'bob@replica.test', password: 'StrongPassword!456' },
  });
  assert.equal(bobLogin.status, 200);
  const bobCookie = bobLogin.headers.get('set-cookie').split(';')[0];

  // 3. Open SSE stream on Replica B, create a note on Replica A -> Replica B receives vault_changed.
  const sseController = new AbortController();
  t.after(() => sseController.abort());
  const sseRes = await fetch(`${replicaB.base}/api/cloud/events`, {
    headers: { Cookie: ownerCookie },
    signal: sseController.signal,
  });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let sseBuf = '';
  const readLoop = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
      }
    } catch { /* aborted */ }
  })();
  await waitUntil(() => sseBuf.includes(': connected'));
  // Small yield so Redis subscriber finishes registering channel across replicas.
  await new Promise((r) => setTimeout(r, 80));

  const created = await req(replicaA, 'POST', '/api/cloud/notes', {
    headers: ownerHeaders,
    body: { path: 'Shared.md', content: '# Shared\n\nInitial line' },
  });
  assert.equal(created.status, 201);
  const noteId = created.json.note.id;
  await waitUntil(() => sseBuf.includes(noteId));
  sseController.abort();
  await readLoop;

  // Read on Replica B.
  const readOnB = await req(replicaB, 'GET', `/api/cloud/notes/${noteId}`, { headers: ownerHeaders });
  assert.equal(readOnB.status, 200);
  assert.match(readOnB.json.note.content, /Initial line/);

  // 4. Lock note on Replica A, read unlocked content on Replica B via Redis lock sessions.
  const lockNote = await req(replicaA, 'POST', '/api/cloud/notes', {
    headers: ownerHeaders,
    body: { path: 'Secret.md', content: '# Secret\n\nTop secret body' },
  });
  assert.equal(lockNote.status, 201);
  const locked = await req(replicaA, 'POST', `/api/cloud/notes/${lockNote.json.note.id}/lock`, {
    headers: ownerHeaders,
    body: { passphrase: 'vault-password' },
  });
  assert.equal(locked.status, 200);
  const readSecretB = await req(replicaB, 'GET', `/api/cloud/notes/${lockNote.json.note.id}`, { headers: ownerHeaders });
  assert.equal(readSecretB.status, 200);
  assert.equal(readSecretB.json.note.unlocked, true);
  assert.match(readSecretB.json.note.content, /Top secret body/);

  // 5. Cross-replica real-time Yjs WebSocket collab: owner on A, Bob on B.
  const shareRes = await req(replicaA, 'POST', `/api/cloud/notes/${noteId}/collaborators`, {
    headers: ownerHeaders,
    body: { email: 'bob@replica.test', permission: 'write' },
  });
  assert.equal(shareRes.status, 201);
  const noteShareId = shareRes.json.id;

  const docA = new Y.Doc();
  const wsA = new WebSocket(`${replicaA.wsBase}/api/cloud/collab?noteId=${noteId}`, {
    headers: { Origin: origin, Cookie: ownerCookie },
  });
  const clientA = attachYjsClient(wsA, docA);
  t.after(() => wsA.close());
  await waitForWsOpen(wsA);
  await waitUntil(() => Boolean(clientA.init?.shouldSeed));

  const docB = new Y.Doc();
  const wsB = new WebSocket(`${replicaB.wsBase}/api/cloud/collab?noteId=${noteId}&noteShareId=${noteShareId}`, {
    headers: { Origin: origin, Cookie: bobCookie },
  });
  const clientB = attachYjsClient(wsB, docB);
  t.after(() => wsB.close());
  await waitForWsOpen(wsB);

  await waitUntil(() => docB.getText('body').toString().includes('Initial line'));
  await waitUntil(() => clientA.peers.length === 2 && clientB.peers.length === 2);

  // Push edit from Replica A -> Replica B receives exact live update.
  let diff = null;
  docA.on('update', (u, orig) => { if (orig === 'local-edit') diff = u; });
  docA.transact(() => {
    docA.getText('body').insert(docA.getText('body').length, ' + from A');
  }, 'local-edit');
  sendYjsUpdate(wsA, diff);
  await waitUntil(() => docB.getText('body').toString().includes('Initial line + from A'));

  // 6. Distributed auth rate limit shared across Replica A + Replica B (5 max per 15m).
  const statuses = [];
  for (let i = 0; i < 6; i += 1) {
    const target = i % 2 === 0 ? replicaA : replicaB;
    const res = await req(target, 'POST', '/api/cloud/auth/login', {
      body: { email: 'nobody@replica.test', password: 'WrongPassword!123' },
    });
    statuses.push(res.status);
  }
  assert.deepEqual(statuses.slice(0, 4), [401, 401, 401, 401]);
  // The bootstrap + bob login already hit different paths; 6 hits on POST /login hits 429 on 6th.
  assert.equal(statuses[5], 429);
});
