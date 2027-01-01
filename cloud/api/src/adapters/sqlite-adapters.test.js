import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openCloudDatabase } from './sqlite-db.js';
import { createSqliteAuthRepository } from './sqlite-auth-repository.js';
import { createSqliteVaultRepository } from './sqlite-vault-repository.js';
import { createSqliteRateLimitStore } from './sqlite-rate-limit-store.js';
import { createFsNoteObjectStore } from './fs-note-object-store.js';

const NOW = 1_800_000_000_000;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-cloud-adapters-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('sqlite auth repository enforces single owner, atomic verify/recovery, and persists across restart', (t) => {
  const dir = tempDir(t);
  const dbPath = path.join(dir, 'cloud.sqlite');

  let h1 = openCloudDatabase(dbPath);
  const auth1 = createSqliteAuthRepository(h1);
  assert.equal(auth1.isMemoryAdapter, false);

  const owner = auth1.createFirstOwner({ email: 'Owner@Example.com', passwordHash: 'h1', verifiedAt: NOW });
  assert.equal(owner.email, 'owner@example.com');
  assert.equal(owner.role, 'owner');
  assert.equal(auth1.createFirstOwner({ email: 'other@example.com', passwordHash: 'h2', verifiedAt: NOW }), null);
  assert.equal(auth1.countOwners(), 1);

  assert.throws(
    () => auth1.createUser({ email: 'OWNER@example.com', passwordHash: 'h3', role: 'member', verifiedAt: null }),
    (err) => err.code === 'email_already_exists',
  );

  const member = auth1.createUser({ email: 'member@example.com', passwordHash: 'hm', role: 'member', verifiedAt: null });
  auth1.createCode({ purpose: 'verification', email: member.email, userId: member.id, codeHash: 'v1', expiresAt: NOW + 60_000 });
  auth1.createCode({ purpose: 'verification', email: member.email, userId: member.id, codeHash: 'v2', expiresAt: NOW + 60_000 });
  const verified = auth1.verifyUserAndRevokeCodes({ codeHash: 'v1', now: NOW + 100 });
  assert.equal(verified.verifiedAt, NOW + 100);
  assert.equal(auth1.verifyUserAndRevokeCodes({ codeHash: 'v2', now: NOW + 200 }), null);

  auth1.createSession({ userId: owner.id, tokenHash: 'sess-owner', expiresAt: NOW + 60_000 });
  auth1.createSession({ userId: member.id, tokenHash: 'sess-member', expiresAt: NOW + 60_000 });
  auth1.createCode({ purpose: 'recovery', email: member.email, userId: member.id, codeHash: 'rec-1', expiresAt: NOW + 60_000 });
  const reset = auth1.resetPasswordAndRevokeAccess({ codeHash: 'rec-1', passwordHash: 'hm2', now: NOW + 300 });
  assert.equal(reset.passwordHash, 'hm2');
  assert.equal(auth1.findSession({ tokenHash: 'sess-member', now: NOW + 400 }), null);
  assert.ok(auth1.findSession({ tokenHash: 'sess-owner', now: NOW + 400 }));
  h1.close();

  // Reopen DB and verify state survived restart.
  const h2 = openCloudDatabase(dbPath);
  t.after(() => h2.close());
  const auth2 = createSqliteAuthRepository(h2);
  assert.equal(auth2.findUserByEmail('owner@example.com').id, owner.id);
  assert.equal(auth2.findUserById(member.id).passwordHash, 'hm2');
  assert.equal(auth2.findUserById(undefined), null);
  assert.equal(auth2.isUserDisabled(undefined), false);
  assert.ok(auth2.findSession({ tokenHash: 'sess-owner', now: NOW + 500 }));
  assert.equal(auth2.findSession({ tokenHash: 'sess-member', now: NOW + 500 }), null);
});

test('sqlite vault repository persists full parity state while lock sessions stay ephemeral', (t) => {
  const dir = tempDir(t);
  const dbPath = path.join(dir, 'vault.sqlite');
  const h1 = openCloudDatabase(dbPath);
  const v1 = createSqliteVaultRepository(h1);
  assert.equal(v1.isMemoryAdapter, false);

  const vault = v1.ensureVault({ userId: 'u1', vaultId: 'v1' });
  assert.equal(v1.ensureVault({ userId: 'u1', vaultId: 'v-other' }).id, vault.id);

  const inserted = v1.insertNote({ vaultId: 'v1', noteId: 'n1', path: 'Work/A.md', currentVersion: 'ver1', now: NOW });
  assert.equal(inserted.status, 'created');
  assert.deepEqual(Object.keys(inserted.note).sort(), ['createdAt', 'currentVersion', 'id', 'path', 'updatedAt', 'vaultId']);
  assert.equal(v1.insertNote({ vaultId: 'v1', noteId: 'n2', path: 'Work/A.md', currentVersion: 'ver2', now: NOW }).status, 'exists');

  const casOk = v1.compareAndSwapNote({ vaultId: 'v1', noteId: 'n1', baseVersion: 'ver1', nextVersion: 'ver2', now: NOW + 10 });
  assert.equal(casOk.status, 'updated');
  const casConflict = v1.compareAndSwapNote({ vaultId: 'v1', noteId: 'n1', baseVersion: 'ver1', nextVersion: 'ver3', now: NOW + 20 });
  assert.equal(casConflict.status, 'conflict');

  v1.setNoteColor({ vaultId: 'v1', noteId: 'n1', color: 'blue' });
  v1.touchNote({ vaultId: 'v1', noteId: 'n1', now: NOW + 50 });
  v1.setFolderConfig({ vaultId: 'v1', path: 'Work', icon: 'folder', color: 'red' });
  v1.setTemplates({ vaultId: 'v1', data: { customTemplates: [{ id: 't1', title: 'Daily' }], hiddenLibraryTemplateIds: [] } });
  v1.setSavedSearches({ vaultId: 'v1', data: [{ id: 's1', name: 'Focus', query: 'tag:focus' }] });
  v1.setPreferences({ vaultId: 'v1', data: { theme: 'nord' } });
  v1.insertAttachment({
    vaultId: 'v1',
    attachment: { id: 'a1', path: 'Work/_attachments/pic.png', name: 'pic.png', blobId: 'b1', size: 12, mime: 'image/png', kind: 'image' },
  });
  v1.trashAttachments({ vaultId: 'v1', paths: ['Work/_attachments/pic.png'], batchId: 'batch-1', now: NOW + 60 });
  assert.equal(v1.restoreAttachmentBatch({ vaultId: 'v1', batchId: 'batch-1' }).length, 1);
  v1.setLockSession({ userId: 'u1', sessionKey: 'sk1', vaultId: 'v1', noteId: 'n1', lockSession: { key: 'secret' } });
  assert.deepEqual(v1.getLockSession({ sessionKey: 'sk1', vaultId: 'v1', noteId: 'n1' }), { key: 'secret' });
  h1.close();

  const h2 = openCloudDatabase(dbPath);
  t.after(() => h2.close());
  const v2 = createSqliteVaultRepository(h2);
  assert.equal(v2.findNote({ vaultId: 'v1', noteId: 'n1' }).currentVersion, 'ver2');
  assert.deepEqual(v2.getNoteExtras({ vaultId: 'v1', noteId: 'n1' }), { color: 'blue', lastOpened: NOW + 50 });
  assert.equal(v2.listNoteVersions({ vaultId: 'v1', noteId: 'n1' }).length, 2);
  assert.equal(v2.getFolderConfigs({ vaultId: 'v1' }).get('Work').icon, 'folder');
  assert.equal(v2.getTemplates({ vaultId: 'v1' }).customTemplates[0].id, 't1');
  assert.equal(v2.getSavedSearches({ vaultId: 'v1' })[0].id, 's1');
  assert.equal(v2.getPreferences({ vaultId: 'v1' }).theme, 'nord');
  assert.equal(v2.findAttachmentByPath({ vaultId: 'v1', path: 'Work/_attachments/pic.png' }).kind, 'image');
  assert.equal(v2.getLockSession({ sessionKey: 'sk1', vaultId: 'v1', noteId: 'n1' }), null, 'lock keys never persist to disk');
});

test('sqlite rate limit store persists fixed windows and rejects invalid inputs', (t) => {
  const dir = tempDir(t);
  const dbPath = path.join(dir, 'rl.sqlite');
  const h1 = openCloudDatabase(dbPath);
  const store1 = createSqliteRateLimitStore(h1);
  assert.equal(store1.isMemoryAdapter, false);

  assert.deepEqual(store1.hit('k1', NOW, 1000), { count: 1, resetAt: NOW + 1000 });
  assert.deepEqual(store1.hit('k1', NOW + 500, 1000), { count: 2, resetAt: NOW + 1000 });
  h1.close();

  const h2 = openCloudDatabase(dbPath);
  t.after(() => h2.close());
  const store2 = createSqliteRateLimitStore(h2);
  assert.deepEqual(store2.hit('k1', NOW + 600, 1000), { count: 3, resetAt: NOW + 1000 });
  assert.deepEqual(store2.hit('k1', NOW + 1000, 1000), { count: 1, resetAt: NOW + 2000 });
  assert.throws(() => store2.hit('', NOW), (err) => err.code === 'invalid_rate_limit_store_input');
});

test('fs note object store round-trips versions/blobs atomically and blocks traversal', (t) => {
  const rootDir = tempDir(t);
  const store = createFsNoteObjectStore({ rootDir });
  assert.equal(store.isMemoryAdapter, false);

  store.putVersion({ vaultId: 'vault_1', noteId: 'note_1', version: 'ver_1', content: '# Привет\n\n[[Link]]\n' });
  assert.deepEqual(store.getVersion({ vaultId: 'vault_1', noteId: 'note_1', version: 'ver_1' }), { content: '# Привет\n\n[[Link]]\n' });
  assert.equal(store.getVersion({ vaultId: 'vault_2', noteId: 'note_1', version: 'ver_1' }), null);

  store.putBlob({ vaultId: 'vault_1', blobId: 'blob_1', data: Buffer.from([1, 2, 3, 4]) });
  assert.deepEqual(store.getBlob({ vaultId: 'vault_1', blobId: 'blob_1' }), Buffer.from([1, 2, 3, 4]));
  store.deleteBlob({ vaultId: 'vault_1', blobId: 'blob_1' });
  assert.equal(store.getBlob({ vaultId: 'vault_1', blobId: 'blob_1' }), null);

  store.deleteVersion({ vaultId: 'vault_1', noteId: 'note_1', version: 'ver_1' });
  assert.equal(store.getVersion({ vaultId: 'vault_1', noteId: 'note_1', version: 'ver_1' }), null);

  assert.throws(
    () => store.putVersion({ vaultId: '../escape', noteId: 'n1', version: 'v1', content: 'x' }),
    (err) => err.code === 'invalid_object_key',
  );
});

test('sqlite vault repository persists notifications, note_user_shares, folder permissions, lang, customDomain, and vaultKv across restart', (t) => {
  const dir = tempDir(t);
  const dbPath = path.join(dir, 'collab.sqlite');
  const h1 = openCloudDatabase(dbPath);
  const v1 = createSqliteVaultRepository(h1);

  v1.upsertFolderShare({
    id: 'fs1',
    ownerVaultId: 'v1',
    ownerUserId: 'u1',
    ownerEmail: 'owner@example.com',
    folderPath: 'Docs',
    targetUserId: 'u2',
    targetEmail: 'bob@example.com',
    permission: 'read',
    now: NOW,
  });
  const fsUpdated = v1.updateFolderSharePermission({ shareId: 'fs1', ownerUserId: 'u1', permission: 'comment' });
  assert.equal(fsUpdated.permission, 'comment');

  v1.upsertNoteUserShare({
    id: 'ns1',
    ownerVaultId: 'v1',
    ownerUserId: 'u1',
    ownerEmail: 'owner@example.com',
    noteId: 'n1',
    targetUserId: 'u2',
    targetEmail: 'bob@example.com',
    permission: 'comment',
    now: NOW,
  });
  v1.updateNoteUserSharePermission({ shareId: 'ns1', ownerUserId: 'u1', permission: 'write' });

  v1.createNotification({
    id: 'nt1',
    userId: 'u2',
    kind: 'mention',
    actorEmail: 'owner@example.com',
    noteId: undefined,
    noteTitle: 'Plan',
    shareId: undefined,
    noteShareId: 'ns1',
    excerpt: 'Check this',
    now: NOW,
  });

  v1.upsertNoteShare({ token: 'tok-note-1234567890', vaultId: 'v1', noteId: 'n1', now: NOW, lang: 'en' });
  v1.upsertFolderPublicShare({
    token: 'tok-folder-1234567890',
    vaultId: 'v1',
    folderPath: 'Docs',
    title: 'Docs Site',
    allowCopy: true,
    now: NOW,
    lang: 'ru',
    customDomain: 'Docs.Example.Test',
  });
  v1.setVaultKv({ vaultId: 'v1', key: 'shared_note_atts:n1', value: ['pic.png'] });
  h1.close();

  const h2 = openCloudDatabase(dbPath);
  t.after(() => h2.close());
  const v2 = createSqliteVaultRepository(h2);

  assert.equal(v2.findFolderShareById('fs1').permission, 'comment');
  assert.equal(v2.findNoteUserShareById('ns1').permission, 'write');
  assert.equal(v2.listIncomingNoteUserShares('u2').length, 1);
  assert.equal(v2.countUnreadNotifications('u2'), 1);
  assert.equal(v2.listNotifications({ userId: 'u2' })[0].noteId, null);
  assert.equal(v2.markNotificationRead({ userId: 'u2', notificationId: 'nt1', now: NOW + 10 }).readAt, NOW + 10);
  assert.equal(v2.countUnreadNotifications('u2'), 0);
  assert.equal(v2.findNoteShareByToken('tok-note-1234567890').lang, 'en');
  assert.equal(v2.findFolderPublicShareByDomain('docs.example.test').token, 'tok-folder-1234567890');
  assert.equal(v2.findFolderPublicShareByDomain('docs.example.test').lang, 'ru');
  assert.deepEqual(v2.getVaultKv({ vaultId: 'v1', key: 'shared_note_atts:n1' }), ['pic.png']);
});

test('sqlite auth repository persists OAuth clients, codes, token rotation, replay revocation, and scoped PATs', (t) => {
  const dir = tempDir(t);
  const dbPath = path.join(dir, 'oauth.sqlite');
  const h1 = openCloudDatabase(dbPath);
  const auth1 = createSqliteAuthRepository(h1);
  const user = auth1.createFirstOwner({ email: 'oauth@example.com', passwordHash: 'h', verifiedAt: NOW });
  const pat = auth1.createMcpToken({ userId: user.id, name: 'RO', tokenHash: 'pat-ro', tokenPrefix: 'mcp_ro', scopes: 'mcp:read', now: NOW });
  assert.equal(pat.scopes, 'mcp:read');
  assert.equal(auth1.findUserByMcpTokenHash('pat-ro').mcp.scopes, 'mcp:read');

  auth1.createOAuthClient({
    clientId: 'mco_cli_1',
    clientName: 'Claude',
    redirectUris: ['https://claude.ai/cb'],
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    tokenEndpointAuthMethod: 'none',
    scope: 'mcp:read mcp:write',
    now: NOW,
  });
  auth1.createOAuthCode({
    codeHash: 'code-1',
    grantId: 'grant-1',
    clientId: 'mco_cli_1',
    userId: user.id,
    redirectUri: 'https://claude.ai/cb',
    codeChallenge: 'a'.repeat(43),
    codeChallengeMethod: 'S256',
    scope: 'mcp:read mcp:write',
    resource: 'https://monos.test/mcp',
    expiresAt: NOW + 300_000,
    now: NOW,
  });
  assert.equal(auth1.consumeOAuthCode({ codeHash: 'code-1', now: NOW + 1000 }).status, 'ok');
  auth1.createOAuthToken({
    id: 'tok-1',
    grantId: 'grant-1',
    userId: user.id,
    clientId: 'mco_cli_1',
    clientName: 'Claude',
    accessTokenHash: 'at-1',
    refreshTokenHash: 'rt-1',
    scope: 'mcp:read mcp:write',
    resource: 'https://monos.test/mcp',
    accessExpiresAt: NOW + 3_600_000,
    refreshExpiresAt: NOW + 86_400_000,
    now: NOW + 1000,
  });
  h1.close();

  const h2 = openCloudDatabase(dbPath);
  t.after(() => h2.close());
  const auth2 = createSqliteAuthRepository(h2);
  assert.equal(auth2.findOAuthClient('mco_cli_1').clientName, 'Claude');
  assert.equal(auth2.findOAuthAccessToken({ tokenHash: 'at-1', now: NOW + 2000 }).token.grantId, 'grant-1');
  const rot = auth2.rotateOAuthRefreshToken({
    refreshTokenHash: 'rt-1',
    nextId: 'tok-2',
    nextAccessTokenHash: 'at-2',
    nextRefreshTokenHash: 'rt-2',
    nextAccessExpiresAt: NOW + 7_200_000,
    nextRefreshExpiresAt: NOW + 86_400_000,
    now: NOW + 3000,
  });
  assert.equal(rot.status, 'ok');
  assert.equal(auth2.findOAuthAccessToken({ tokenHash: 'at-1', now: NOW + 3001 }), null);
  assert.equal(auth2.findOAuthAccessToken({ tokenHash: 'at-2', now: NOW + 3001 }).token.id, 'tok-2');
  assert.equal(auth2.listOAuthGrants(user.id, NOW + 3001).length, 1);

  // Reusing rt-1 revokes the entire grant family
  const reuse = auth2.rotateOAuthRefreshToken({
    refreshTokenHash: 'rt-1',
    nextId: 'tok-3',
    nextAccessTokenHash: 'at-3',
    nextRefreshTokenHash: 'rt-3',
    nextAccessExpiresAt: NOW + 9_000_000,
    nextRefreshExpiresAt: NOW + 86_400_000,
    now: NOW + 4000,
  });
  assert.equal(reuse.status, 'reused');
  assert.equal(auth2.findOAuthAccessToken({ tokenHash: 'at-2', now: NOW + 4001 }), null);
  assert.equal(auth2.listOAuthGrants(user.id, NOW + 4001).length, 0);

  // Add an unreferenced stale client and an active client, then run pruneExpiredAuthRecords
  auth2.createOAuthClient({
    clientId: 'mco_cli_stale',
    clientName: 'Stale',
    redirectUris: ['https://stale.example/cb'],
    grantTypes: ['authorization_code'],
    responseTypes: ['code'],
    tokenEndpointAuthMethod: 'none',
    scope: 'mcp:read',
    now: NOW,
  });
  auth2.createOAuthClient({
    clientId: 'mco_cli_keep',
    clientName: 'Keep',
    redirectUris: ['https://keep.example/cb'],
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    tokenEndpointAuthMethod: 'none',
    scope: 'mcp:read',
    now: NOW,
  });
  auth2.createOAuthToken({
    id: 'tok-keep',
    grantId: 'grant-keep',
    userId: user.id,
    clientId: 'mco_cli_keep',
    clientName: 'Keep',
    accessTokenHash: 'at-keep',
    refreshTokenHash: 'rt-keep',
    scope: 'mcp:read',
    resource: 'https://monos.test/mcp',
    accessExpiresAt: NOW + 60 * 24 * 60 * 60 * 1000,
    refreshExpiresAt: NOW + 90 * 24 * 60 * 60 * 1000,
    now: NOW,
  });
  const pruned = auth2.pruneExpiredAuthRecords({ now: NOW + 35 * 24 * 60 * 60 * 1000 });
  assert.equal(pruned.removedOAuthCodes, 1);
  assert.equal(pruned.removedOAuthTokens, 2);
  assert.equal(pruned.removedOAuthClients, 2);
  assert.equal(auth2.findOAuthClient('mco_cli_stale'), null);
  assert.ok(auth2.findOAuthClient('mco_cli_keep'));
});
