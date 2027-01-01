import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadConfig, SESSION_TTL_MS } from '../config.js';
import { CloudError } from '../errors.js';
import { bootTestServer } from '../../support/test-server.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { hashCode } from '../auth/codes.js';
import { CLOUD_PARITY_CAPABILITIES } from './service.js';

const NOW = 1_800_000_000_000;
const ORIGIN = 'http://localhost:5173';
const FOREIGN_ORIGIN = 'http://evil.example.com';
const BOOTSTRAP_TOKEN = 'test-bootstrap-token';
const CLOUD_PREFIX = '/api/cloud';
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SUMMARY_KEYS = [
  'category', 'color', 'createdAt', 'date', 'excerpt', 'favorite', 'id',
  'lastOpened', 'locked', 'name', 'path', 'pinned', 'properties', 'tags',
  'unlocked', 'updatedAt', 'version',
];
const DETAIL_KEYS = [...SUMMARY_KEYS, 'content'].sort();

// Boots the real composition root with the Task 1 memory vault adapters so
// the HTTP tests speak to the same app the CLI runs.
async function createFixture(t, overrides = {}) {
  const repo = createMemoryAuthRepository();
  const vaultRepo = overrides.vaultRepo ?? createMemoryVaultRepository();
  const noteObjects = overrides.noteObjects ?? createMemoryNoteObjectStore();
  const mailer = createOutboxMailer();
  const rateLimitStore = createMemoryRateLimitStore();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: ORIGIN,
    CLOUD_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
  });
  let now = NOW;
  const clock = () => now;
  const server = await bootTestServer({ repo, mailer, rateLimitStore, vaultRepo, noteObjects, config, clock });
  t.after(() => server.stop());
  return {
    repo,
    vaultRepo,
    noteObjects,
    config,
    server,
    setNow(value) {
      now = value;
    },
  };
}

async function addUser(fixture, { email = 'member@example.com', verifiedAt = NOW } = {}) {
  return fixture.repo.createUser({ email, passwordHash: 'unused-in-these-tests', role: 'member', verifiedAt });
}

async function addSession(fixture, user) {
  const token = randomBytes(32).toString('base64url');
  await fixture.repo.createSession({ userId: user.id, tokenHash: hashCode(token), expiresAt: NOW + SESSION_TTL_MS });
  return token;
}

function cookieHeader(token) {
  return { cookie: `monos_cloud_session=${encodeURIComponent(token)}` };
}

async function createVerifiedSession(fixture, email = 'member@example.com') {
  const user = await addUser(fixture, { email });
  const token = await addSession(fixture, user);
  return { user, token, headers: { ...cookieHeader(token), origin: ORIGIN } };
}

function call(fixture, method, path, { body, headers = {}, origin = true } = {}) {
  return fixture.server.call(method, `${CLOUD_PREFIX}${path}`, {
    body,
    headers: { ...(origin ? { origin: ORIGIN } : {}), ...headers },
  });
}

async function createNote(fixture, headers, path, content) {
  const response = await call(fixture, 'POST', '/notes', { body: { path, content }, headers });
  assert.equal(response.status, 201, `expected create ${path} to succeed: ${JSON.stringify(response.body)}`);
  return response.body.note;
}

test('GET /api/cloud/vault returns the vault id and the exact capabilities', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);

  const first = await call(fixture, 'GET', '/vault', { headers });
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first.body).sort(), ['capabilities', 'vault']);
  assert.deepEqual(Object.keys(first.body.vault), ['id']);
  assert.match(first.body.vault.id, UUID_PATTERN);
  assert.deepEqual(first.body.capabilities, [...CLOUD_PARITY_CAPABILITIES]);

  const second = await call(fixture, 'GET', '/vault', { headers });
  assert.equal(second.body.vault.id, first.body.vault.id, 'one vault per user');
});

test('POST /api/cloud/notes creates a note and GET routes read it back with exact DTO shapes', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);
  const content = '---\ntitle: "Trip"\ntags: [a, b]\npinned: true\n---\n\nSee [[Other]] and ![](attachments/pic.png).\n';

  const created = await call(fixture, 'POST', '/notes', { body: { path: 'dir/trip.md', content }, headers });
  assert.equal(created.status, 201);
  assert.deepEqual(Object.keys(created.body), ['note']);
  const note = created.body.note;
  assert.deepEqual(Object.keys(note).sort(), DETAIL_KEYS);
  assert.equal(note.path, 'dir/trip.md');
  assert.equal(note.name, 'Trip');
  assert.deepEqual(note.tags, ['a', 'b']);
  assert.equal(note.pinned, true);
  assert.equal(note.content, content, 'content is stored and returned byte-for-byte');
  assert.match(note.id, UUID_PATTERN);
  assert.match(note.version, UUID_PATTERN);
  assert.equal(note.createdAt, NOW);
  assert.equal(note.updatedAt, NOW);

  const read = await call(fixture, 'GET', `/notes/${note.id}`, { headers });
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.note, note);

  const list = await call(fixture, 'GET', '/notes', { headers });
  assert.equal(list.status, 200);
  assert.deepEqual(Object.keys(list.body).sort(), ['hasMore', 'limit', 'notes', 'offset', 'total']);
  assert.equal(list.body.total, 1);
  assert.equal(list.body.limit, 36);
  assert.equal(list.body.offset, 0);
  assert.equal(list.body.hasMore, false);
  assert.equal(list.body.notes.length, 1);
  const summary = list.body.notes[0];
  assert.deepEqual(Object.keys(summary).sort(), SUMMARY_KEYS);
  assert.ok(!('content' in summary), 'list responses never include content');
  assert.equal(summary.id, note.id);
  assert.equal(summary.version, note.version);
  assert.equal(summary.name, 'Trip');
});

test('every vault route answers 401 without a session and 403 for an unverified user', async (t) => {
  const fixture = await createFixture(t);
  const verified = await createVerifiedSession(fixture, 'verified@example.com');
  const note = await createNote(fixture, verified.headers, 'a.md', 'A');

  const unverifiedUser = await addUser(fixture, { email: 'unverified@example.com', verifiedAt: null });
  const unverifiedToken = await addSession(fixture, unverifiedUser);
  const unverifiedHeaders = { ...cookieHeader(unverifiedToken), origin: ORIGIN };

  const routes = [
    ['GET', '/vault', undefined],
    ['GET', '/notes', undefined],
    ['POST', '/notes', { path: 'b.md', content: 'B' }],
    ['GET', `/notes/${note.id}`, undefined],
    ['PUT', `/notes/${note.id}`, { content: 'C', baseVersion: note.version }],
  ];
  for (const [method, path, body] of routes) {
    const anonymous = await call(fixture, method, path, { body, headers: { origin: ORIGIN } });
    assert.equal(anonymous.status, 401, `${method} ${path} without a session`);
    assert.deepEqual(anonymous.body, { detail: 'Authentication required', code: 'unauthorized' });

    const unverified = await call(fixture, method, path, { body, headers: unverifiedHeaders });
    assert.equal(unverified.status, 403, `${method} ${path} for an unverified user`);
    assert.deepEqual(unverified.body, { detail: 'Email address is not verified', code: 'email_not_verified' });
  }
});

test('two users are isolated on every route', async (t) => {
  const fixture = await createFixture(t);
  const userA = await createVerifiedSession(fixture, 'a@example.com');
  const userB = await createVerifiedSession(fixture, 'b@example.com');
  const note = await createNote(fixture, userA.headers, 'a.md', 'A');

  // GET /vault: each user has their own vault.
  const vaultA = await call(fixture, 'GET', '/vault', { headers: userA.headers });
  const vaultB = await call(fixture, 'GET', '/vault', { headers: userB.headers });
  assert.equal(vaultA.status, 200);
  assert.equal(vaultB.status, 200);
  assert.notEqual(vaultB.body.vault.id, vaultA.body.vault.id, 'each user has their own vault');

  // GET /notes: user B's vault starts empty.
  const listB = await call(fixture, 'GET', '/notes', { headers: userB.headers });
  assert.deepEqual(listB.body, { notes: [], total: 0, limit: 36, offset: 0, hasMore: false });

  // GET /notes/:id: user B cannot read user A's note.
  const readB = await call(fixture, 'GET', `/notes/${note.id}`, { headers: userB.headers });
  assert.equal(readB.status, 404);
  assert.deepEqual(readB.body, { detail: 'Note not found', code: 'not_found' });

  // PUT /notes/:id: user B cannot update user A's note.
  const updateB = await call(fixture, 'PUT', `/notes/${note.id}`, {
    body: { content: 'B', baseVersion: note.version },
    headers: userB.headers,
  });
  assert.equal(updateB.status, 404);
  assert.deepEqual(updateB.body, { detail: 'Note not found', code: 'not_found' });

  // POST /notes: the same path in user B's vault is an independent create —
  // path uniqueness is vault-scoped, with distinct note ids and content.
  const createB = await call(fixture, 'POST', '/notes', {
    body: { path: 'a.md', content: 'B' },
    headers: userB.headers,
  });
  assert.equal(createB.status, 201, 'the same path creates independently in another vault');
  assert.notEqual(createB.body.note.id, note.id, 'distinct note ids across vaults');
  assert.equal(createB.body.note.path, 'a.md');
  assert.equal(createB.body.note.content, 'B');

  // No cross-tenant effect from user B's create.
  const readAAfter = await call(fixture, 'GET', `/notes/${note.id}`, { headers: userA.headers });
  assert.equal(readAAfter.status, 200);
  assert.equal(readAAfter.body.note.content, 'A', "user A's note content is unchanged");
  assert.equal(readAAfter.body.note.version, note.version, "user A's note version is unchanged");
  const listAAfter = await call(fixture, 'GET', '/notes', { headers: userA.headers });
  assert.equal(listAAfter.body.total, 1, "user A's list still holds only their own note");
  assert.equal(listAAfter.body.notes[0].id, note.id);
  const listBAfter = await call(fixture, 'GET', '/notes', { headers: userB.headers });
  assert.equal(listBAfter.body.total, 1, "user B's list holds only their own note");
  assert.equal(listBAfter.body.notes[0].id, createB.body.note.id);
  const readBAfter = await call(fixture, 'GET', `/notes/${note.id}`, { headers: userB.headers });
  assert.equal(readBAfter.status, 404, "user B still cannot read user A's note id");
  assert.deepEqual(readBAfter.body, { detail: 'Note not found', code: 'not_found' });
});

test('mutations require an allowed Origin; reads do not', async (t) => {
  const fixture = await createFixture(t);
  const { headers, token } = await createVerifiedSession(fixture);
  const note = await createNote(fixture, headers, 'a.md', 'A');
  const cookie = cookieHeader(token);

  const noOrigin = await call(fixture, 'POST', '/notes', {
    body: { path: 'b.md', content: 'B' },
    headers: cookie,
    origin: false,
  });
  assert.equal(noOrigin.status, 403);
  assert.deepEqual(noOrigin.body, { detail: 'Origin is not allowed', code: 'origin' });

  const foreignOrigin = await call(fixture, 'POST', '/notes', {
    body: { path: 'b.md', content: 'B' },
    headers: { ...cookie, origin: FOREIGN_ORIGIN },
    origin: false,
  });
  assert.equal(foreignOrigin.status, 403);
  assert.deepEqual(foreignOrigin.body, { detail: 'Origin is not allowed', code: 'origin' });

  const putNoOrigin = await call(fixture, 'PUT', `/notes/${note.id}`, {
    body: { content: 'C', baseVersion: note.version },
    headers: cookie,
    origin: false,
  });
  assert.equal(putNoOrigin.status, 403);
  assert.deepEqual(putNoOrigin.body, { detail: 'Origin is not allowed', code: 'origin' });

  const putForeignOrigin = await call(fixture, 'PUT', `/notes/${note.id}`, {
    body: { content: 'C', baseVersion: note.version },
    headers: { ...cookie, origin: FOREIGN_ORIGIN },
    origin: false,
  });
  assert.equal(putForeignOrigin.status, 403);
  assert.deepEqual(putForeignOrigin.body, { detail: 'Origin is not allowed', code: 'origin' });

  // Every refused mutation changed nothing: content and version are untouched.
  const afterRefusals = await call(fixture, 'GET', `/notes/${note.id}`, { headers });
  assert.equal(afterRefusals.status, 200);
  assert.equal(afterRefusals.body.note.content, 'A', 'refused mutations leave the content unchanged');
  assert.equal(afterRefusals.body.note.version, note.version, 'refused mutations leave the version unchanged');

  // Reads carry no Origin requirement.
  const vault = await call(fixture, 'GET', '/vault', { headers: cookie, origin: false });
  assert.equal(vault.status, 200);
  const list = await call(fixture, 'GET', '/notes', { headers: cookie, origin: false });
  assert.equal(list.status, 200);
  const read = await call(fixture, 'GET', `/notes/${note.id}`, { headers: cookie, origin: false });
  assert.equal(read.status, 200);
});

test('request bodies are strict: unknown keys, missing fields, and wrong types answer 400 invalid_request', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);
  const note = await createNote(fixture, headers, 'a.md', 'A');

  const badBodies = [
    ['POST', '/notes', { path: 'b.md', content: 'B', extra: 1 }],
    ['POST', '/notes', { path: 'b.md' }],
    ['POST', '/notes', { content: 'B' }],
    ['POST', '/notes', { path: 'b.md', content: 42 }],
    ['POST', '/notes', { path: 42, content: 'B' }],
    ['PUT', `/notes/${note.id}`, { content: 'C', baseVersion: note.version, extra: 1 }],
    ['PUT', `/notes/${note.id}`, { content: 'C' }],
    ['PUT', `/notes/${note.id}`, { baseVersion: note.version }],
    ['PUT', `/notes/${note.id}`, { content: 'C', baseVersion: 'not-a-uuid' }],
    ['PUT', `/notes/${note.id}`, { content: 42, baseVersion: note.version }],
  ];
  for (const [method, path, body] of badBodies) {
    const response = await call(fixture, method, path, { body, headers });
    assert.equal(response.status, 400, `${method} ${path} ${JSON.stringify(body)}`);
    assert.deepEqual(response.body, { detail: 'Invalid request body', code: 'invalid_request' });
  }

  // A malformed JSON body is refused by the parser before any route logic.
  const malformed = await fetch(`${fixture.server.base}${CLOUD_PREFIX}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: '{not valid json',
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { detail: 'Request body must be valid JSON', code: 'invalid_json' });

  // An invalid note path reaches the service and answers invalid_path.
  const badPath = await call(fixture, 'POST', '/notes', { body: { path: 'UPPER.MD', content: 'B' }, headers });
  assert.equal(badPath.status, 400);
  assert.deepEqual(badPath.body, { detail: 'Invalid note path', code: 'invalid_path' });
});

test('the list query is strict and paginates with defaults 36/0', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);
  for (const path of ['a.md', 'b.md', 'c.md']) {
    await createNote(fixture, headers, path, path);
  }

  const badQueries = ['?limit=abc', '?limit=0', '?limit=101', '?limit=1.5', '?limit=', '?offset=-1', '?offset=1.5', '?offset=', '?foo=1', '?limit=1&limit=2'];
  for (const query of badQueries) {
    const response = await call(fixture, 'GET', `/notes${query}`, { headers });
    assert.equal(response.status, 400, `expected query ${query} to be refused`);
    assert.deepEqual(response.body, { detail: 'Invalid request query', code: 'invalid_request' });
  }

  const firstPage = await call(fixture, 'GET', '/notes?limit=2&offset=0', { headers });
  assert.equal(firstPage.status, 200);
  assert.equal(firstPage.body.total, 3);
  assert.equal(firstPage.body.limit, 2);
  assert.equal(firstPage.body.offset, 0);
  assert.equal(firstPage.body.notes.length, 2);
  assert.equal(firstPage.body.hasMore, true);

  const secondPage = await call(fixture, 'GET', '/notes?limit=2&offset=2', { headers });
  assert.equal(secondPage.body.notes.length, 1);
  assert.equal(secondPage.body.hasMore, false);

  const defaults = await call(fixture, 'GET', '/notes', { headers });
  assert.equal(defaults.body.limit, 36);
  assert.equal(defaults.body.offset, 0);
  assert.equal(defaults.body.total, 3);
  assert.equal(defaults.body.hasMore, false);
});

test('malformed, unknown, and foreign note UUIDs answer the identical 404 not_found body', async (t) => {
  const fixture = await createFixture(t);
  const userA = await createVerifiedSession(fixture, 'a@example.com');
  const userB = await createVerifiedSession(fixture, 'b@example.com');
  const note = await createNote(fixture, userA.headers, 'a.md', 'A');

  const bodies = [];
  for (const id of ['not-a-uuid', '12345', 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz']) {
    const read = await call(fixture, 'GET', `/notes/${id}`, { headers: userA.headers });
    assert.equal(read.status, 404, `malformed id ${id}`);
    bodies.push(read.body);
    const update = await call(fixture, 'PUT', `/notes/${id}`, {
      body: { content: 'C', baseVersion: note.version },
      headers: userA.headers,
    });
    assert.equal(update.status, 404, `malformed id ${id} on PUT`);
    bodies.push(update.body);
  }

  // Unknown UUID: well-formed but absent from the vault.
  const unknownId = '00000000-0000-4000-8000-000000000999';
  const unknownRead = await call(fixture, 'GET', `/notes/${unknownId}`, { headers: userA.headers });
  assert.equal(unknownRead.status, 404);
  bodies.push(unknownRead.body);

  // Foreign UUID: exists, but belongs to another user's vault.
  const foreignRead = await call(fixture, 'GET', `/notes/${note.id}`, { headers: userB.headers });
  assert.equal(foreignRead.status, 404);
  bodies.push(foreignRead.body);
  const foreignUpdate = await call(fixture, 'PUT', `/notes/${note.id}`, {
    body: { content: 'C', baseVersion: note.version },
    headers: userB.headers,
  });
  assert.equal(foreignUpdate.status, 404);
  bodies.push(foreignUpdate.body);

  // One fixed, non-echoing body for every case — malformed, unknown, and
  // foreign are indistinguishable at the boundary.
  for (const body of bodies) {
    assert.deepEqual(body, { detail: 'Note not found', code: 'not_found' });
  }
});

test('a duplicate path answers 409 note_exists with the fixed detail', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);
  const note = await createNote(fixture, headers, 'a.md', 'A');

  const duplicate = await call(fixture, 'POST', '/notes', { body: { path: 'a.md', content: 'B' }, headers });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(duplicate.body, { detail: 'A note with this path already exists', code: 'note_exists' });

  // The original note is untouched.
  const read = await call(fixture, 'GET', `/notes/${note.id}`, { headers });
  assert.equal(read.body.note.content, 'A');
  assert.equal(read.body.note.version, note.version);
});

test('a stale update answers 409 note_changed with the correct currentVersion and changes nothing', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);
  const note = await createNote(fixture, headers, 'a.md', 'A');

  const updated = await call(fixture, 'PUT', `/notes/${note.id}`, {
    body: { content: 'B', baseVersion: note.version },
    headers,
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.note.content, 'B');
  assert.notEqual(updated.body.note.version, note.version);

  const stale = await call(fixture, 'PUT', `/notes/${note.id}`, {
    body: { content: 'C', baseVersion: note.version },
    headers,
  });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.body, {
    detail: 'The note changed on the server',
    code: 'note_changed',
    currentVersion: updated.body.note.version,
  });

  // No last-write-wins: the current version still reads back.
  const read = await call(fixture, 'GET', `/notes/${note.id}`, { headers });
  assert.equal(read.body.note.content, 'B');
  assert.equal(read.body.note.version, updated.body.note.version);
});

test('a note larger than 10kb succeeds, a body over 20mb answers 413, and auth retains its 10kb limit', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);

  const bigContent = 'x'.repeat(11 * 1024);
  const created = await call(fixture, 'POST', '/notes', { body: { path: 'big.md', content: bigContent }, headers });
  assert.equal(created.status, 201, 'a note above the global 10kb parser limit succeeds on the notes boundary');
  assert.equal(created.body.note.content.length, bigContent.length);

  const over20mb = await call(fixture, 'POST', '/notes', {
    body: { path: 'huge.md', content: 'x'.repeat(21 * 1024 * 1024) },
    headers,
  });
  assert.equal(over20mb.status, 413);
  assert.deepEqual(over20mb.body, { detail: 'Request body is too large', code: 'payload_too_large' });

  // Auth routes keep the global 10kb parser.
  const authOver10kb = await fetch(`${fixture.server.base}${CLOUD_PREFIX}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ email: 'a'.repeat(11 * 1024), password: 'unused' }),
  });
  assert.equal(authOver10kb.status, 413);
  assert.deepEqual(await authOver10kb.json(), { detail: 'Request body is too large', code: 'payload_too_large' });
});

test('the five-attempt auth limiter is not applied to note autosaves', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);

  // Six rapid creates from one IP: the auth limiter (5 per 15 minutes) must
  // not answer 429 on note routes.
  for (let index = 0; index < 6; index += 1) {
    const response = await call(fixture, 'POST', '/notes', {
      body: { path: `note-${index}.md`, content: `body ${index}` },
      headers,
    });
    assert.equal(response.status, 201, `autosave ${index} must not be rate-limited`);
  }
  const note = await call(fixture, 'GET', '/notes', { headers });
  assert.equal(note.body.total, 6);

  // Updates are not limited either.
  const list = await call(fixture, 'GET', '/notes', { headers });
  const target = list.body.notes[0];
  for (let index = 0; index < 6; index += 1) {
    const current = await call(fixture, 'GET', `/notes/${target.id}`, { headers });
    const response = await call(fixture, 'PUT', `/notes/${target.id}`, {
      body: { content: `edit ${index}`, baseVersion: current.body.note.version },
      headers,
    });
    assert.equal(response.status, 200, `autosave update ${index} must not be rate-limited`);
  }
});

test('DTOs never leak password, session, or object-store internals', async (t) => {
  const fixture = await createFixture(t);
  const { user, headers } = await createVerifiedSession(fixture);
  const note = await createNote(fixture, headers, 'a.md', '---\ntitle: "T"\n---\n\nBody\n');

  const responses = [
    await call(fixture, 'GET', '/vault', { headers }),
    await call(fixture, 'GET', '/notes', { headers }),
    await call(fixture, 'GET', `/notes/${note.id}`, { headers }),
  ];
  for (const response of responses) {
    const serialized = JSON.stringify(response.body);
    assert.ok(!serialized.includes('passwordHash'), 'no password hash in any DTO');
    assert.ok(!serialized.includes('tokenHash'), 'no session token hash in any DTO');
    assert.ok(!serialized.includes('vaultId'), 'no vault id in note DTOs');
    assert.ok(!serialized.includes(user.id), 'no user id in note DTOs');
    assert.ok(!serialized.includes(user.passwordHash));
  }
  const vault = responses[0];
  assert.deepEqual(Object.keys(vault.body.vault), ['id'], 'the vault DTO exposes only the id');
});

test('the HTTP boundary propagates Task 1 vault_id_conflict and note_id_conflict unchanged', async (t) => {
  // vault_id_conflict from ensureVault propagates through service and HTTP.
  {
    const base = createMemoryVaultRepository();
    const vaultRepo = {
      ...base,
      ensureVault: () => {
        throw new CloudError(409, 'vault_id_conflict', 'Vault id already belongs to another user');
      },
    };
    const fixture = await createFixture(t, { vaultRepo });
    const { headers } = await createVerifiedSession(fixture);
    const response = await call(fixture, 'GET', '/vault', { headers });
    assert.equal(response.status, 409);
    assert.deepEqual(response.body, { detail: 'Vault id already belongs to another user', code: 'vault_id_conflict' });
    await fixture.server.stop();
  }

  // note_id_conflict from insertNote propagates through service and HTTP.
  {
    const base = createMemoryVaultRepository();
    const vaultRepo = {
      ...base,
      insertNote: () => {
        throw new CloudError(409, 'note_id_conflict', 'Note id already exists in this vault');
      },
    };
    const fixture = await createFixture(t, { vaultRepo });
    const { headers } = await createVerifiedSession(fixture);
    const response = await call(fixture, 'POST', '/notes', { body: { path: 'a.md', content: 'A' }, headers });
    assert.equal(response.status, 409);
    assert.deepEqual(response.body, { detail: 'Note id already exists in this vault', code: 'note_id_conflict' });
    await fixture.server.stop();
  }
});

test('a missing current object answers the fixed 500 note_object_missing over HTTP', async (t) => {
  const base = createMemoryNoteObjectStore();
  let failReads = false;
  const noteObjects = {
    ...base,
    getVersion: (input) => (failReads ? null : base.getVersion(input)),
  };
  const fixture = await createFixture(t, { noteObjects });
  const { headers } = await createVerifiedSession(fixture);
  const note = await createNote(fixture, headers, 'a.md', 'A');

  failReads = true;
  const read = await call(fixture, 'GET', `/notes/${note.id}`, { headers });
  assert.equal(read.status, 500);
  assert.deepEqual(read.body, { detail: 'Note content object is missing', code: 'note_object_missing' });
  const list = await call(fixture, 'GET', '/notes', { headers });
  assert.equal(list.status, 500);
  assert.deepEqual(list.body, { detail: 'Note content object is missing', code: 'note_object_missing' });
});

test('GET /notes supports folder and direct filtering', async (t) => {
  const fixture = await createFixture(t);
  const { headers } = await createVerifiedSession(fixture);
  await createNote(fixture, headers, 'root.md', 'Root');
  await createNote(fixture, headers, 'Work/direct.md', 'Direct');
  await createNote(fixture, headers, 'Work/Sub/nested.md', 'Nested');

  const rootDirect = await call(fixture, 'GET', '/notes?direct=1', { headers });
  assert.equal(rootDirect.status, 200);
  assert.deepEqual(rootDirect.body.notes.map((n) => n.path), ['root.md']);
  assert.equal(rootDirect.body.total, 1);

  const workDirect = await call(fixture, 'GET', '/notes?folder=Work&direct=1', { headers });
  assert.equal(workDirect.status, 200);
  assert.deepEqual(workDirect.body.notes.map((n) => n.path), ['Work/direct.md']);
  assert.equal(workDirect.body.total, 1);

  const workRecursive = await call(fixture, 'GET', '/notes?folder=Work', { headers });
  assert.equal(workRecursive.status, 200);
  assert.deepEqual(workRecursive.body.notes.map((n) => n.path).sort(), ['Work/Sub/nested.md', 'Work/direct.md']);
  assert.equal(workRecursive.body.total, 2);
});

test('GET /bootstrap returns consolidated vault state and enforces auth', async (t) => {
  const fixture = await createFixture(t);
  const anon = await call(fixture, 'GET', '/bootstrap');
  assert.equal(anon.status, 401);

  const { headers } = await createVerifiedSession(fixture);
  await createNote(fixture, headers, 'Work/Alpha.md', '---\ntitle: Alpha\ntags: [work]\nstatus: open\n---\n\nBody');
  const putPrefs = await call(fixture, 'PUT', '/preferences', { headers, body: { theme: 'washi' } });
  assert.equal(putPrefs.status, 200);
  const putSaved = await call(fixture, 'PUT', '/saved-searches', { headers, body: [{ id: 's1', name: 'Work', query: 'tag:work' }] });
  assert.equal(putSaved.status, 200);

  const boot = await call(fixture, 'GET', '/bootstrap', { headers });
  assert.equal(boot.status, 200);
  assert.ok(boot.body.vault?.id);
  assert.ok(Array.isArray(boot.body.capabilities));
  assert.equal(boot.body.preferences?.theme, 'washi');
  assert.equal(boot.body.savedSearches?.length, 1);
  assert.deepEqual(boot.body.templates, { customTemplates: [], hiddenLibraryTemplateIds: [] });
  assert.deepEqual(boot.body.tags, [{ tag: 'work', count: 1 }]);
  assert.equal(boot.body.hasProperties, true);
  assert.equal(boot.body.unreadNotifications, 0);
  assert.deepEqual(boot.body.directories, ['notes', 'notes/Work']);
  assert.equal(boot.body.tree?.path, 'notes');
  assert.equal(boot.body.tree?.total_notes, 1);
  assert.ok(boot.body.shares?.folders);
  assert.ok(boot.body.shares?.notes);
  assert.ok(boot.body.shares?.publicFolders);
});
