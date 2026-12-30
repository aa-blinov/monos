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

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function startFixture(t) {
  const origin = 'http://127.0.0.1:5174';
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: 'test-bootstrap-token-123456',
  });
  const mailer = createOutboxMailer();
  const app = createApp({
    repo: createMemoryAuthRepository(),
    mailer,
    rateLimitStore: createMemoryRateLimitStore(),
    vaultRepo: createMemoryVaultRepository(),
    noteObjects: createMemoryNoteObjectStore(),
    config,
    clock: () => 1_760_000_000_000,
  });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => {
    app.locals.closeEvents?.();
    server.close(r);
  }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (method, urlPath, { body, rawBody, contentType, headers = {} } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(rawBody !== undefined
          ? { 'Content-Type': contentType || 'application/octet-stream' }
          : body !== undefined
            ? { 'Content-Type': 'application/json' }
            : {}),
        Origin: origin,
        ...headers,
      },
      body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html/binary */ }
    return { status: res.status, headers: res.headers, text, json };
  };
  const boot = await req('POST', '/api/cloud/auth/bootstrap', {
    body: { bootstrapToken: 'test-bootstrap-token-123456', email: 'alice@example.com', password: 'StrongPassword!123' },
  });
  const cookie = boot.headers.get('set-cookie').split(';')[0];
  return { req, headers: { Cookie: cookie }, mailer, origin, base };
}

test('public share serves safe HTML + referenced asset only, blocks unreferenced assets, and supports revocation', async (t) => {
  const f = await startFixture(t);
  const created = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Public/Hello.md', content: '# Shared\n\n![ok](_attachments/pic.png)\n\n<script>alert(1)</script>' },
  });
  assert.equal(created.status, 201);
  const noteId = created.json.note.id;

  const up1 = await f.req('POST', `/api/cloud/attachments?noteId=${noteId}&name=pic.png`, {
    headers: f.headers,
    rawBody: TINY_PNG,
    contentType: 'image/png',
  });
  assert.equal(up1.status, 201);

  const up2 = await f.req('POST', `/api/cloud/attachments?noteId=${noteId}&name=secret.png`, {
    headers: f.headers,
    rawBody: TINY_PNG,
    contentType: 'image/png',
  });
  assert.equal(up2.status, 201);

  const share = await f.req('POST', `/api/cloud/notes/${noteId}/share`, {
    headers: f.headers,
    body: {},
  });
  assert.equal(share.status, 201);
  assert.ok(share.json.token);

  const page = await f.req('GET', `/s/${share.json.token}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Shared<\/h1>/);
  assert.doesNotMatch(page.text, /<script>alert\(1\)<\/script>/);
  assert.match(page.text, /\/s\/.*\/asset\/pic\.png/);

  const goodAsset = await f.req('GET', `/s/${share.json.token}/asset/pic.png`);
  assert.equal(goodAsset.status, 200);
  assert.equal(goodAsset.headers.get('content-type'), 'image/png');

  const badAsset = await f.req('GET', `/s/${share.json.token}/asset/secret.png`);
  assert.equal(badAsset.status, 404);

  await f.req('DELETE', `/api/cloud/notes/${noteId}/share`, { headers: f.headers });
  const gone = await f.req('GET', `/s/${share.json.token}`);
  assert.equal(gone.status, 404);
});

test('tasks API, toggle-task, clip with screenshot+images, and inbound email with attachment work end-to-end', async (t) => {
  const f = await startFixture(t);
  const noteRes = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Work/Tasks.md', content: '---\ntitle: "Tasks"\ntodo: true\ndue: 2025-10-13T10:00\n---\n\n- [ ] First task\n- [x] Done task\n' },
  });
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.json.note.id;

  const tasks = await f.req('GET', '/api/cloud/tasks', { headers: f.headers });
  assert.equal(tasks.status, 200);
  assert.equal(tasks.json.items.length, 1);
  assert.equal(tasks.json.counts.openChecklists, 1);

  const lineIndex = tasks.json.items[0].tasks.find((item) => !item.checked).lineIndex;
  const toggled = await f.req('POST', `/api/cloud/notes/${noteId}/toggle-task`, {
    headers: f.headers,
    body: { lineIndex, checked: true },
  });
  assert.equal(toggled.status, 200);

  const dataUrl = `data:image/png;base64,${TINY_PNG.toString('base64')}`;
  const clipped = await f.req('POST', '/api/cloud/clip', {
    headers: f.headers,
    body: {
      title: 'Saved Article',
      folder: 'Clips',
      sourceUrl: 'https://example.com',
      html: '<h2>Hello</h2><p><img src="https://example.com/a.png" alt="pic"></p>',
      screenshotDataUrl: dataUrl,
      images: [{ url: 'https://example.com/a.png', name: 'a.png', dataUrl }],
    },
  });
  assert.equal(clipped.status, 201);
  assert.equal(clipped.json.attachmentsSaved, 2);

  const emailCfg = await f.req('PUT', '/api/cloud/inbound-email', {
    headers: f.headers,
    body: { enabled: true, folder: 'Inbox' },
  });
  assert.equal(emailCfg.status, 200);
  assert.ok(emailCfg.json.token);

  const received = await f.req('POST', `/api/cloud/inbound-email/receive/${emailCfg.json.token}`, {
    body: {
      from: 'news@example.com',
      subject: 'Digest',
      text: 'Weekly update',
      attachments: [{ filename: 'shot.png', contentBase64: TINY_PNG.toString('base64') }],
    },
  });
  assert.equal(received.status, 201);
  assert.equal(received.json.attachmentsSaved, 1);
});

test('Web Clipper Bearer token auth works across folders, clipping with extension CORS, and revocation', async (t) => {
  const f = await startFixture(t);
  const created = await f.req('POST', '/api/cloud/mcp/tokens', {
    headers: f.headers,
    body: { name: 'Clipper' },
  });
  assert.equal(created.status, 201);
  const { token, record } = created.json;
  assert.ok(token);
  assert.ok(record?.id);

  const folders = await f.req('GET', '/api/cloud/clip/folders', {
    headers: { Authorization: `Bearer ${token}`, Origin: 'chrome-extension://abcdef' },
  });
  assert.equal(folders.status, 200);
  assert.equal(folders.headers.get('access-control-allow-origin'), 'chrome-extension://abcdef');

  const clipped = await f.req('POST', '/api/cloud/clip', {
    headers: { Authorization: `Bearer ${token}`, Origin: 'chrome-extension://abcdef' },
    body: {
      title: 'Bearer Clip',
      folder: 'Clips',
      sourceUrl: 'https://example.com/bearer',
      html: '<p>Saved via token</p>',
    },
  });
  assert.equal(clipped.status, 201);
  assert.equal(clipped.headers.get('access-control-allow-origin'), 'chrome-extension://abcdef');
  assert.ok(clipped.json.id);

  const revoked = await f.req('DELETE', `/api/cloud/mcp/tokens/${record.id}`, { headers: f.headers });
  assert.equal(revoked.status, 200);

  const denied = await f.req('GET', '/api/cloud/clip/folders', {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(denied.status, 401);
});

test('public share serves spaced/Cyrillic attachments + PDF links, handles %, and inbound email sanitizes macOS colons', async (t) => {
  const f = await startFixture(t);
  const created = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: {
      path: 'Public/Media.md',
      content: '# Media\n\n![pic](_attachments/%D1%84%D0%BE%D1%82%D0%BE%20%D1%82%D0%B5%D1%81%D1%82%D0%B0.png)\n\n[doc](_attachments/doc.pdf)\n\n![pct](https://example.com/100%_chart.png)\n',
    },
  });
  assert.equal(created.status, 201);
  const noteId = created.json.note.id;

  const upImg = await f.req('POST', `/api/cloud/attachments?noteId=${noteId}&name=${encodeURIComponent('фото теста.png')}`, {
    headers: f.headers,
    rawBody: TINY_PNG,
    contentType: 'image/png',
  });
  assert.equal(upImg.status, 201);
  const upPdf = await f.req('POST', `/api/cloud/attachments?noteId=${noteId}&name=doc.pdf`, {
    headers: f.headers,
    rawBody: Buffer.from('%PDF-1.4\n'),
    contentType: 'application/pdf',
  });
  assert.equal(upPdf.status, 201);

  const share = await f.req('POST', `/api/cloud/notes/${noteId}/share`, { headers: f.headers, body: {} });
  assert.equal(share.status, 201);
  const page = await f.req('GET', `/s/${share.json.token}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /\/s\/.*\/asset\/doc\.pdf/);

  const cyrAsset = await f.req('GET', `/s/${share.json.token}/asset/${encodeURIComponent('фото теста.png')}`);
  assert.equal(cyrAsset.status, 200);
  const pdfAsset = await f.req('GET', `/s/${share.json.token}/asset/doc.pdf`);
  assert.equal(pdfAsset.status, 200);

  // Inbound email with colon in macOS screenshot filename succeeds cleanly.
  const emailCfg = await f.req('PUT', '/api/cloud/inbound-email', { headers: f.headers, body: { enabled: true, folder: 'Inbox' } });
  const received = await f.req('POST', `/api/cloud/inbound-email/receive/${emailCfg.json.token}`, {
    body: {
      from: 'a@example.com',
      subject: 'Mac Shot',
      text: 'body',
      attachments: [{ filename: 'Screenshot 2026-12-30 at 12:30:00.png', contentBase64: TINY_PNG.toString('base64') }],
    },
  });
  assert.equal(received.status, 201);
  assert.equal(received.json.attachmentsSaved, 1);

  // SSRF push subscribe endpoint rejected cleanly.
  const badPush = await f.req('POST', '/api/cloud/push/subscribe', {
    headers: f.headers,
    body: { endpoint: 'https://127.0.0.1/internal', keys: { p256dh: 'abcdefghijkl', auth: '12345678' } },
  });
  assert.equal(badPush.status, 400);
});
