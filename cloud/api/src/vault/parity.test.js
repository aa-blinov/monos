import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadConfig, SESSION_TTL_MS } from '../config.js';
import { bootTestServer } from '../../support/test-server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { hashCode } from '../auth/codes.js';
import { buildZipBuffer, readZipEntries } from './archive.js';
import { resolveWikiLink, suggestNotes } from './links.js';
import { buildPropertyTable } from './frontmatter-ops.js';
import { markdownToSafeHtml, printAppearanceOptions } from './print.js';

const NOW = 1_800_000_000_000;
const ORIGIN = 'http://localhost:5174';
const CLOUD_PREFIX = '/api/cloud';

async function setup(t) {
  let time = NOW;
  const repo = createMemoryAuthRepository();
  const vaultRepo = createMemoryVaultRepository();
  const noteObjects = createMemoryNoteObjectStore();
  const config = loadConfig({ NODE_ENV: 'test', CLOUD_ALLOWED_ORIGINS: ORIGIN, CLOUD_BOOTSTRAP_TOKEN: 'tok' });
  const server = await bootTestServer({
    repo,
    vaultRepo,
    noteObjects,
    mailer: createOutboxMailer(),
    rateLimitStore: createMemoryRateLimitStore(),
    config,
    clock: () => time,
  });
  t.after(() => server.stop());

  async function sessionFor(email) {
    const user = await repo.createUser({ email, passwordHash: 'hash', role: 'member', verifiedAt: time });
    const rawToken = randomBytes(32).toString('base64url');
    await repo.createSession({ userId: user.id, tokenHash: hashCode(rawToken), expiresAt: time + SESSION_TTL_MS });
    return {
      user,
      headers: { cookie: `monos_cloud_session=${rawToken}`, origin: ORIGIN },
    };
  }

  async function req(method, path, { headers, body, rawBody, contentType } = {}) {
    const init = { method, headers: { ...headers } };
    if (rawBody !== undefined) {
      init.body = rawBody;
      if (contentType) init.headers['content-type'] = contentType;
    } else if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(`${server.base}${CLOUD_PREFIX}${path}`, init);
    const ct = res.headers.get('content-type') || '';
    let data = null;
    if (ct.includes('application/json')) data = await res.json();
    else if (ct.includes('text/')) data = await res.text();
    else data = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, body: data };
  }

  return { req, sessionFor, vaultRepo, server, advance: (ms = 1000) => { time += ms; } };
}

test('full parity lifecycle: folders, tree cursor, rename+relink, metadata, properties, tags, search, graph, history, duplicate, trash/restore', async (t) => {
  const f = await setup(t);
  const a = await f.sessionFor('alice@example.com');

  // Create folder and icon/color
  const dir = await f.req('POST', '/folders', { headers: a.headers, body: { path: 'notes/Work' } });
  assert.equal(dir.status, 201);
  const icon = await f.req('POST', '/folders/icon', { headers: a.headers, body: { path: 'notes/Work', icon: 'folder', color: 'blue' } });
  assert.equal(icon.status, 200);

  // Emoji folder icons (single and ZWJ) round-trip via /tree and clear cleanly
  const emojiDir = await f.req('POST', '/folders', { headers: a.headers, body: { path: 'notes/Emoji' } });
  assert.equal(emojiDir.status, 201);
  for (const emoji of ['🚀', '👨‍💻']) {
    const setRes = await f.req('POST', '/folders/icon', { headers: a.headers, body: { path: 'notes/Emoji', icon: emoji, color: null } });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.body.icon, emoji);
    const treeRes = await f.req('GET', '/tree', { headers: a.headers });
    assert.equal(treeRes.status, 200);
    const node = treeRes.body.children.find((c) => c.path === 'notes/Emoji');
    assert.equal(node?.icon, emoji);
    assert.equal(node?.color, null);
  }
  const clearRes = await f.req('POST', '/folders/icon', { headers: a.headers, body: { path: 'notes/Emoji', icon: null, color: null } });
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.body.icon, null);
  assert.equal(clearRes.body.color, null);

  // Create two linked notes
  const alphaRes = await f.req('POST', '/notes', {
    headers: a.headers,
    body: { path: 'Work/Alpha.md', content: '---\ntitle: Alpha\ntags: [work, focus]\n---\n\nSee [[Beta]] and Beta again.\n' },
  });
  assert.equal(alphaRes.status, 201);
  const alpha = alphaRes.body.note;

  f.advance();
  const betaRes = await f.req('POST', '/notes', {
    headers: a.headers,
    body: { path: 'Work/Beta.md', content: '---\ntitle: Beta\ntags: [work]\n---\n\nAlpha is mentioned here.\n' },
  });
  assert.equal(betaRes.status, 201);
  const beta = betaRes.body.note;

  // Property, favorite, pin, color
  const prop = await f.req('PUT', `/notes/${alpha.id}/property`, { headers: a.headers, body: { key: 'status', value: 'active' } });
  assert.equal(prop.status, 200);
  const meta = await f.req('PUT', `/notes/${alpha.id}/metadata`, { headers: a.headers, body: { pinned: true, favorite: true, date: '2026-12-30' } });
  assert.equal(meta.status, 200);
  assert.equal(meta.body.note.pinned, true);
  assert.equal(meta.body.note.favorite, true);
  assert.equal(meta.body.note.date, '2026-12-30');
  const colored = await f.req('POST', `/notes/${alpha.id}/color`, { headers: a.headers, body: { color: 'red' } });
  assert.equal(colored.status, 200);

  // Table, tags, categories
  const table = await f.req('GET', '/notes/table?query=prop:status=active', { headers: a.headers });
  assert.equal(table.status, 200);
  assert.equal(table.body.rows.length, 1);
  assert.equal(table.body.rows[0].id, alpha.id);
  const tags = await f.req('GET', '/tags/stats', { headers: a.headers });
  assert.equal(tags.status, 200);
  assert.equal(tags.body.find((x) => x.tag === 'work').count, 2);
  const cats = await f.req('GET', '/categories', { headers: a.headers });
  assert.equal(cats.status, 200);

  // Tree children cursor pagination
  const page1 = await f.req('GET', '/tree/children?path=notes/Work&limit=1', { headers: a.headers });
  assert.equal(page1.status, 200);
  assert.equal(page1.body.children.length, 1);
  assert.equal(page1.body.children_has_more, true);
  assert.ok(page1.body.next_cursor);
  const page2 = await f.req('GET', `/tree/children?path=notes/Work&limit=1&cursor=${encodeURIComponent(page1.body.next_cursor)}`, { headers: a.headers });
  assert.equal(page2.status, 200);
  assert.equal(page2.body.children.length, 1);
  assert.equal(page2.body.children_has_more, false);
  const badCursor = await f.req('GET', `/tree/children?path=notes&limit=1&cursor=${encodeURIComponent(page1.body.next_cursor)}`, { headers: a.headers });
  assert.equal(badCursor.status, 400);
  assert.equal(badCursor.body.code, 'invalid_cursor');

  // Backlinks, unlinked mentions, graph, neighbors, resolve-link
  const backlinks = await f.req('GET', `/notes/${beta.id}/backlinks`, { headers: a.headers });
  assert.equal(backlinks.status, 200);
  assert.equal(backlinks.body.length, 1);
  assert.equal(backlinks.body[0].id, alpha.id);
  const unlinked = await f.req('GET', `/notes/${alpha.id}/unlinked-mentions`, { headers: a.headers });
  assert.equal(unlinked.status, 200);
  assert.equal(unlinked.body.length, 1);
  assert.equal(unlinked.body[0].id, beta.id);
  const linked = await f.req('POST', `/notes/${beta.id}/link-mention`, { headers: a.headers, body: { targetId: alpha.id } });
  assert.equal(linked.status, 200);
  assert.equal(linked.body.linked, true);
  const graph = await f.req('GET', '/graph', { headers: a.headers });
  assert.equal(graph.status, 200);
  assert.equal(graph.body.nodes.length, 2);
  assert.equal(graph.body.edges.length, 2);

  // Rename Beta -> Gamma and verify Alpha's wiki link updated
  const renamed = await f.req('POST', `/notes/${beta.id}/rename`, { headers: a.headers, body: { newName: 'Gamma' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.updatedLinks, 1);
  const alphaRead = await f.req('GET', `/notes/${alpha.id}`, { headers: a.headers });
  assert.ok(alphaRead.body.note.content.includes('[[Gamma]]'));

  // Search
  const search = await f.req('POST', '/search', { headers: a.headers, body: { query: 'tag:focus Gamma' } });
  assert.equal(search.status, 200);
  assert.equal(search.body.total, 1);
  assert.equal(search.body.results[0].id, alpha.id);

  // History list & restore
  const hist = await f.req('GET', `/notes/${alpha.id}/history`, { headers: a.headers });
  assert.equal(hist.status, 200);
  assert.ok(hist.body.revisions.length >= 3);
  const oldest = hist.body.revisions.at(-1).version;
  const rev = await f.req('GET', `/notes/${alpha.id}/history/${oldest}`, { headers: a.headers });
  assert.equal(rev.status, 200);
  assert.ok(rev.body.content.includes('[[Beta]]'));
  const restored = await f.req('POST', `/notes/${alpha.id}/history/${oldest}/restore`, { headers: a.headers });
  assert.equal(restored.status, 200);
  assert.ok(restored.body.note.content.includes('[[Beta]]'));

  // Duplicate, trash, restore, permanent delete
  const dup = await f.req('POST', `/notes/${alpha.id}/duplicate`, { headers: a.headers, body: { suffix: 'copy' } });
  assert.equal(dup.status, 201);
  const del = await f.req('DELETE', `/notes/${dup.body.id}`, { headers: a.headers });
  assert.equal(del.status, 200);
  const trashed = await f.req('GET', '/trash', { headers: a.headers });
  assert.equal(trashed.body.length, 1);
  assert.equal(trashed.body[0].id, dup.body.id);
  const restoredNote = await f.req('POST', `/trash/${dup.body.id}/restore`, { headers: a.headers });
  assert.equal(restoredNote.status, 200);
  const perm = await f.req('DELETE', `/notes/${dup.body.id}?permanent=1`, { headers: a.headers });
  assert.equal(perm.status, 200);
});

test('locked notes, attachments, print safety, versioned ZIP transfer, and two-user isolation', async (t) => {
  const f = await setup(t);
  const a = await f.sessionFor('alice@example.com');
  const b = await f.sessionFor('bob@example.com');

  const secretRes = await f.req('POST', '/notes', {
    headers: a.headers,
    body: { path: 'Secret.md', content: '---\ntitle: Secret\n---\n\ntop-secret-phrase <script>alert(1)</script>\n' },
  });
  const secret = secretRes.body.note;

  // Lock -> relock hides content and search never leaks body -> wrong password fails -> unlock -> unprotect
  const locked = await f.req('POST', `/notes/${secret.id}/lock`, { headers: a.headers, body: { passphrase: 'pw!' } });
  assert.equal(locked.status, 200);
  await f.req('POST', `/notes/${secret.id}/relock`, { headers: a.headers });
  const sealedRead = await f.req('GET', `/notes/${secret.id}`, { headers: a.headers });
  assert.equal(sealedRead.body.note.locked, true);
  assert.equal(sealedRead.body.note.unlocked, false);
  assert.equal(sealedRead.body.note.content, '');
  const leakSearch = await f.req('POST', '/search', { headers: a.headers, body: { query: 'top-secret-phrase' } });
  assert.equal(leakSearch.body.total, 0);
  const wrongPw = await f.req('POST', `/notes/${secret.id}/unlock`, { headers: a.headers, body: { passphrase: 'wrong' } });
  assert.equal(wrongPw.status, 403);
  const unlocked = await f.req('POST', `/notes/${secret.id}/unlock`, { headers: a.headers, body: { passphrase: 'pw!' } });
  assert.equal(unlocked.status, 200);
  assert.ok(unlocked.body.content.includes('top-secret-phrase'));

  // Print escapes raw HTML and emits strict CSP + light-mode print tokens + fonts
  const printed = await f.req('GET', `/print/note?id=${secret.id}`, { headers: a.headers });
  assert.equal(printed.status, 200);
  assert.match(printed.headers.get('content-security-policy') || '', /font-src 'self'/);
  assert.match(printed.headers.get('content-security-policy') || '', /script-src 'none'/);
  assert.ok(printed.body.includes("font-family: 'Manrope'"));
  assert.ok(printed.body.includes("font-family: 'Golos Text'"));
  assert.ok(printed.body.includes(':root, :root:has(#monos-theme-toggle:checked)'));
  assert.ok(printed.body.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(printed.body.includes('<script>alert(1)</script>'), false);

  // The look of the app reaches the sheet, and nothing else an address may carry does
  const look = (value) => f.req('GET', `/print/note?id=${secret.id}&appearance=${encodeURIComponent(JSON.stringify(value))}`, { headers: a.headers });
  const styled = await look({ locale: 'ru', font: 'Source Serif 4', lineHeight: 1.8, colors: { '--blue': '#3b6a99', '--text-primary': '#222b38' } });
  assert.match(styled.body, /<html lang="ru">/);
  assert.match(styled.body, /--pub-accent: #3b6a99/);
  assert.match(styled.body, /font-family: 'Source Serif 4', Georgia/);
  assert.match(styled.body, /\/fonts\/source-serif-4-cyrillic\.woff2/);
  assert.match(styled.body, /line-height: 1\.8/);
  assert.ok(styled.body.lastIndexOf('--pub-tip-bg: #eef4ec') > styled.body.lastIndexOf('--pub-tip-bg: #232d22'), 'a dark system keeps the sheet light');
  const hostile = await look({ locale: '"><script>', font: '</style><script>', lineHeight: '9;}x{', colors: { '--blue': 'red;}</style><script>x', '--evil': '#000000' } });
  assert.equal(hostile.status, 200);
  assert.doesNotMatch(hostile.body, /<script>|--evil|9;\}/);
  assert.match(hostile.body, /<html lang="en">/);
  const fromDarkApp = await look({ mode: 'dark', colors: { '--text-primary': '#ebe4d6' } });
  assert.doesNotMatch(fromDarkApp.body, /#ebe4d6/, 'pale text would vanish on white paper');
  const broken = await f.req('GET', `/print/note?id=${secret.id}&appearance=%7Bnot-json`, { headers: a.headers });
  assert.equal(broken.status, 200);

  // Attachment upload, raw download headers, rename, trash, restore, two-user 404
  const uploaded = await f.req('POST', `/attachments?noteId=${secret.id}&name=clip.mp4`, {
    headers: a.headers,
    rawBody: Buffer.from('fake-mp4-data'),
    contentType: 'application/octet-stream',
  });
  assert.equal(uploaded.status, 201);
  const rawA = await f.req('GET', `/attachments/raw?path=${encodeURIComponent(uploaded.body.path)}`, { headers: a.headers });
  assert.equal(rawA.status, 200);
  assert.equal(rawA.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(rawA.headers.get('content-disposition').startsWith('attachment;'));
  const rawB = await f.req('GET', `/attachments/raw?path=${encodeURIComponent(uploaded.body.path)}`, { headers: b.headers });
  assert.equal(rawB.status, 404);

  // Two-user isolation for notes, history, tags, export
  assert.equal((await f.req('GET', `/notes/${secret.id}`, { headers: b.headers })).status, 404);
  assert.equal((await f.req('DELETE', `/notes/${secret.id}`, { headers: b.headers })).status, 404);
  assert.equal((await f.req('GET', `/notes/${secret.id}/history`, { headers: b.headers })).status, 404);
  assert.equal((await f.req('POST', `/notes/${secret.id}/unlock`, { headers: b.headers, body: { passphrase: 'pw!' } })).status, 404);

  // Unprotect and test versioned ZIP export + preview + import into Bob's vault
  await f.req('POST', `/notes/${secret.id}/unprotect`, { headers: a.headers, body: { passphrase: 'pw!' } });
  const exported = await f.req('GET', '/backup/export', { headers: a.headers });
  assert.equal(exported.status, 200);
  const entries = readZipEntries(exported.body);
  assert.ok(entries.some((e) => e.name === 'monos-transfer.json'));

  // Reject invalid/unrecognized archive buffers
  const badRes = await f.req('POST', '/backup/import', {
    headers: b.headers,
    rawBody: Buffer.from('not an archive at all'),
    contentType: 'application/octet-stream',
  });
  assert.equal(badRes.status, 400);
  assert.equal(badRes.body.code, 'invalid_archive');

  // Accept manifest-less external Markdown ZIPs (Obsidian / Joplin / Notion)
  const extZip = buildZipBuffer([{ name: 'Imported/External.md', data: '# External\n\nHello from zip' }]);
  const extPreview = await f.req('POST', '/backup/import/preview', {
    headers: b.headers,
    rawBody: extZip,
    contentType: 'application/zip',
  });
  assert.equal(extPreview.status, 200);
  assert.equal(extPreview.body.format, 'markdown-zip');
  assert.equal(extPreview.body.notesCount, 1);

  // Preview and import Alice's versioned ZIP into Bob's vault
  const preview = await f.req('POST', '/backup/import/preview', {
    headers: b.headers,
    rawBody: exported.body,
    contentType: 'application/zip',
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.notesCount, 1);
  assert.equal(preview.body.attachmentsCount, 1);
  const imp = await f.req('POST', '/backup/import', {
    headers: b.headers,
    rawBody: exported.body,
    contentType: 'application/zip',
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.imported, 1);
  const bobNotes = await f.req('GET', '/notes', { headers: b.headers });
  assert.equal(bobNotes.body.total, 1);
  assert.notEqual(bobNotes.body.notes[0].id, secret.id, 'import creates independent UUIDs');
});

test('logout revokes lock sessions so unlocked notes are re-sealed', async (t) => {
  const f = await setup(t);
  const a = await f.sessionFor('alice@example.com');
  const created = await f.req('POST', '/notes', {
    headers: a.headers,
    body: { path: 'Diary.md', content: '---\ntitle: Diary\n---\n\nprivate-entry\n' },
  });
  const noteId = created.body.note.id;

  assert.equal((await f.req('POST', `/notes/${noteId}/lock`, { headers: a.headers, body: { passphrase: 'pw!' } })).status, 200);
  const unlockedRead = await f.req('GET', `/notes/${noteId}`, { headers: a.headers });
  assert.equal(unlockedRead.body.note.locked, true);
  assert.equal(unlockedRead.body.note.unlocked, true);
  assert.ok(unlockedRead.body.note.content.includes('private-entry'));

  const logout = await f.req('POST', '/auth/logout', { headers: a.headers });
  assert.equal(logout.status, 204);

  // Lock session is cleared immediately for the revoked token hash.
  const token = a.headers.cookie.split('=')[1];
  const vault = await f.vaultRepo.ensureVault({ userId: a.user.id, vaultId: 'unused' });
  assert.equal(f.vaultRepo.getLockSession({ sessionKey: hashCode(token), vaultId: vault.id, noteId }), null);
  assert.equal((await f.req('GET', `/notes/${noteId}`, { headers: a.headers })).status, 401);
});

test('graph returns title on nodes and from/to display paths on edges for NoteMap', async (t) => {
  const f = await setup(t);
  const a = await f.sessionFor('alice@example.com');
  await f.req('POST', '/notes', {
    headers: a.headers,
    body: { path: 'Work/Alpha.md', content: '---\ntitle: Alpha\n---\n\nSee [[Beta]].\n' },
  });
  await f.req('POST', '/notes', {
    headers: a.headers,
    body: { path: 'Work/Beta.md', content: '---\ntitle: Beta\n---\n\nTarget note.\n' },
  });
  const graph = await f.req('GET', '/graph', { headers: a.headers });
  assert.equal(graph.status, 200);
  assert.equal(graph.body.nodes.length, 2);
  assert.equal(graph.body.edges.length, 1);
  assert.equal(graph.body.nodes.find((n) => n.path === 'notes/Work/Alpha.md')?.title, 'Alpha');
  assert.equal(graph.body.edges[0].from, 'notes/Work/Alpha.md');
  assert.equal(graph.body.edges[0].to, 'notes/Work/Beta.md');
});

test('UX review regressions: attachment kind/folder, trash excerpt/trashedAt, search duplicate heading, and monos-favorite hidden from properties', async (t) => {
  const f = await setup(t);
  const a = await f.sessionFor('ux@example.com');

  await f.req('POST', '/folders', { headers: a.headers, body: { path: 'notes/Work' } });
  const noteRes = await f.req('POST', '/notes', {
    headers: a.headers,
    body: {
      path: 'Work/Launch.md',
      content: '---\ntitle: Launch Plan\nmonos-favorite: true\nstatus: active\n---\n\n# Launch Plan\n\nShort summary about cloud rollout.\n',
    },
  });
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.body.note.id;

  // Attachment kind & folder
  const up = await f.req('POST', `/attachments?noteId=${noteId}&name=preview.png`, {
    headers: a.headers,
    rawBody: Buffer.from('fake-png-bytes'),
    contentType: 'application/octet-stream',
  });
  assert.equal(up.status, 201);
  const listAtt = await f.req('GET', '/attachments/all', { headers: a.headers });
  assert.equal(listAtt.status, 200);
  const attItem = listAtt.body.items.find((i) => i.name === 'preview.png');
  assert.equal(attItem?.kind, 'image');
  assert.equal(attItem?.folder, 'Work');

  // Search strips duplicate leading # Title heading
  const search = await f.req('POST', '/search', { headers: a.headers, body: { query: 'rollout' } });
  assert.equal(search.status, 200);
  assert.equal(search.body.results[0]?.excerpt, 'Short summary about cloud rollout.');

  // Property table still supports filtering by prop:monos-favorite=true (used by FavoritesView)
  const table = await f.req('GET', '/notes/table', { headers: a.headers });
  assert.equal(table.status, 200);
  assert.ok(table.body.keys.some((k) => k.key === 'status'));
  const favTable = await f.req('GET', '/notes/table?query=prop:monos-favorite=true', { headers: a.headers });
  assert.equal(favTable.status, 200);
  assert.equal(favTable.body.rows.length, 1);
  assert.equal(favTable.body.rows[0].id, noteId);
  const detail = await f.req('GET', `/notes/${noteId}`, { headers: a.headers });
  assert.equal(detail.body.note.favorite, true);

  // Trash returns excerpt and trashedAt (empty excerpt for locked notes)
  const del = await f.req('DELETE', `/notes/${noteId}`, { headers: a.headers });
  assert.equal(del.status, 200);
  const lockedRes = await f.req('POST', '/notes', {
    headers: a.headers,
    body: { path: 'Work/Locked.md', content: '---\ntitle: Locked\n---\n\nhidden-trash-body\n' },
  });
  await f.req('POST', `/notes/${lockedRes.body.note.id}/lock`, { headers: a.headers, body: { passphrase: 'pw!' } });
  await f.req('DELETE', `/notes/${lockedRes.body.note.id}`, { headers: a.headers });

  const trash = await f.req('GET', '/trash', { headers: a.headers });
  assert.equal(trash.status, 200);
  const trashedLaunch = trash.body.find((item) => item.id === noteId);
  assert.equal(trashedLaunch?.excerpt, 'Short summary about cloud rollout.');
  assert.ok(trashedLaunch?.trashedAt);
  const trashedLocked = trash.body.find((item) => item.id === lockedRes.body.note.id);
  assert.equal(trashedLocked?.excerpt, '');
});

test('attachment dedup, multipart streaming upload, /thumb 304 ETag, and ref-safe GC', async (t) => {
  const f = await setup(t);
  const a = await f.sessionFor('dedup@example.test');
  const noteRes = await f.req('POST', '/notes', { headers: a.headers, body: { path: 'Media/Doc.md', content: '# Doc\n' } });
  const noteId = noteRes.body.note.id;

  // Create a valid raster PNG via sharp so /thumb resizes cleanly.
  const sharp = (await import('sharp')).default;
  const pngBytes = await sharp({
    create: { width: 800, height: 600, channels: 4, background: { r: 46, g: 111, b: 115, alpha: 1 } },
  }).png().toBuffer();

  // First upload (raw stream)
  const up1 = await f.req('POST', `/attachments?noteId=${noteId}&name=first.png`, {
    headers: a.headers,
    rawBody: pngBytes,
    contentType: 'application/octet-stream',
  });
  assert.equal(up1.status, 201);

  // Second upload (identical bytes via multipart)
  const boundary = '----MonosDedupBoundary';
  const mpBody = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\nsecond.png\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="orig.png"\r\nContent-Type: image/png\r\n\r\n`),
    pngBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const up2 = await f.req('POST', `/attachments?noteId=${noteId}`, {
    headers: a.headers,
    rawBody: mpBody,
    contentType: `multipart/form-data; boundary=${boundary}`,
  });
  assert.equal(up2.status, 201);

  const vault = f.vaultRepo.ensureVault({ userId: a.user.id, vaultId: 'unused', now: NOW });
  const att1 = f.vaultRepo.findAttachmentByPath({ vaultId: vault.id, path: 'Media/_attachments/first.png' });
  const att2 = f.vaultRepo.findAttachmentByPath({ vaultId: vault.id, path: 'Media/_attachments/second.png' });
  assert.match(att1.blobId, /^sha256-[0-9a-f]{64}$/);
  assert.equal(att1.blobId, att2.blobId, 'duplicate uploads must share one content-addressed blobId');

  // /attachments/thumb returns WebP + ETag and 304 on If-None-Match
  const thumb1 = await fetch(`${f.server.base}${CLOUD_PREFIX}/attachments/thumb?path=${encodeURIComponent(up1.body.path)}&w=400`, {
    headers: a.headers,
  });
  assert.equal(thumb1.status, 200);
  assert.equal(thumb1.headers.get('content-type'), 'image/webp');
  const etag = thumb1.headers.get('etag');
  assert.ok(etag);
  const thumb304 = await fetch(`${f.server.base}${CLOUD_PREFIX}/attachments/thumb?path=${encodeURIComponent(up1.body.path)}&w=400`, {
    headers: { ...a.headers, 'if-none-match': etag },
  });
  assert.equal(thumb304.status, 304);

  // Deleting + expiring the first copy MUST preserve the shared blob for the second copy.
  const del1 = await f.req('POST', '/attachments/delete', { headers: a.headers, body: { paths: [up1.body.path] } });
  assert.equal(del1.status, 200);
  assert.deepEqual([del1.body.deleted, del1.body.trashed, del1.body.bytes], [1, [up1.body.path], pngBytes.length]);
  const purged = f.vaultRepo.purgeExpiredAttachmentTrash({ cutoffMs: NOW + 1000 });
  assert.equal(purged.length, 1);
  const stillThere = f.vaultRepo.findAttachmentByPath({ vaultId: vault.id, path: 'Media/_attachments/second.png' });
  assert.equal(stillThere?.blobId, att2.blobId);
  const raw2 = await fetch(`${f.server.base}${CLOUD_PREFIX}/attachments/raw?path=${encodeURIComponent(up2.body.path)}`, {
    headers: a.headers,
  });
  assert.equal(raw2.status, 200);
  assert.deepEqual(Buffer.from(await raw2.arrayBuffer()), pngBytes);
});

test('custom properties parity: Cyrillic keys, spaces, checkboxes, lists, quoted text, and delete', async (t) => {
  const f = await setup(t);
  const a = await f.sessionFor('props@example.test');
  const created = await f.req('POST', '/notes', {
    headers: a.headers,
    body: {
      path: 'Props/Test.md',
      content: '---\ntitle: Test\nСтарая:\n  - один\n  - два\n---\n\nBody\n',
    },
  });
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;

  // Block list read cleanly
  assert.deepEqual(created.body.note.properties, [{ key: 'Старая', type: 'list', value: ['один', 'два'] }]);

  // Cyrillic text key
  const r1 = await f.req('PUT', `/notes/${noteId}/property`, {
    headers: a.headers,
    body: { key: 'Приоритет', type: 'text', value: 'Высокий' },
  });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.body.properties.find((p) => p.key === 'Приоритет'), { key: 'Приоритет', type: 'text', value: 'Высокий' });

  // Key with spaces + date
  const r2 = await f.req('PUT', `/notes/${noteId}/property`, {
    headers: a.headers,
    body: { key: 'Дата релиза', type: 'date', value: '2027-02-01' },
  });
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.body.properties.find((p) => p.key === 'Дата релиза'), { key: 'Дата релиза', type: 'date', value: '2027-02-01' });

  // Checkbox
  const r3 = await f.req('PUT', `/notes/${noteId}/property`, {
    headers: a.headers,
    body: { key: 'Готово', type: 'checkbox', value: true },
  });
  assert.equal(r3.status, 200);
  assert.deepEqual(r3.body.properties.find((p) => p.key === 'Готово'), { key: 'Готово', type: 'checkbox', value: true });

  // List
  const r4 = await f.req('PUT', `/notes/${noteId}/property`, {
    headers: a.headers,
    body: { key: 'Команда', type: 'list', value: ['Ян', 'Алексей'] },
  });
  assert.equal(r4.status, 200);
  assert.deepEqual(r4.body.properties.find((p) => p.key === 'Команда'), { key: 'Команда', type: 'list', value: ['Ян', 'Алексей'] });

  // Quoted text that looks like boolean must stay text
  const r5 = await f.req('PUT', `/notes/${noteId}/property`, {
    headers: a.headers,
    body: { key: 'Флаг', type: 'text', value: 'true' },
  });
  assert.equal(r5.status, 200);
  assert.deepEqual(r5.body.properties.find((p) => p.key === 'Флаг'), { key: 'Флаг', type: 'text', value: 'true' });

  // Removing block-list property drops its indented items too
  const r6 = await f.req('PUT', `/notes/${noteId}/property`, {
    headers: a.headers,
    body: { key: 'Старая', remove: true },
  });
  assert.equal(r6.status, 200);
  assert.equal(r6.body.properties.find((p) => p.key === 'Старая'), undefined);
  assert.ok(!r6.body.note.content.includes('- один'));
  assert.ok(!r6.body.note.content.includes('- два'));
});

test('links, property table filters, and print embeds/widths/footnotes/fontSize regressions', () => {
  const sampleNotes = [
    { id: 'n1', path: 'notes/Guide.md', name: 'Guide', content: '---\nscore: 8\nstatus: in progress\n---\nBody', updatedAt: 2000 },
    { id: 'n2', path: 'notes/Plan.md', name: 'Plan', content: '---\nscore: 3\nstatus: done\n---\nBody', updatedAt: 1000 },
  ];
  const resolved = resolveWikiLink(sampleNotes, 'Guide#Intro');
  assert.equal(resolved?.id, 'n1');
  assert.equal(resolved?.heading, 'Intro');
  assert.deepEqual(suggestNotes(sampleNotes, '', 15, 'n1').map((n) => n.id), ['n2']);

  const gt = buildPropertyTable(sampleNotes, { query: 'prop:score>=5', displayPathOf: (n) => n.path });
  assert.deepEqual(gt.rows.map((r) => r.id), ['n1']);
  const quoted = buildPropertyTable(sampleNotes, { query: 'prop:status="in progress"', displayPathOf: (n) => n.path });
  assert.deepEqual(quoted.rows.map((r) => r.id), ['n1']);
  const neg = buildPropertyTable(sampleNotes, { query: '-prop:status=done', displayPathOf: (n) => n.path });
  assert.deepEqual(neg.rows.map((r) => r.id), ['n1']);

  const rendered = markdownToSafeHtml(
    '![[shot.png|50%]]\n\n![alt|240px](pic.png)\n\nClaim[^1].\n\n[^1]: Source note',
    { resolveImage: (p) => `/img/${p}` },
  );
  assert.match(rendered, /<img src="\/img\/shot\.png"[^>]*width: 50%/);
  assert.match(rendered, /<img src="\/img\/pic\.png"[^>]*width: 240px/);
  assert.match(rendered, /class="fn-ref"/);
  assert.match(rendered, /class="footnotes"[\s\S]*Source note/);

  assert.match(printAppearanceOptions(JSON.stringify({ fontSize: 20 })).extraCss, /font-size: 20px/);
  assert.doesNotMatch(printAppearanceOptions(JSON.stringify({ fontSize: 99 })).extraCss, /font-size:/);
});
