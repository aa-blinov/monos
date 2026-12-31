import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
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

async function startFixture(t, { clock = () => 1_760_000_000_000 } = {}) {
  const origin = 'http://127.0.0.1:5174';
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: 'test-bootstrap-token-123456',
  });
  const mailer = createOutboxMailer();
  const vaultRepo = createMemoryVaultRepository();
  const app = createApp({
    repo: createMemoryAuthRepository(),
    mailer,
    rateLimitStore: createMemoryRateLimitStore(),
    vaultRepo,
    noteObjects: createMemoryNoteObjectStore(),
    config,
    clock,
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
  return { req, headers: { Cookie: cookie }, mailer, origin, base, vaultRepo };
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

test('threaded comments, @mention SSE, shared-folder notes/attachments, public section mini-site, and duplicate copy', async (t) => {
  const f = await startFixture(t);

  // Create verified second user (bob@example.com)
  const inv = await f.req('POST', '/api/cloud/auth/invitations', { headers: f.headers, body: { email: 'bob@example.com' } });
  assert.equal(inv.status, 204);
  const invCode = f.mailer.messages.findLast((m) => m.email === 'bob@example.com')?.code;
  const acc = await f.req('POST', '/api/cloud/auth/accept-invite', { body: { code: invCode, password: 'BobPassword!12345' } });
  assert.equal(acc.status, 204);
  const verCode = f.mailer.messages.findLast((m) => m.email === 'bob@example.com')?.code;
  const ver = await f.req('POST', '/api/cloud/auth/verify-email', { body: { code: verCode } });
  assert.equal(ver.status, 200);
  const bobHeaders = { Cookie: ver.headers.get('set-cookie').split(';')[0] };

  // Seed a folder with index, child page, locked page, and referenced/unreferenced assets.
  const idx = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Docs/index.md', content: '# Handbook\n\nSee [[Guide|Read Guide]] and ![pic](_attachments/ok.png)\n' },
  });
  assert.equal(idx.status, 201);
  const idxId = idx.json.note.id;
  await f.req('POST', `/api/cloud/attachments?noteId=${idxId}&name=ok.png`, {
    headers: f.headers, rawBody: TINY_PNG, contentType: 'image/png',
  });
  await f.req('POST', `/api/cloud/attachments?noteId=${idxId}&name=unlisted.png`, {
    headers: f.headers, rawBody: TINY_PNG, contentType: 'image/png',
  });
  const guide = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Docs/Sub/Guide.md', content: '# Guide\n\nStep by step\n' },
  });
  assert.equal(guide.status, 201);
  const guideId = guide.json.note.id;
  await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Docs/Secret.md', content: '---\nmonos-e2ee: v1\n---\n\n-----BEGIN MONOS E2EE NOTE-----\ncipher\n-----END MONOS E2EE NOTE-----\n' },
  });

  // Share Docs read-write with Bob.
  const share = await f.req('POST', '/api/cloud/shares/folders', {
    headers: f.headers,
    body: { folderPath: 'Docs', email: 'bob@example.com', permission: 'write' },
  });
  assert.equal(share.status, 201);
  const shareId = share.json.id;

  // Owner readNote exposes sharedWith.
  const ownerRead = await f.req('GET', `/api/cloud/notes/${idxId}`, { headers: f.headers });
  assert.equal(ownerRead.status, 200);
  assert.equal(ownerRead.json.note.sharedWith?.length, 1);
  assert.equal(ownerRead.json.note.sharedWith[0].email, 'bob@example.com');

  // Bob creates a note and accesses scoped attachment inside shared folder.
  const bobNote = await f.req('POST', `/api/cloud/shared/${shareId}/notes`, {
    headers: bobHeaders,
    body: { title: 'Bob Note', content: 'Hello from Bob' },
  });
  assert.equal(bobNote.status, 201);
  const bobAttOk = await f.req('GET', `/api/cloud/shared/${shareId}/attachments/raw?path=${encodeURIComponent('Docs/_attachments/ok.png')}`, { headers: bobHeaders });
  assert.equal(bobAttOk.status, 200);
  const bobAttBad = await f.req('GET', `/api/cloud/shared/${shareId}/attachments/raw?path=${encodeURIComponent('Private/_attachments/x.png')}`, { headers: bobHeaders });
  assert.equal(bobAttBad.status, 404);

  // Threaded comments + resolve + @mention + openCommentsCount.
  const c1 = await f.req('POST', `/api/cloud/shared/${shareId}/notes/${idxId}/comments`, {
    headers: bobHeaders,
    body: { quote: 'Handbook', body: 'Hey @alice@example.com please check this' },
  });
  assert.equal(c1.status, 201);
  const ownerBeforeResolve = await f.req('GET', `/api/cloud/notes/${idxId}`, { headers: f.headers });
  assert.equal(ownerBeforeResolve.json.note.openCommentsCount, 1);
  const bobBeforeResolve = await f.req('GET', `/api/cloud/shared/${shareId}/notes/${idxId}`, { headers: bobHeaders });
  assert.equal(bobBeforeResolve.json.note.openCommentsCount, 1);

  const reply = await f.req('POST', `/api/cloud/notes/${idxId}/comments`, {
    headers: f.headers,
    body: { parentId: c1.json.comment.id, body: 'Checked, looks good' },
  });
  assert.equal(reply.status, 201);
  const resolved = await f.req('PATCH', `/api/cloud/notes/${idxId}/comments/${c1.json.comment.id}`, {
    headers: f.headers,
    body: { resolved: true },
  });
  assert.equal(resolved.status, 200);
  assert.ok(resolved.json.comment.resolvedAt);
  const ownerAfterResolve = await f.req('GET', `/api/cloud/notes/${idxId}`, { headers: f.headers });
  assert.equal(ownerAfterResolve.json.note.openCommentsCount ?? 0, 0);
  const listC = await f.req('GET', `/api/cloud/notes/${idxId}/comments`, { headers: f.headers });
  assert.equal(listC.json.comments.length, 2);

  // Public folder mini-site with password gate & allowCopy.
  const pub = await f.req('POST', '/api/cloud/shares/public-folders', {
    headers: f.headers,
    body: { folderPath: 'Docs', title: 'Team Wiki', password: 'wiki-password', allowCopy: true },
  });
  assert.equal(pub.status, 201);
  const pubToken = pub.json.token;

  const lockedHtml = await f.req('GET', `/s/f/${pubToken}`);
  assert.equal(lockedHtml.status, 401);
  assert.match(lockedHtml.headers.get('content-security-policy') || '', /font-src 'self'/);
  assert.match(lockedHtml.text, /monos-theme-toggle/);
  const loginRes = await f.req('POST', `/s/f/${pubToken}`, {
    rawBody: 'password=wiki-password&next=https://evil.example',
    contentType: 'application/x-www-form-urlencoded',
  });
  assert.equal(loginRes.status, 303);
  assert.equal(loginRes.headers.get('location'), `/s/f/${pubToken}`);
  const shareCookie = loginRes.headers.get('set-cookie').split(';')[0];

  const siteHtml = await f.req('GET', `/s/f/${pubToken}`, { headers: { Cookie: shareCookie } });
  assert.equal(siteHtml.status, 200);
  assert.match(siteHtml.headers.get('content-security-policy') || '', /font-src 'self'/);
  assert.match(siteHtml.text, /Team Wiki/);
  assert.match(siteHtml.text, new RegExp(`/s/f/${pubToken}/p/${guideId}`));
  assert.match(siteHtml.text, /class="wiki-link"/);
  assert.match(siteHtml.text, /copyShare=/);
  assert.match(siteHtml.text, /\/brand-mark\.png\?v=3/);
  assert.doesNotMatch(siteHtml.text, /Secret/);

  const okAsset = await f.req('GET', `/s/f/${pubToken}/asset/${idxId}/ok.png`, { headers: { Cookie: shareCookie } });
  assert.equal(okAsset.status, 200);
  const blockedAsset = await f.req('GET', `/s/f/${pubToken}/asset/${idxId}/unlisted.png`, { headers: { Cookie: shareCookie } });
  assert.equal(blockedAsset.status, 404);

  // Duplicate published section into Bob's own vault.
  const dupBadPw = await f.req('POST', '/api/cloud/shares/duplicate', {
    headers: bobHeaders,
    body: { kind: 'folder', token: pubToken, password: 'wrong' },
  });
  assert.equal(dupBadPw.status, 403);
  const dupOk = await f.req('POST', '/api/cloud/shares/duplicate', {
    headers: bobHeaders,
    body: { kind: 'folder', token: pubToken, password: 'wiki-password', targetFolder: 'Copied Docs' },
  });
  assert.equal(dupOk.status, 201);
  assert.equal(dupOk.json.importedNotes, 3); // index, Guide, Bob Note (Secret excluded!)
  assert.equal(dupOk.json.importedAttachments, 1);

  const bobList = await f.req('GET', '/api/cloud/notes?limit=50', { headers: bobHeaders });
  assert.equal(bobList.json.notes.length, 3);
});

test('inbox notifications, comment role, individual note shares, note attachment isolation, and public section upgrades work end-to-end', async (t) => {
  const f = await startFixture(t);
  const hostGet = (urlPath, hostHeader) => new Promise((resolve, reject) => {
    const u = new URL(f.base);
    const req = httpRequest({
      hostname: u.hostname,
      port: u.port,
      path: urlPath,
      method: 'GET',
      headers: { Host: hostHeader },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });

  // Create verified collaborator Bob via owner invite flow.
  const invRes = await f.req('POST', '/api/cloud/auth/invitations', {
    headers: f.headers,
    body: { email: 'bob2@example.com' },
  });
  assert.equal(invRes.status, 204);
  const invCode = f.mailer.messages.findLast((m) => m.email === 'bob2@example.com').code;
  const acceptRes = await f.req('POST', '/api/cloud/auth/accept-invite', {
    body: { code: invCode, password: 'bob2-password-12345' },
  });
  assert.equal(acceptRes.status, 204);
  const verCode = f.mailer.messages.findLast((m) => m.email === 'bob2@example.com').code;
  const bobLogin = await f.req('POST', '/api/cloud/auth/verify-email', { body: { code: verCode } });
  assert.equal(bobLogin.status, 200);
  const bobHeaders = { Cookie: bobLogin.headers.get('set-cookie').split(';')[0] };

  // Create verified third user Carol to verify notification isolation.
  const invC = await f.req('POST', '/api/cloud/auth/invitations', {
    headers: f.headers,
    body: { email: 'carol@example.com' },
  });
  assert.equal(invC.status, 204);
  const invCCode = f.mailer.messages.findLast((m) => m.email === 'carol@example.com').code;
  await f.req('POST', '/api/cloud/auth/accept-invite', { body: { code: invCCode, password: 'carol-password-12345' } });
  const verCCode = f.mailer.messages.findLast((m) => m.email === 'carol@example.com').code;
  const carolLogin = await f.req('POST', '/api/cloud/auth/verify-email', { body: { code: verCCode } });
  const carolHeaders = { Cookie: carolLogin.headers.get('set-cookie').split(';')[0] };

  // Owner creates two notes in same folder + a locked note + attachments for each.
  const targetNote = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: {
      path: 'Specs/Spec.md',
      content: '---\ntitle: Spec One\n---\n\nWe keep YAML headers intact.\n\n![img](_attachments/spec.png)\n',
    },
  });
  assert.equal(targetNote.status, 201);
  const targetId = targetNote.json.note.id;

  const siblingNote = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: {
      path: 'Specs/Sibling.md',
      content: '---\ntitle: Sibling Secret\n---\n\n![s](_attachments/sibling.png)\n',
    },
  });
  assert.equal(siblingNote.status, 201);

  const lockedNote = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: {
      path: 'Specs/Locked.md',
      content: '---\nmonos-e2ee: v1\n---\n\n-----BEGIN MONOS E2EE NOTE-----\nYWJj\n-----END MONOS E2EE NOTE-----\n',
    },
  });
  assert.equal(lockedNote.status, 201);

  const attSpec = await f.req('POST', `/api/cloud/attachments?noteId=${targetId}&name=spec.png`, {
    headers: f.headers,
    rawBody: TINY_PNG,
    contentType: 'image/png',
  });
  assert.equal(attSpec.status, 201);
  const attSibling = await f.req('POST', `/api/cloud/attachments?noteId=${siblingNote.json.note.id}&name=sibling.png`, {
    headers: f.headers,
    rawBody: TINY_PNG,
    contentType: 'image/png',
  });
  assert.equal(attSibling.status, 201);

  // Locked note cannot be shared with collaborators (423).
  const shareLocked = await f.req('POST', `/api/cloud/notes/${lockedNote.json.note.id}/collaborators`, {
    headers: f.headers,
    body: { email: 'bob2@example.com', permission: 'comment' },
  });
  assert.equal(shareLocked.status, 423);

  // Share single note with Bob as commenter.
  const shareNote = await f.req('POST', `/api/cloud/notes/${targetId}/collaborators`, {
    headers: f.headers,
    body: { email: 'bob2@example.com', permission: 'comment' },
  });
  assert.equal(shareNote.status, 201);
  const noteShareId = shareNote.json.id;
  assert.equal(shareNote.json.permission, 'comment');

  // Owner readNote exposes direct collaborator inside sharedWith.
  const ownerRead = await f.req('GET', `/api/cloud/notes/${targetId}`, { headers: f.headers });
  assert.equal(ownerRead.status, 200);
  assert.equal(ownerRead.json.note.sharedWith?.length, 1);
  assert.equal(ownerRead.json.note.sharedWith[0].permission, 'comment');

  // Bob sees incoming note share and can read the note + referenced attachment, but NOT sibling attachment or PUT.
  const bobShares = await f.req('GET', '/api/cloud/shares/notes', { headers: bobHeaders });
  assert.equal(bobShares.status, 200);
  assert.equal(bobShares.json.incoming.length, 1);
  assert.equal(bobShares.json.incoming[0].id, noteShareId);

  const bobRead = await f.req('GET', `/api/cloud/shared-notes/${noteShareId}`, { headers: bobHeaders });
  assert.equal(bobRead.status, 200);
  assert.equal(bobRead.json.share.permission, 'comment');

  const okAtt = await f.req('GET', `/api/cloud/shared-notes/${noteShareId}/attachments/raw?path=${encodeURIComponent('Specs/_attachments/spec.png')}`, { headers: bobHeaders });
  assert.equal(okAtt.status, 200);
  const badSiblingAtt = await f.req('GET', `/api/cloud/shared-notes/${noteShareId}/attachments/raw?path=${encodeURIComponent('Specs/_attachments/sibling.png')}`, { headers: bobHeaders });
  assert.equal(badSiblingAtt.status, 404);

  const bobEditDenied = await f.req('PUT', `/api/cloud/shared-notes/${noteShareId}`, {
    headers: bobHeaders,
    body: { content: 'hacked', baseVersion: bobRead.json.note.version },
  });
  assert.equal(bobEditDenied.status, 403);

  const bobUploadDenied = await f.req('POST', `/api/cloud/shared-notes/${noteShareId}/attachments?name=bad.png`, {
    headers: bobHeaders,
    rawBody: TINY_PNG,
    contentType: 'image/png',
  });
  assert.equal(bobUploadDenied.status, 403);

  // Commenter CAN post root comment, reply, and resolve.
  const c1 = await f.req('POST', `/api/cloud/shared-notes/${noteShareId}/comments`, {
    headers: bobHeaders,
    body: { quote: 'YAML headers', body: 'Checking this @alice@example.com' },
  });
  assert.equal(c1.status, 201);
  const bobComments = await f.req('GET', `/api/cloud/shared-notes/${noteShareId}/comments`, { headers: bobHeaders });
  assert.equal(bobComments.status, 200);
  assert.equal(bobComments.json.canWrite, true);
  assert.equal(bobComments.json.comments.length, 1);

  const c1Resolved = await f.req('PATCH', `/api/cloud/shared-notes/${noteShareId}/comments/${c1.json.comment.id}`, {
    headers: bobHeaders,
    body: { resolved: true },
  });
  assert.equal(c1Resolved.status, 200);
  assert.ok(c1Resolved.json.comment.resolvedAt);

  // Owner replies (triggers comment_reply for Bob).
  const ownerReply = await f.req('POST', `/api/cloud/notes/${targetId}/comments`, {
    headers: f.headers,
    body: { parentId: c1.json.comment.id, body: 'Looks good, thanks!' },
  });
  assert.equal(ownerReply.status, 201);

  // Owner downgrades Bob to read-only via PATCH; Bob can no longer post comments.
  const patchRead = await f.req('PATCH', `/api/cloud/notes/${targetId}/collaborators/${noteShareId}`, {
    headers: f.headers,
    body: { permission: 'read' },
  });
  assert.equal(patchRead.status, 200);
  assert.equal(patchRead.json.permission, 'read');

  const bobCommentDenied = await f.req('POST', `/api/cloud/shared-notes/${noteShareId}/comments`, {
    headers: bobHeaders,
    body: { body: 'Should be blocked' },
  });
  assert.equal(bobCommentDenied.status, 403);

  // Owner upgrades folder share to comment via PATCH /shares/folders/:id.
  const fShare = await f.req('POST', '/api/cloud/shares/folders', {
    headers: f.headers,
    body: { folderPath: 'Specs', email: 'bob2@example.com', permission: 'read' },
  });
  assert.equal(fShare.status, 201);
  const fShareId = fShare.json.id;
  const fPatchComment = await f.req('PATCH', `/api/cloud/shares/folders/${fShareId}`, {
    headers: f.headers,
    body: { permission: 'comment' },
  });
  assert.equal(fPatchComment.status, 200);
  assert.equal(fPatchComment.json.permission, 'comment');
  const fCreateDenied = await f.req('POST', `/api/cloud/shared/${fShareId}/notes`, {
    headers: bobHeaders,
    body: { title: 'Blocked' },
  });
  assert.equal(fCreateDenied.status, 403);
  const fCommentOk = await f.req('POST', `/api/cloud/shared/${fShareId}/notes/${targetId}/comments`, {
    headers: bobHeaders,
    body: { body: 'Folder commenter works' },
  });
  assert.equal(fCommentOk.status, 201);

  // Inbox notifications: Bob got note_shared, comment_reply, folder_shared.
  const bobInbox = await f.req('GET', '/api/cloud/notifications?unread=1', { headers: bobHeaders });
  assert.equal(bobInbox.status, 200);
  const bobKinds = new Set(bobInbox.json.notifications.map((n) => n.kind));
  assert.ok(bobKinds.has('note_shared'));
  assert.ok(bobKinds.has('comment_reply'));
  assert.ok(bobKinds.has('folder_shared'));
  assert.ok(bobInbox.json.unreadCount >= 3);

  // Carol cannot mark Bob's notification read (404).
  const bobNotifId = bobInbox.json.notifications[0].id;
  const carolTry = await f.req('POST', `/api/cloud/notifications/${bobNotifId}/read`, { headers: carolHeaders });
  assert.equal(carolTry.status, 404);

  // Bob marks one read and then read-all.
  const readOne = await f.req('POST', `/api/cloud/notifications/${bobNotifId}/read`, { headers: bobHeaders });
  assert.equal(readOne.status, 200);
  assert.ok(readOne.json.notification.readAt);
  const readAll = await f.req('POST', '/api/cloud/notifications/read-all', { headers: bobHeaders });
  assert.equal(readAll.status, 200);
  assert.equal(readAll.json.unreadCount, 0);

  // Owner received mention + comment_reply notifications (deduped for @alice mention).
  const ownerInbox = await f.req('GET', '/api/cloud/notifications', { headers: f.headers });
  assert.equal(ownerInbox.status, 200);
  assert.ok(ownerInbox.json.notifications.some((n) => n.kind === 'mention' && n.noteId === targetId));

  // Public section: validation for customDomain, Russian/English localization, zero-JS search, OG tags, theme toggle, custom domain routing.
  const badDomainIp = await f.req('POST', '/api/cloud/shares/public-folders', {
    headers: f.headers,
    body: { folderPath: 'Specs', title: 'Bad', customDomain: '127.0.0.1' },
  });
  assert.equal(badDomainIp.status, 400);

  const badDomainLocal = await f.req('POST', '/api/cloud/shares/public-folders', {
    headers: f.headers,
    body: { folderPath: 'Specs', title: 'Bad', customDomain: 'localhost' },
  });
  assert.equal(badDomainLocal.status, 400);

  const pubRu = await f.req('POST', '/api/cloud/shares/public-folders', {
    headers: f.headers,
    body: { folderPath: 'Specs', title: 'База знаний', lang: 'ru', allowCopy: true, customDomain: 'docs.example.test' },
  });
  assert.equal(pubRu.status, 201);
  assert.equal(pubRu.json.lang, 'ru');
  assert.equal(pubRu.json.customDomain, 'docs.example.test');
  const ruToken = pubRu.json.token;

  // Duplicate customDomain in another folder returns 409 domain_in_use.
  await f.req('POST', '/api/cloud/notes', { headers: f.headers, body: { path: 'Other/A.md', content: 'Hello' } });
  const dupDomain = await f.req('POST', '/api/cloud/shares/public-folders', {
    headers: f.headers,
    body: { folderPath: 'Other', title: 'Other', customDomain: 'docs.example.test' },
  });
  assert.equal(dupDomain.status, 409);
  assert.equal(dupDomain.json.code, 'domain_in_use');

  // Public RU section HTML has localized strings, OG meta, theme toggle, strict CSP, and zero-JS search with <mark>.
  const ruHtml = await f.req('GET', `/s/f/${ruToken}`);
  assert.equal(ruHtml.status, 200);
  assert.match(ruHtml.text, /<html lang="ru">/);
  assert.match(ruHtml.text, /Опубликовано в Monos Cloud/);
  assert.match(ruHtml.text, /Скопировать раздел в мой Monos/);
  assert.match(ruHtml.text, /Поиск по разделу/);
  assert.match(ruHtml.text, /monos-theme-toggle/);
  assert.match(ruHtml.text, /property="og:title"/);
  assert.match(ruHtml.text, /property="og:description"/);
  assert.match(ruHtml.headers.get('content-security-policy') || '', /script-src 'none'/);

  const searchRes = await f.req('GET', `/s/f/${ruToken}?q=YAML`);
  assert.equal(searchRes.status, 200);
  assert.match(searchRes.text, /<mark>YAML<\/mark>/);
  assert.match(searchRes.text, /Результаты для «YAML»/);

  // Password-protected public note must NOT leak title or description in OG meta.
  const pwNoteShare = await f.req('POST', `/api/cloud/notes/${targetId}/share`, {
    headers: f.headers,
    body: { password: 'secret-note-password', lang: 'en' },
  });
  assert.equal(pwNoteShare.status, 201);
  const pwHtml = await f.req('GET', `/s/${pwNoteShare.json.token}`);
  assert.equal(pwHtml.status, 401);
  assert.match(pwHtml.text, /<html lang="en">/);
  assert.doesNotMatch(pwHtml.text, /Spec One/);
  assert.doesNotMatch(pwHtml.text, /YAML headers/);
  assert.doesNotMatch(pwHtml.text, /og:description/);

  // Custom domain host middleware serves /, /?q=..., /p/:noteId, /asset/:noteId/:name without shadowing /api/cloud/health.
  const cdRoot = await hostGet('/', 'docs.example.test');
  assert.equal(cdRoot.status, 200);
  assert.match(cdRoot.text, /База знаний/);
  assert.match(cdRoot.text, /href="\/p\//);

  const cdSearch = await hostGet('/?q=YAML', 'docs.example.test');
  assert.equal(cdSearch.status, 200);
  assert.match(cdSearch.text, /<mark>YAML<\/mark>/);

  const cdPage = await hostGet(`/p/${targetId}`, 'docs.example.test');
  assert.equal(cdPage.status, 200);
  assert.match(cdPage.text, /Spec One/);

  const cdAsset = await hostGet(`/asset/${targetId}/spec.png`, 'docs.example.test');
  assert.equal(cdAsset.status, 200);

  const cdHealth = await hostGet('/api/cloud/health', 'docs.example.test');
  assert.equal(cdHealth.status, 200);
});

test('mention triggers listPushSubscriptionsForUser and shared raw SVG responses include sandbox CSP', async (t) => {
  const f = await startFixture(t);
  const bobUser = await f.req('POST', '/api/cloud/auth/admin/users', {
    headers: f.headers,
    body: { email: 'bob@example.com', password: 'StrongPassword!456' },
  });
  assert.equal(bobUser.status, 201);
  const bobLogin = await f.req('POST', '/api/cloud/auth/login', {
    body: { email: 'bob@example.com', password: 'StrongPassword!456' },
  });
  assert.equal(bobLogin.status, 200);
  const bobHeaders = { Cookie: bobLogin.headers.get('set-cookie').split(';')[0] };

  const note = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Team/SvgDoc.md', content: '# SVG\n\n![x](_attachments/evil.svg)\n' },
  });
  assert.equal(note.status, 201);
  const noteId = note.json.note.id;

  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
  const up = await f.req('POST', `/api/cloud/attachments?noteId=${noteId}&name=evil.svg`, {
    headers: f.headers,
    rawBody: svgBytes,
    contentType: 'image/svg+xml',
  });
  assert.equal(up.status, 201);

  const noteShare = await f.req('POST', `/api/cloud/notes/${noteId}/collaborators`, {
    headers: f.headers,
    body: { email: 'bob@example.com', permission: 'comment' },
  });
  assert.equal(noteShare.status, 201);
  const noteShareId = noteShare.json.id;

  const folderShare = await f.req('POST', '/api/cloud/shares/folders', {
    headers: f.headers,
    body: { folderPath: 'Team', email: 'bob@example.com', permission: 'comment' },
  });
  assert.equal(folderShare.status, 201);
  const folderShareId = folderShare.json.id;

  const sharedNoteSvg = await f.req('GET', `/api/cloud/shared-notes/${noteShareId}/attachments/raw?path=${encodeURIComponent('notes/Team/_attachments/evil.svg')}`, {
    headers: bobHeaders,
  });
  assert.equal(sharedNoteSvg.status, 200);
  assert.match(sharedNoteSvg.headers.get('content-security-policy') || '', /sandbox/);

  const sharedFolderSvg = await f.req('GET', `/api/cloud/shared/${folderShareId}/attachments/raw?path=${encodeURIComponent('notes/Team/_attachments/evil.svg')}`, {
    headers: bobHeaders,
  });
  assert.equal(sharedFolderSvg.status, 200);
  assert.match(sharedFolderSvg.headers.get('content-security-policy') || '', /sandbox/);

  const pubShare = await f.req('POST', `/api/cloud/notes/${noteId}/share`, { headers: f.headers, body: {} });
  assert.equal(pubShare.status, 201);
  const pubSvg = await f.req('GET', `/s/${pubShare.json.token}/asset/evil.svg`);
  assert.equal(pubSvg.status, 200);
  assert.match(pubSvg.headers.get('content-security-policy') || '', /sandbox/);

  const lookedUp = [];
  const origLookup = f.vaultRepo.listPushSubscriptionsForUser.bind(f.vaultRepo);
  f.vaultRepo.listPushSubscriptionsForUser = (userId) => {
    lookedUp.push(userId);
    return origLookup(userId);
  };
  const commentRes = await f.req('POST', `/api/cloud/notes/${noteId}/comments`, {
    headers: f.headers,
    body: { body: 'Ping @bob@example.com please check' },
  });
  assert.equal(commentRes.status, 201);
  assert.ok(lookedUp.includes(bobUser.json.user.id));
});

test('GET /api/cloud/notes/maintenance reports broken links, orphans and stale notes', async (t) => {
  let nowMs = 1_760_000_000_000;
  const f = await startFixture(t, { clock: () => nowMs });

  const orphan = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Lonely.md', content: '# Lonely\n\nNo links here.\n' },
  });
  assert.equal(orphan.status, 201);

  nowMs += 5 * 24 * 60 * 60 * 1000;

  const target = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Hub.md', content: '# Hub\n\nLinked target.\n' },
  });
  assert.equal(target.status, 201);

  const linker = await f.req('POST', '/api/cloud/notes', {
    headers: f.headers,
    body: { path: 'Linker.md', content: '# Linker\n\nSee [[Hub]] and [[Missing Note]].\n' },
  });
  assert.equal(linker.status, 201);

  const res = await f.req('GET', '/api/cloud/notes/maintenance?staleDays=2', { headers: f.headers });
  assert.equal(res.status, 200);
  assert.equal(res.json.broken.length, 1);
  assert.equal(res.json.broken[0].target, 'Missing Note');
  assert.equal(res.json.orphanCount, 1);
  assert.equal(res.json.orphans[0].name, 'Lonely');
  assert.equal(res.json.staleCount, 1);
  assert.equal(res.json.stale[0].name, 'Lonely');
  assert.equal(res.json.staleDays, 2);
});
