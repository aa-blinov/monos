import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { startServer } from '../server.js';
import { openCloudDatabase } from '../adapters/sqlite-db.js';
import { createSqliteAuthRepository } from '../adapters/sqlite-auth-repository.js';
import { createSqliteVaultRepository } from '../adapters/sqlite-vault-repository.js';
import { createSqliteRateLimitStore } from '../adapters/sqlite-rate-limit-store.js';
import { createFsNoteObjectStore } from '../adapters/fs-note-object-store.js';
import { createOutboxMailer } from '../../support/outbox-mailer.js';

const ORIGIN = 'https://cloud.example';

function cookieFrom(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

test('account security, sessions, owner admin, named MCP tokens, and audit log work end-to-end on SQLite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-sec-e2e-'));
  const dbHandle = openCloudDatabase(path.join(dir, 'cloud.sqlite'));
  const repo = createSqliteAuthRepository(dbHandle);
  const vaultRepo = createSqliteVaultRepository(dbHandle);
  const rateLimitStore = createSqliteRateLimitStore(dbHandle);
  const noteObjects = createFsNoteObjectStore({ rootDir: path.join(dir, 'objects') });
  const mailer = createOutboxMailer();
  const config = loadConfig({
    NODE_ENV: 'test',
    CLOUD_ALLOWED_ORIGINS: ORIGIN,
    CLOUD_BOOTSTRAP_TOKEN: 'boot-secret',
    CLOUD_DATA_DIR: dir,
  });
  const server = await startServer({ repo, mailer, rateLimitStore, vaultRepo, noteObjects, config, onStop: () => dbHandle.close() });
  const post = (p, body, cookie = '', extraHeaders = {}) => fetch(`${server.base}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(cookie ? { cookie } : {}), ...extraHeaders },
    body: JSON.stringify(body),
  });
  const get = (p, cookie = '') => fetch(`${server.base}${p}`, { headers: cookie ? { cookie } : {} });
  const del = (p, cookie = '') => fetch(`${server.base}${p}`, { method: 'DELETE', headers: { Origin: ORIGIN, ...(cookie ? { cookie } : {}) } });

  try {
    // 1. Bootstrap owner
    const boot = await post('/api/cloud/auth/bootstrap', { bootstrapToken: 'boot-secret', email: 'owner@example.com', password: 'initial-password-123' }, '', { 'User-Agent': 'DesktopBrowser/1.0' });
    assert.equal(boot.status, 201);
    const ownerCookie1 = cookieFrom(boot);

    // Second owner session
    const login2 = await post('/api/cloud/auth/login', { email: 'owner@example.com', password: 'initial-password-123' }, '', { 'User-Agent': 'MobilePhone/2.0' });
    assert.equal(login2.status, 200);
    const ownerCookie2 = cookieFrom(login2);

    // Sessions list shows both without exposing tokenHash
    const sessRes = await (await get('/api/cloud/auth/sessions', ownerCookie1)).json();
    assert.equal(sessRes.sessions.length, 2);
    assert.equal('tokenHash' in sessRes.sessions[0], false);
    assert.equal(sessRes.sessions.filter((s) => s.current).length, 1);

    // Change password with wrong current password -> 401
    const badChange = await post('/api/cloud/auth/change-password', { currentPassword: 'wrong', newPassword: 'new-strong-password-456' }, ownerCookie1);
    assert.equal(badChange.status, 401);

    // Change password revokes session 2, keeps session 1
    const goodChange = await post('/api/cloud/auth/change-password', { currentPassword: 'initial-password-123', newPassword: 'new-strong-password-456', revokeOtherSessions: true }, ownerCookie1);
    assert.equal(goodChange.status, 200);
    assert.equal((await goodChange.json()).revokedSessions, 1);
    assert.equal((await get('/api/cloud/auth/me', ownerCookie2)).status, 401);
    assert.equal((await get('/api/cloud/auth/me', ownerCookie1)).status, 200);

    // 2. Invite member & list pending invite & revoke one
    await post('/api/cloud/auth/invitations', { email: 'temp@example.com' }, ownerCookie1);
    const admin1 = await (await get('/api/cloud/auth/admin/users', ownerCookie1)).json();
    assert.equal(admin1.invitations.length, 1);
    assert.equal((await del(`/api/cloud/auth/invitations/${admin1.invitations[0].id}`, ownerCookie1)).status, 200);
    const admin2 = await (await get('/api/cloud/auth/admin/users', ownerCookie1)).json();
    assert.equal(admin2.invitations.length, 0);

    // Invite active member, accept, verify, disable, confirm blocked, re-enable
    await post('/api/cloud/auth/invitations', { email: 'member@example.com' }, ownerCookie1);
    const inviteCode = mailer.messages.find((m) => m.email === 'member@example.com' && m.purpose === 'invite').code;
    assert.equal((await post('/api/cloud/auth/accept-invite', { code: inviteCode, password: 'member-password-123' })).status, 204);
    const verifyCode = mailer.messages.find((m) => m.email === 'member@example.com' && m.purpose === 'verification').code;
    const verifiedMember = await post('/api/cloud/auth/verify-email', { code: verifyCode });
    assert.equal(verifiedMember.status, 200);
    const memberCookie = cookieFrom(verifiedMember);
    const memberId = (await verifiedMember.json()).user.id;

    // Owner cannot disable self
    const ownerId = admin1.users.find((u) => u.role === 'owner').id;
    assert.equal((await post(`/api/cloud/auth/admin/users/${ownerId}/disable`, {}, ownerCookie1)).status, 400);

    // Disable member revokes session and blocks login
    assert.equal((await post(`/api/cloud/auth/admin/users/${memberId}/disable`, {}, ownerCookie1)).status, 200);
    assert.equal((await get('/api/cloud/auth/me', memberCookie)).status, 401);
    const blockedLogin = await post('/api/cloud/auth/login', { email: 'member@example.com', password: 'member-password-123' });
    assert.equal(blockedLogin.status, 403);
    assert.equal((await blockedLogin.json()).code, 'account_disabled');

    // Re-enable allows login again
    assert.equal((await post(`/api/cloud/auth/admin/users/${memberId}/enable`, {}, ownerCookie1)).status, 200);
    const reloginMember = await post('/api/cloud/auth/login', { email: 'member@example.com', password: 'member-password-123' });
    assert.equal(reloginMember.status, 200);
    const memberCookieActive = cookieFrom(reloginMember);

    // Owner creates verified member directly; member cannot create users; duplicate returns 409
    const directRes = await post('/api/cloud/auth/admin/users', { email: 'direct@example.com', password: 'direct-password-123' }, ownerCookie1);
    assert.equal(directRes.status, 201);
    const directUser = (await directRes.json()).user;
    assert.equal(directUser.role, 'member');
    assert.equal(Number.isInteger(directUser.verifiedAt), true);
    assert.equal((await post('/api/cloud/auth/login', { email: 'direct@example.com', password: 'direct-password-123' })).status, 200);
    assert.equal((await post('/api/cloud/auth/admin/users', { email: 'direct@example.com', password: 'direct-password-456' }, ownerCookie1)).status, 409);
    const memberCreateRes = await post('/api/cloud/auth/admin/users', { email: 'nope@example.com', password: 'nope-password-123' }, memberCookieActive);
    assert.equal(memberCreateRes.status, 403);
    assert.equal((await memberCreateRes.json()).code, 'owner_required');

    // 3. Named MCP token + audit log
    const createdTok = await post('/api/cloud/mcp/tokens', { name: 'Cursor Laptop' }, ownerCookie1);
    assert.equal(createdTok.status, 201);
    const { token: mcpToken, record: tokRecord } = await createdTok.json();
    assert.match(mcpToken, /^mcp_/);

    const mcpCall = await fetch(`${server.base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${mcpToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'monos_list_tree', arguments: {} },
      }),
    });
    assert.equal(mcpCall.status, 200);

    const auditRes = await (await get('/api/cloud/mcp/audit', ownerCookie1)).json();
    assert.equal(auditRes.items.length, 1);
    assert.equal(auditRes.items[0].tokenName, 'Cursor Laptop');
    assert.equal(auditRes.items[0].toolName, 'monos_list_tree');

    // Revoking token blocks further MCP calls
    assert.equal((await del(`/api/cloud/mcp/tokens/${tokRecord.id}`, ownerCookie1)).status, 200);
    const revokedCall = await fetch(`${server.base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'monos_list_tree', arguments: {} } }),
    });
    assert.equal(revokedCall.status, 401);
  } finally {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
