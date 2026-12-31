import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { loadConfig } from '../config.js';
import { startServer } from '../server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';

const ORIGIN = 'http://localhost:5174';

function encodeMeta(payload) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, 2);
  encoding.writeVarString(enc, JSON.stringify(payload));
  return encoding.toUint8Array(enc);
}

function encodeSyncUpdate(update) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, 0);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

function encodeSyncStep1(doc) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, 0);
  syncProtocol.writeSyncStep1(enc, doc);
  return encoding.toUint8Array(enc);
}

async function createCollabTestRig(t) {
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: ORIGIN,
    CLOUD_BOOTSTRAP_TOKEN: 'bootstrap-secret-for-collab-tests-12345',
  });
  const repo = createMemoryAuthRepository();
  const mailer = createOutboxMailer();
  const rateLimitStore = createMemoryRateLimitStore();
  const vaultRepo = createMemoryVaultRepository();
  const noteObjects = createMemoryNoteObjectStore();
  const srv = await startServer({ repo, mailer, rateLimitStore, vaultRepo, noteObjects, config, port: 0 });
  if (t) t.after(() => srv.stop());
  const base = srv.base;
  const wsBase = base.replace(/^http/, 'ws');

  async function req(method, urlPath, { cookie = '', json } = {}) {
    const headers = { Origin: ORIGIN };
    if (cookie) headers.Cookie = cookie;
    if (json !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
    const setCookie = res.headers.get('set-cookie')?.split(';')[0] || '';
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, cookie: setCookie };
  }

  // Bootstrap owner (verified automatically on bootstrap)
  const ownerBoot = await req('POST', '/api/cloud/auth/bootstrap', {
    json: { bootstrapToken: 'bootstrap-secret-for-collab-tests-12345', email: 'owner@example.com', password: 'owner-password-12345' },
  });
  assert.equal(ownerBoot.status, 201);

  // Invite & create verified collaborator
  const invRes = await req('POST', '/api/cloud/auth/invitations', { cookie: ownerBoot.cookie, json: { email: 'collab@example.com' } });
  assert.equal(invRes.status, 204);
  const inviteCode = mailer.messages.findLast((m) => m.email === 'collab@example.com')?.code;
  const collabAccept = await req('POST', '/api/cloud/auth/accept-invite', {
    json: { code: inviteCode, password: 'collab-password-12345' },
  });
  assert.equal(collabAccept.status, 204);
  const collabVerifyCode = mailer.messages.findLast((m) => m.email === 'collab@example.com')?.code;
  const collabVerified = await req('POST', '/api/cloud/auth/verify-email', { json: { code: collabVerifyCode } });
  assert.equal(collabVerified.status, 200);

  return {
    base,
    wsBase,
    req,
    ownerCookie: ownerBoot.cookie,
    collabCookie: collabVerified.cookie,
    stop: srv.stop,
  };
}

function connectWsClient({ url, cookie, origin = ORIGIN }) {
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc();
    const metaQueue = [];
    let metaWaiters = [];
    const ws = new WebSocket(url, {
      headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    });
    ws.binaryType = 'arraybuffer';

    ws.on('unexpected-response', (_req, res) => {
      reject(Object.assign(new Error(`WS rejected ${res.statusCode}`), { status: res.statusCode }));
    });
    ws.on('error', (err) => reject(err));
    ws.on('open', () => {
      ws.send(encodeSyncStep1(doc));
      resolve({
        ws,
        doc,
        sendMeta: (payload) => ws.send(encodeMeta(payload)),
        nextMeta: (predicate, timeoutMs = 4000) => {
          const hitIdx = metaQueue.findIndex(predicate);
          if (hitIdx !== -1) return Promise.resolve(metaQueue.splice(hitIdx, 1)[0]);
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error('Timed out waiting for meta message')), timeoutMs);
            metaWaiters.push({ predicate, res: (m) => { clearTimeout(t); res(m); } });
          });
        },
        close: () => new Promise((res) => {
          if (ws.readyState === WebSocket.CLOSED) { res(); return; }
          ws.once('close', () => res());
          ws.close();
        }),
      });
    });

    ws.on('message', (raw) => {
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const dec = decoding.createDecoder(bytes);
      const type = decoding.readVarUint(dec);
      if (type === 0) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, 0);
        syncProtocol.readSyncMessage(dec, enc, doc, 'remote');
        if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(enc));
        }
      } else if (type === 2) {
        const msg = JSON.parse(decoding.readVarString(dec));
        const wi = metaWaiters.findIndex((w) => w.predicate(msg));
        if (wi !== -1) {
          const w = metaWaiters.splice(wi, 1)[0];
          w.res(msg);
        } else {
          metaQueue.push(msg);
        }
      }
    });

    doc.on('update', (update, originTag) => {
      if (originTag === 'remote') return;
      if (ws.readyState === WebSocket.OPEN) ws.send(encodeSyncUpdate(update));
    });
  });
}

test('collab WS rejects bad origin, unauthenticated cookie, and locked notes', async (t) => {
  const rig = await createCollabTestRig(t);

  const created = await rig.req('POST', '/api/cloud/notes', {
    cookie: rig.ownerCookie,
    json: { path: 'Team/Doc.md', content: '---\ntitle: Doc\n---\n\nHello\n' },
  });
  const noteId = created.body.note.id;

  await assert.rejects(
    () => connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${noteId}`, cookie: rig.ownerCookie, origin: 'https://evil.example' }),
    (err) => err.status === 403,
  );
  await assert.rejects(
    () => connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${noteId}`, cookie: '' }),
    (err) => err.status === 401,
  );

  const locked = await rig.req('POST', '/api/cloud/notes', {
    cookie: rig.ownerCookie,
    json: { path: 'Team/Secret.md', content: '---\nmonos-e2ee: v1\n---\n\n-----BEGIN MONOS E2EE NOTE-----\nYWJj\n-----END MONOS E2EE NOTE-----\n' },
  });
  await assert.rejects(
    () => connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${locked.body.note.id}`, cookie: rig.ownerCookie }),
    (err) => err.status === 423,
  );
});

test('collab WS merges concurrent edits from two users, protects seeding, enforces read-only, and preserves frontmatter', async (t) => {
  const rig = await createCollabTestRig(t);

  const noteRes = await rig.req('POST', '/api/cloud/notes', {
    cookie: rig.ownerCookie,
    json: { path: 'Shared/Plan.md', content: '---\ntitle: Plan\ntags: ["team"]\n---\n\nInitial\n' },
  });
  const noteId = noteRes.body.note.id;

  // Read-only share first.
  const shareRo = await rig.req('POST', '/api/cloud/notes', { cookie: rig.ownerCookie, json: { path: 'SharedRO/ReadOnly.md', content: '---\ntitle: RO\n---\n\nBase' } });
  const roShare = await rig.req('POST', '/api/cloud/shares/folders', {
    cookie: rig.ownerCookie,
    json: { folderPath: 'SharedRO', email: 'collab@example.com', permission: 'read' },
  });
  assert.equal(roShare.status, 201);

  const ownerRo = await connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${shareRo.body.note.id}`, cookie: rig.ownerCookie });
  const initOwnerRo = await ownerRo.nextMeta((m) => m.type === 'init');
  assert.equal(initOwnerRo.shouldSeed, true);
  ownerRo.doc.getText('content').insert(0, 'Base');
  ownerRo.sendMeta({ type: 'seeded' });

  const collabRo = await connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${shareRo.body.note.id}&shareId=${roShare.body.id}`, cookie: rig.collabCookie });
  const initCollabRo = await collabRo.nextMeta((m) => m.type === 'init');
  assert.equal(initCollabRo.permission, 'read');
  collabRo.doc.getText('content').insert(0, 'HACKED-');
  collabRo.sendMeta({ type: 'checkpoint', body: 'HACKED' });
  collabRo.sendMeta({ type: 'title', title: 'HACKED TITLE' });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ownerRo.doc.getText('content').toString(), 'Base', 'read-only collaborator must not mutate room doc');
  const roCheck = await rig.req('GET', `/api/cloud/notes/${shareRo.body.note.id}`, { cookie: rig.ownerCookie });
  assert.match(roCheck.body.note.content, /title: RO/);
  await ownerRo.close();
  await collabRo.close();

  // Read-write simultaneous join (seed race protection + CRDT merge).
  const rwShare = await rig.req('POST', '/api/cloud/shares/folders', {
    cookie: rig.ownerCookie,
    json: { folderPath: 'Shared', email: 'collab@example.com', permission: 'write' },
  });
  assert.equal(rwShare.status, 201);

  const [c1, c2] = await Promise.all([
    connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${noteId}`, cookie: rig.ownerCookie }),
    connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${noteId}&shareId=${rwShare.body.id}`, cookie: rig.collabCookie }),
  ]);
  const [m1, m2] = await Promise.all([c1.nextMeta((m) => m.type === 'init'), c2.nextMeta((m) => m.type === 'init')]);
  const seederCount = [m1.shouldSeed, m2.shouldSeed].filter(Boolean).length;
  assert.equal(seederCount, 1, 'exactly one client must be assigned initial seeding');

  const seeder = m1.shouldSeed ? c1 : c2;
  const follower = m1.shouldSeed ? c2 : c1;
  seeder.doc.getText('content').insert(0, 'Initial');
  seeder.sendMeta({ type: 'seeded' });
  await follower.nextMeta((m) => m.type === 'init' && m.seeded === true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(follower.doc.getText('content').toString(), 'Initial');

  // Simultaneous non-overlapping edits merge cleanly.
  c1.doc.getText('content').insert(0, '[A] ');
  c2.doc.getText('content').insert(c2.doc.getText('content').length, ' [B]');
  await new Promise((r) => setTimeout(r, 150));
  const merged = c1.doc.getText('content').toString();
  assert.equal(merged, '[A] Initial [B]');
  assert.equal(c2.doc.getText('content').toString(), '[A] Initial [B]');

  // Checkpoint persists body while preserving YAML frontmatter.
  const savedPromise = c2.nextMeta((m) => m.type === 'saved');
  c1.sendMeta({ type: 'checkpoint', body: merged });
  const savedMeta = await savedPromise;
  assert.ok(savedMeta.version);

  const readBack = await rig.req('GET', `/api/cloud/notes/${noteId}`, { cookie: rig.ownerCookie });
  assert.match(readBack.body.note.content, /^---\ntitle: Plan\ntags: \["team"\]\n---\n/);
  assert.match(readBack.body.note.content, /\[A\] Initial \[B\]/);

  // Real-time title sync from write collaborator to owner.
  const titleChangedPromise = c1.nextMeta((m) => m.type === 'title_changed');
  c2.sendMeta({ type: 'title', title: 'Updated Plan' });
  const titleMeta = await titleChangedPromise;
  assert.equal(titleMeta.title, 'Updated Plan');
  const readTitle = await rig.req('GET', `/api/cloud/notes/${noteId}`, { cookie: rig.ownerCookie });
  assert.match(readTitle.body.note.content, /title:\s*"?Updated Plan"?/);

  await c1.close();
  await c2.close();
});

test('collab WS supports noteShareId with comment (read-only mutations) and write roles', async (t) => {
  const rig = await createCollabTestRig(t);
  const created = await rig.req('POST', '/api/cloud/notes', {
    cookie: rig.ownerCookie,
    json: { path: 'Single/Spec.md', content: '---\ntitle: Direct Spec\n---\n\nBase body\n' },
  });
  const noteId = created.body.note.id;

  const commentShare = await rig.req('POST', `/api/cloud/notes/${noteId}/collaborators`, {
    cookie: rig.ownerCookie,
    json: { email: 'collab@example.com', permission: 'comment' },
  });
  assert.equal(commentShare.status, 201);
  const noteShareId = commentShare.body.id;

  const ownerWs = await connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${noteId}`, cookie: rig.ownerCookie });
  const commenterWs = await connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${noteId}&noteShareId=${noteShareId}`, cookie: rig.collabCookie });
  const [mOwner, mCommenter] = await Promise.all([
    ownerWs.nextMeta((m) => m.type === 'init'),
    commenterWs.nextMeta((m) => m.type === 'init'),
  ]);
  assert.equal(mCommenter.permission, 'comment');
  assert.equal(mOwner.shouldSeed, true);

  ownerWs.doc.getText('content').insert(0, 'Base body');
  ownerWs.sendMeta({ type: 'seeded' });
  await commenterWs.nextMeta((m) => m.type === 'init' && m.seeded === true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(commenterWs.doc.getText('content').toString(), 'Base body');

  // Commenter mutation attempts are rejected/ignored by the server.
  commenterWs.doc.getText('content').insert(0, 'DENIED ');
  commenterWs.sendMeta({ type: 'title', title: 'Should Not Change' });
  commenterWs.sendMeta({ type: 'checkpoint', body: 'DENIED' });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ownerWs.doc.getText('content').toString(), 'Base body');
  const checkAfterCommenter = await rig.req('GET', `/api/cloud/notes/${noteId}`, { cookie: rig.ownerCookie });
  assert.match(checkAfterCommenter.body.note.content, /title:\s*"?Direct Spec"?/);

  await commenterWs.close();

  // Upgrade to write and verify live edit + title sync.
  const upgraded = await rig.req('PATCH', `/api/cloud/notes/${noteId}/collaborators/${noteShareId}`, {
    cookie: rig.ownerCookie,
    json: { permission: 'write' },
  });
  assert.equal(upgraded.status, 200);
  const writerWs = await connectWsClient({ url: `${rig.wsBase}/api/cloud/collab?noteId=${noteId}&noteShareId=${noteShareId}`, cookie: rig.collabCookie });
  const mWriter = await writerWs.nextMeta((m) => m.type === 'init');
  assert.equal(mWriter.permission, 'write');
  await new Promise((r) => setTimeout(r, 100));
  writerWs.doc.getText('content').insert(writerWs.doc.getText('content').length, ' + Edited');
  const titlePromise = ownerWs.nextMeta((m) => m.type === 'title_changed');
  writerWs.sendMeta({ type: 'title', title: 'Renamed Direct Spec' });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ownerWs.doc.getText('content').toString(), 'Base body + Edited');
  assert.equal((await titlePromise).title, 'Renamed Direct Spec');

  await ownerWs.close();
  await writerWs.close();
});
