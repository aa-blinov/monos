import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';
import { asyncProxy } from '../../support/async-proxy.js';

test('Cloud API works cleanly when every repository and object-store method returns a Promise', async (t) => {
  const origin = 'http://127.0.0.1:5174';
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: 'async-proxy-test-token-123',
  });
  let nowMs = 1_760_000_000_000;
  const app = createApp({
    repo: asyncProxy(createMemoryAuthRepository()),
    mailer: createOutboxMailer(),
    rateLimitStore: asyncProxy(createMemoryRateLimitStore()),
    vaultRepo: asyncProxy(createMemoryVaultRepository({ supportsIndex: true })),
    noteObjects: asyncProxy(createMemoryNoteObjectStore()),
    config,
    clock: () => nowMs,
  });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => {
    app.locals.closeEvents?.();
    server.close(r);
  }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (method, urlPath, { body, headers = {} } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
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

  const boot = await req('POST', '/api/cloud/auth/bootstrap', {
    body: { bootstrapToken: 'async-proxy-test-token-123', email: 'owner@async.test', password: 'StrongPassword!123' },
  });
  assert.equal(boot.status, 201);
  const auth = { Cookie: boot.headers.get('set-cookie').split(';')[0] };

  const created = await req('POST', '/api/cloud/notes', {
    headers: auth,
    body: { path: 'Alpha.md', content: '# Alpha\n\nHello async world [[Ghost]]\n' },
  });
  assert.equal(created.status, 201);
  const noteId = created.json.note.id;

  const dup = await req('POST', `/api/cloud/notes/${noteId}/duplicate`, { headers: auth, body: { suffix: 'copy' } });
  assert.equal(dup.status, 201);

  const locked = await req('POST', `/api/cloud/notes/${noteId}/lock`, { headers: auth, body: { passphrase: 'secret' } });
  assert.equal(locked.status, 200);

  const readUnlocked = await req('GET', `/api/cloud/notes/${noteId}`, { headers: auth });
  assert.equal(readUnlocked.status, 200);
  assert.equal(readUnlocked.json.note.unlocked, true);

  const search = await req('POST', '/api/cloud/search', { headers: auth, body: { query: 'async' } });
  assert.equal(search.status, 200);
  assert.ok(search.json.results.length >= 1);

  const maint = await req('GET', '/api/cloud/notes/maintenance', { headers: auth });
  assert.equal(maint.status, 200);

  const comment = await req('POST', `/api/cloud/notes/${dup.json.id}/comments`, { headers: auth, body: { body: 'Async comment' } });
  assert.equal(comment.status, 201);

  const pub = await req('POST', `/api/cloud/notes/${dup.json.id}/share`, { headers: auth, body: { password: 'pw', lang: 'en' } });
  assert.equal(pub.status, 201);
  const pubPage = await req('GET', `/s/${pub.json.token}`);
  assert.equal(pubPage.status, 401);

  const tree = await req('GET', '/api/cloud/tree', { headers: auth });
  assert.equal(tree.status, 200);

  const gc = await app.locals.runGarbageCollection();
  assert.ok(gc);
  assert.equal(typeof gc.authPruned?.removedSessions, 'number');
  assert.equal(typeof gc.authPruned?.removedOAuthTokens, 'number');
  assert.equal(typeof gc.authPruned?.removedOAuthClients, 'number');
});
