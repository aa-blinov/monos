import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createMemoryAuthRepository } from '../../support/memory-auth-repository.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';
import { createMemoryRateLimitStore } from '../../support/memory-rate-limit-store.js';
import { createMemoryVaultRepository } from '../../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../../support/memory-note-object-store.js';
import { asyncProxy } from '../../support/async-proxy.js';
import { computeTotp } from '../auth/totp.js';

function cborUint(major, num) {
  if (num < 24) return Buffer.from([(major << 5) | num]);
  if (num <= 0xff) return Buffer.from([(major << 5) | 24, num]);
  const b = Buffer.alloc(3);
  b[0] = (major << 5) | 25;
  b.writeUInt16BE(num, 1);
  return b;
}
const cborInt = (n) => (n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n));
const cborBytes = (buf) => Buffer.concat([cborUint(2, buf.length), buf]);
const cborText = (str) => { const b = Buffer.from(str, 'utf8'); return Buffer.concat([cborUint(3, b.length), b]); };
const cborMap = (entries) => Buffer.concat([cborUint(5, entries.length), ...entries.flat()]);

async function makeFixture(t, noteObjects = createMemoryNoteObjectStore()) {
  const origin = 'http://127.0.0.1:5174';
  const nowMs = 1_798_813_600_000;
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: origin,
    CLOUD_BOOTSTRAP_TOKEN: 'stage1-test-token-abc',
  });
  const app = createApp({
    repo: asyncProxy(createMemoryAuthRepository()),
    mailer: createOutboxMailer(),
    rateLimitStore: asyncProxy(createMemoryRateLimitStore()),
    vaultRepo: asyncProxy(createMemoryVaultRepository({ supportsIndex: true })),
    noteObjects: asyncProxy(noteObjects),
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
    body: { bootstrapToken: 'stage1-test-token-abc', email: 'owner@stage1.test', password: 'StrongPassword!123' },
  });
  assert.equal(boot.status, 201);
  return { req, origin, nowMs, auth: { Cookie: boot.headers.get('set-cookie').split(';')[0] } };
}

test('2FA TOTP setup, MFA login, recovery code login, regenerate, and disable work end-to-end', async (t) => {
  const f = await makeFixture(t);

  const password = 'StrongPassword!123';
  const noPassword = await f.req('POST', '/api/cloud/auth/mfa/totp/setup', { headers: f.auth, body: { password: 'wrong' } });
  assert.equal(noPassword.status, 401);
  const setup = await f.req('POST', '/api/cloud/auth/mfa/totp/setup', { headers: f.auth, body: { password } });
  assert.equal(setup.status, 200);
  assert.ok(setup.json.secret && setup.json.setupToken && setup.json.otpauthUri.startsWith('otpauth://totp/'));

  const validCode = computeTotp(setup.json.secret, f.nowMs);
  const enabled = await f.req('POST', '/api/cloud/auth/mfa/totp/enable', {
    headers: f.auth,
    body: { setupToken: setup.json.setupToken, code: validCode },
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.json.recoveryCodes.length, 8);

  const status = await f.req('GET', '/api/cloud/auth/mfa/status', { headers: f.auth });
  assert.equal(status.json.totpEnabled, true);
  assert.equal(status.json.recoveryCodesRemaining, 8);

  // Login now returns MFA challenge without session cookie
  const mfaLogin = await f.req('POST', '/api/cloud/auth/login', {
    body: { email: 'owner@stage1.test', password: 'StrongPassword!123' },
  });
  assert.equal(mfaLogin.status, 200);
  assert.equal(mfaLogin.json.mfaRequired, true);
  assert.equal(mfaLogin.headers.get('set-cookie'), null);

  // Verify using one recovery code
  const verified = await f.req('POST', '/api/cloud/auth/mfa/verify', {
    body: { challengeToken: mfaLogin.json.challengeToken, code: enabled.json.recoveryCodes[0] },
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.json.usedRecovery, true);
  assert.ok(verified.headers.get('set-cookie'));

  // Remaining count dropped to 7
  const afterRec = await f.req('GET', '/api/cloud/auth/mfa/status', { headers: f.auth });
  assert.equal(afterRec.json.recoveryCodesRemaining, 7);

  // A recovery code opens the account once
  const second = await f.req('POST', '/api/cloud/auth/login', { body: { email: 'owner@stage1.test', password } });
  const again = await f.req('POST', '/api/cloud/auth/mfa/verify', { body: { challengeToken: second.json.challengeToken, code: enabled.json.recoveryCodes[0] } });
  assert.equal(again.json.code, 'invalid_mfa_code');

  // Regenerate recovery codes
  const regen = await f.req('POST', '/api/cloud/auth/mfa/recovery-codes/regenerate', {
    headers: f.auth,
    body: { password: 'StrongPassword!123', code: validCode },
  });
  assert.equal(regen.status, 200);
  assert.equal(regen.json.recoveryCodes.length, 8);

  // The code of this half minute is spent, so it opens nothing more; the next one does
  const reused = await f.req('POST', '/api/cloud/auth/mfa/totp/disable', { headers: f.auth, body: { password, code: validCode } });
  assert.equal(reused.status, 401);
  assert.equal(reused.json.code, 'mfa_code_used');

  // Disable TOTP
  const disabled = await f.req('POST', '/api/cloud/auth/mfa/totp/disable', {
    headers: f.auth,
    body: { password: 'StrongPassword!123', code: computeTotp(setup.json.secret, f.nowMs + 30_000) },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.disabled, true);
});

test('Passkey registration, login, list, and delete work end-to-end', async (t) => {
  const f = await makeFixture(t);
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = Buffer.from('aabbccddeeff0011', 'hex');
  const rpId = '127.0.0.1';
  const rpIdHash = createHash('sha256').update(rpId).digest();

  assert.equal((await f.req('POST', '/api/cloud/auth/passkeys/register/options', { headers: f.auth, body: { password: 'wrong' } })).status, 401);
  const regOpts = await f.req('POST', '/api/cloud/auth/passkeys/register/options', { headers: f.auth, body: { password: 'StrongPassword!123' } });
  assert.equal(regOpts.status, 200);

  const coseKey = cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(Buffer.from(jwk.x, 'base64url'))],
    [cborInt(-3), cborBytes(Buffer.from(jwk.y, 'base64url'))],
  ]);
  const credIdLen = Buffer.alloc(2);
  credIdLen.writeUInt16BE(credId.length, 0);
  const authData = Buffer.concat([rpIdHash, Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), credIdLen, credId, coseKey]);
  const attObj = cborMap([[cborText('fmt'), cborText('none')], [cborText('attStmt'), cborMap([])], [cborText('authData'), cborBytes(authData)]]);
  const regClient = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: regOpts.json.options.challenge,
    origin: f.origin,
  })).toString('base64url');

  const regVerify = await f.req('POST', '/api/cloud/auth/passkeys/register/verify', {
    headers: f.auth,
    body: {
      challengeToken: regOpts.json.challengeToken,
      name: 'Work laptop',
      response: { clientDataJSON: regClient, attestationObject: attObj.toString('base64url'), transports: ['internal'] },
    },
  });
  assert.equal(regVerify.status, 201);
  assert.equal(regVerify.json.passkey.name, 'Work laptop');

  const list = await f.req('GET', '/api/cloud/auth/passkeys', { headers: f.auth });
  assert.equal(list.json.passkeys.length, 1);

  const loginOpts = await f.req('POST', '/api/cloud/auth/passkeys/login/options', { body: { email: 'owner@stage1.test' } });
  assert.equal(loginOpts.status, 200);
  // The answer must not tell who has an account
  assert.deepEqual(loginOpts.json.options.allowCredentials, []);
  const loginClient = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge: loginOpts.json.options.challenge,
    origin: f.origin,
  }));
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32BE(1, 0);
  const assertionAuthData = Buffer.concat([rpIdHash, Buffer.from([0x05]), countBuf]);
  const signature = sign('sha256', Buffer.concat([assertionAuthData, createHash('sha256').update(loginClient).digest()]), privateKey);

  const loginVerify = await f.req('POST', '/api/cloud/auth/passkeys/login/verify', {
    body: {
      challengeToken: loginOpts.json.challengeToken,
      response: {
        id: credId.toString('base64url'),
        clientDataJSON: loginClient.toString('base64url'),
        authenticatorData: assertionAuthData.toString('base64url'),
        signature: signature.toString('base64url'),
      },
    },
  });
  assert.equal(loginVerify.status, 200);
  assert.ok(loginVerify.headers.get('set-cookie'));

  const del = await f.req('DELETE', `/api/cloud/auth/passkeys/${regVerify.json.passkey.id}`, { headers: f.auth, body: { password: 'StrongPassword!123' } });
  assert.equal(del.status, 200);
  assert.equal(del.json.deleted, true);
});

test('bulk-action, e2ee/keyring, recurring tasks, and semantic hybrid search work', async (t) => {
  const objects = createMemoryNoteObjectStore();
  const erased = [];
  const f = await makeFixture(t, {
    ...objects,
    deleteAllNoteVersions: (ref) => { erased.push(ref.noteId); return objects.deleteAllNoteVersions(ref); },
  });
  const n1 = await f.req('POST', '/api/cloud/notes', {
    headers: f.auth,
    body: { path: 'Auto.md', content: '---\ntitle: "ТО машины"\n---\n\nЗаехать на авто в сервис на ремонт двигателя\n' },
  });
  const n2 = await f.req('POST', '/api/cloud/notes', {
    headers: f.auth,
    body: { path: 'Habit.md', content: '---\ntitle: "Зарядка"\ndue: 2027-01-01\nrepeat: daily\ntodo: true\n---\n\nУтренняя разминка\n' },
  });
  assert.equal(n1.status, 201);
  assert.equal(n2.status, 201);

  // Semantic hybrid search matches EN query against RU note
  const sem = await f.req('POST', '/api/cloud/search', {
    headers: f.auth,
    body: { query: 'car mechanic repair', mode: 'hybrid' },
  });
  assert.equal(sem.status, 200);
  assert.ok(sem.json.results.some((r) => r.id === n1.json.note.id && r.matchKind === 'semantic'));

  // Recurring task advances due date instead of staying completed
  const tasks = await f.req('GET', '/api/cloud/tasks', { headers: f.auth });
  assert.equal(tasks.status, 200);
  const habit = tasks.json.items.find((i) => i.id === n2.json.note.id);
  assert.equal(habit.repeat, 'daily');
  const toggle = await f.req('POST', `/api/cloud/notes/${n2.json.note.id}/toggle-task`, {
    headers: f.auth,
    body: { todoCompleted: true },
  });
  assert.equal(toggle.status, 200);
  assert.equal(toggle.json.repeated, true);
  assert.equal(toggle.json.nextDue, '2027-01-02');

  // January 31 goes to February 28 and comes back to March 31
  const rent = await f.req('POST', '/api/cloud/notes', {
    headers: f.auth,
    body: { path: 'Rent.md', content: '---\ntitle: "Rent"\ndue: 2027-01-31\nrepeat: monthly\ntodo: true\n---\n\nPay\n' },
  });
  const pay = () => f.req('POST', `/api/cloud/notes/${rent.json.note.id}/toggle-task`, { headers: f.auth, body: { todoCompleted: true } });
  assert.equal((await pay()).json.nextDue, '2027-02-28');
  assert.equal((await pay()).json.nextDue, '2027-03-31');
  const rentNote = await f.req('GET', `/api/cloud/notes/${rent.json.note.id}`, { headers: f.auth });
  assert.doesNotMatch(JSON.stringify(rentNote.json), /repeat_day/);

  // Pages of a hybrid search never repeat a note and never lose one
  for (let i = 0; i < 5; i += 1) {
    await f.req('POST', '/api/cloud/notes', { headers: f.auth, body: { path: `Repair ${i}.md`, content: i < 3 ? 'car repair\n' : 'машина ремонт\n' } });
  }
  const seen = [];
  let more = true;
  while (more) {
    const page = await f.req('POST', '/api/cloud/search', { headers: f.auth, body: { query: 'car repair', mode: 'hybrid', limit: 2, offset: seen.length } });
    seen.push(...page.json.results.map((r) => r.id));
    more = page.json.hasMore;
    assert.ok(seen.length <= page.json.total);
    if (!more) assert.equal(seen.length, page.json.total);
  }
  assert.equal(new Set(seen).size, seen.length);
  assert.ok(seen.length >= 5);

  // E2EE keyring save/fetch
  const putKeyring = await f.req('PUT', '/api/cloud/e2ee/keyring', {
    headers: f.auth,
    body: {
      version: 1,
      wrappedByPassphrase: { salt: 'AAAA', iv: 'BBBB', data: 'CCCC' },
      wrappedByRecovery: { salt: 'DDDD', iv: 'EEEE', data: 'FFFF' },
      recoveryHint: 'Safe binder',
    },
  });
  assert.equal(putKeyring.status, 200);
  const getKeyring = await f.req('GET', '/api/cloud/e2ee/keyring', { headers: f.auth });
  assert.equal(getKeyring.json.keyring.recoveryHint, 'Safe binder');

  // Bulk color, move, delete
  const bulkColor = await f.req('POST', '/api/cloud/notes/bulk-action', {
    headers: f.auth,
    body: { ids: [n1.json.note.id, n2.json.note.id], action: 'color', color: 'green' },
  });
  assert.deepEqual(bulkColor.json.changed.length, 2);

  const bulkMove = await f.req('POST', '/api/cloud/notes/bulk-action', {
    headers: f.auth,
    body: { ids: [n1.json.note.id], action: 'move', targetFolder: 'Archive' },
  });
  assert.equal(bulkMove.json.changed.length, 1);

  const bulkDel = await f.req('POST', '/api/cloud/notes/bulk-action', {
    headers: f.auth,
    body: { ids: [n1.json.note.id], action: 'delete' },
  });
  assert.equal(bulkDel.json.changed.length, 1);
  assert.deepEqual(erased, []);

  // Deleting for good takes the stored text with it, in bulk as well as one by one
  const forever = await f.req('POST', '/api/cloud/notes/bulk-action', {
    headers: f.auth,
    body: { ids: [n1.json.note.id, n2.json.note.id], action: 'delete', permanent: true },
  });
  assert.equal(forever.json.changed.length, 2);
  assert.deepEqual(erased.sort(), [n1.json.note.id, n2.json.note.id].sort());
});
