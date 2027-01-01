import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToMarkdown } from './clip.js';
import { loadConfig, SESSION_TTL_MS } from '../config.js';
import { hashCode } from '../auth/codes.js';
import { bootTestServer } from '../../support/test-server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';

test('htmlToMarkdown converts headings, formatting, links, code blocks, lists, and tables while stripping scripts', () => {
  const html = `
    <article>
      <script>alert("xss")</script>
      <nav>Menu</nav>
      <h1>Title</h1>
      <p>Hello <b>world</b> and <em>friends</em> with <a href="https://example.com">link</a>.</p>
      <ul><li>One</li><li>Two</li></ul>
      <pre><code class="language-js">const x = 1;</code></pre>
      <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
    </article>
  `;
  const md = htmlToMarkdown(html);
  assert.doesNotMatch(md, /alert\(/);
  assert.doesNotMatch(md, /Menu/);
  assert.match(md, /# Title/);
  assert.match(md, /\*\*world\*\*/);
  assert.match(md, /\*friends\*/);
  assert.match(md, /\[link\]\(https:\/\/example\.com\)/);
  assert.match(md, /- One/);
  assert.match(md, /```js\nconst x = 1;\n```/);
  assert.match(md, /\| A \| B \|/);
  assert.match(md, /\| 1 \| 2 \|/);
});

test('htmlToMarkdown avoids double entity decoding, bounds numeric entities, and preserves apostrophes in attrs', () => {
  const md = htmlToMarkdown('<p>&amp;lt;script&amp;gt; &#99999999; <a href="https://en.wikipedia.org/wiki/O\'Reilly">O\'Reilly</a> <img src="https://example.com/a.png" alt="It\'s fine"></p>');
  assert.match(md, /&lt;script&gt;/);
  assert.doesNotMatch(md, /<script>/);
  assert.match(md, /\[O'Reilly\]\(https:\/\/en\.wikipedia\.org\/wiki\/O'Reilly\)/);
  assert.match(md, /!\[It's fine\]\(https:\/\/example\.com\/a\.png\)/);
});

test('POST /api/cloud/clip enforces PAT scopes and supports Idempotency-Key', async (t) => {
  const origin = 'https://clip.example.test';
  const now = 1_800_000_000_000;
  const repo = createMemoryAuthRepository();
  const vaultRepo = createMemoryVaultRepository();
  const noteObjects = createMemoryNoteObjectStore();
  const config = loadConfig({
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: 'boot-secret',
  });
  const server = await bootTestServer({
    repo,
    mailer: createOutboxMailer(),
    rateLimitStore: createMemoryRateLimitStore(),
    vaultRepo,
    noteObjects,
    config,
    clock: () => now,
  });
  t.after(() => server.stop());

  const user = repo.createUser({ email: 'clip@example.test', passwordHash: 'h', role: 'owner', verifiedAt: now });
  repo.createMcpToken({ userId: user.id, name: 'RO', tokenHash: hashCode('mcp_ro_clip'), tokenPrefix: 'mcp_ro', scopes: 'mcp:read', now });
  repo.createMcpToken({ userId: user.id, name: 'RW', tokenHash: hashCode('mcp_rw_clip'), tokenPrefix: 'mcp_rw', scopes: 'mcp:read mcp:write', now });

  // Read-only PAT rejected on POST /api/cloud/clip
  const denied = await fetch(`${server.base}/api/cloud/clip`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mcp_ro_clip' },
    body: JSON.stringify({ title: 'Blocked', markdown: 'Hello' }),
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'insufficient_scope');

  // Read-only PAT allowed on GET /api/cloud/clip/folders
  const folders = await fetch(`${server.base}/api/cloud/clip/folders`, {
    headers: { Authorization: 'Bearer mcp_ro_clip' },
  });
  assert.equal(folders.status, 200);
  assert.equal(folders.headers.get('x-ratelimit-limit'), '60');

  // Write PAT succeeds and Idempotency-Key replays without duplicating note
  const first = await fetch(`${server.base}/api/cloud/clip`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer mcp_rw_clip',
      'Idempotency-Key': 'clip-idem-key-1',
    },
    body: JSON.stringify({ title: 'Clipped Article', markdown: 'Body text' }),
  });
  assert.equal(first.status, 201);
  const firstBody = await first.json();

  const replay = await fetch(`${server.base}/api/cloud/clip`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer mcp_rw_clip',
      'Idempotency-Key': 'clip-idem-key-1',
    },
    body: JSON.stringify({ title: 'Clipped Article', markdown: 'Body text' }),
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('idempotency-replayed'), 'true');
  assert.deepEqual(await replay.json(), firstBody);

  assert.ok(SESSION_TTL_MS > 0);
});
