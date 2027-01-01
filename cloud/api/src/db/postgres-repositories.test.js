import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPostgresClient } from './client.js';
import { createDrizzleAuthRepository } from './repositories/auth-repository.js';
import { createDrizzleVaultRepository } from './repositories/vault-repository.js';
import { extractNoteIndexEntry } from '../vault/indexer.js';

const PG_URL = process.env.TEST_DATABASE_URL || process.env.CLOUD_DATABASE_URL || '';

async function resetDb(client) {
  await client.migrate();
  await client.pool.query(`
    TRUNCATE TABLE
      users, codes, sessions, mcp_tokens, mcp_api_tokens, mcp_audit_log,
      oauth_clients, oauth_codes, oauth_tokens,
      vaults, notes, note_versions, trashed_notes, folders, folder_configs,
      attachments, attachment_trash, note_index, vault_kv, app_kv,
      push_subscriptions, sent_reminders, note_shares, folder_shares,
      inbound_email_tokens, attachment_text, note_comments,
      folder_public_shares, notifications, note_user_shares,
      user_passkeys, auth_challenges, e2ee_keyrings, note_embeddings
    RESTART IDENTITY CASCADE
  `);
}

test('drizzle postgres repositories enforce constraints, CAS, Cyrillic pg_trgm search, and sharing', { skip: !PG_URL }, async (t) => {
  const client = createPostgresClient({ connectionString: PG_URL, max: 5 });
  t.after(() => client.close());
  await resetDb(client);
  // Running migrate a second time concurrently verifies advisory-lock idempotency.
  await Promise.all([client.migrate(), client.migrate()]);

  const authRepo = createDrizzleAuthRepository(client);
  const vaultRepo = createDrizzleVaultRepository(client);
  const now = 1_760_000_000_000;

  assert.equal(authRepo.isMemoryAdapter, false);
  assert.equal(vaultRepo.isMemoryAdapter, false);
  assert.equal(vaultRepo.supportsIndex, true);

  // Concurrent first-owner bootstrap allows exactly one owner.
  const [ownerA, ownerB] = await Promise.all([
    authRepo.createFirstOwner({ email: 'Owner@Example.com', passwordHash: 'h1', verifiedAt: now }),
    authRepo.createFirstOwner({ email: 'other@example.com', passwordHash: 'h2', verifiedAt: now }),
  ]);
  const owner = ownerA || ownerB;
  assert.ok(owner);
  assert.equal(Boolean(ownerA) !== Boolean(ownerB), true);
  assert.equal(await authRepo.countOwners(), 1);

  const member = await authRepo.createUser({ email: 'bob@example.com', passwordHash: 'h3', role: 'member', verifiedAt: null });
  await authRepo.createCode({ purpose: 'verification', email: member.email, userId: member.id, codeHash: 'v1', expiresAt: now + 60_000 });
  const verified = await authRepo.verifyUserAndRevokeCodes({ codeHash: 'v1', now: now + 1000 });
  assert.equal(verified.verifiedAt, now + 1000);
  assert.equal(await authRepo.verifyUserAndRevokeCodes({ codeHash: 'v1', now: now + 2000 }), null);

  await authRepo.createSession({ userId: owner.id, tokenHash: 'sess-1', expiresAt: now + 86_400_000, createdAt: now, lastSeenAt: now, userAgent: 'TestAgent' });
  assert.equal((await authRepo.findSession({ tokenHash: 'sess-1', now })).userId, owner.id);
  assert.equal((await authRepo.listUserSessions(owner.id, now)).length, 1);

  // Recovery revokes sessions and disables MCP tokens and OAuth grants atomically.
  await authRepo.createMcpToken({ userId: owner.id, name: 'CLI', tokenHash: 'mcp-h1', tokenPrefix: 'mcp_1', scopes: 'mcp:read', now });
  assert.equal((await authRepo.findUserByMcpTokenHash('mcp-h1')).mcp.scopes, 'mcp:read');
  await authRepo.createOAuthClient({
    clientId: 'pg-cli', clientName: 'Claude', redirectUris: ['https://claude.ai/cb'],
    grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'],
    tokenEndpointAuthMethod: 'none', scope: 'mcp:read mcp:write', now,
  });
  await authRepo.createOAuthToken({
    id: randomUUID(), grantId: 'pg-grant-1', userId: owner.id, clientId: 'pg-cli', clientName: 'Claude',
    accessTokenHash: 'pg-at-1', refreshTokenHash: 'pg-rt-1', scope: 'mcp:read mcp:write', resource: 'https://monos.test/mcp',
    accessExpiresAt: now + 3_600_000, refreshExpiresAt: now + 86_400_000, now,
  });
  assert.equal((await authRepo.findOAuthAccessToken({ tokenHash: 'pg-at-1', now })).token.grantId, 'pg-grant-1');
  await authRepo.createCode({ purpose: 'recovery', email: owner.email, userId: owner.id, codeHash: 'r1', expiresAt: now + 60_000 });
  const resetUser = await authRepo.resetPasswordAndRevokeAccess({ codeHash: 'r1', passwordHash: 'h-new', now: now + 1000 });
  assert.equal(resetUser.passwordHash, 'h-new');
  assert.equal(await authRepo.findSession({ tokenHash: 'sess-1', now: now + 1000 }), null);
  assert.equal((await authRepo.findUserByMcpTokenHash('mcp-h1')).mcp.enabled, false);
  assert.equal(await authRepo.findOAuthAccessToken({ tokenHash: 'pg-at-1', now: now + 1000 }), null);

  // Vault ensure + note insert + CAS race.
  const [v1, v2] = await Promise.all([
    vaultRepo.ensureVault({ userId: owner.id, vaultId: randomUUID() }),
    vaultRepo.ensureVault({ userId: owner.id, vaultId: randomUUID() }),
  ]);
  assert.equal(v1.id, v2.id);

  const noteId = randomUUID();
  const inserted = await vaultRepo.insertNote({ vaultId: v1.id, noteId, path: 'Projects/План.md', currentVersion: 'ver-1', now });
  assert.equal(inserted.status, 'created');
  const dup = await vaultRepo.insertNote({ vaultId: v1.id, noteId: randomUUID(), path: 'Projects/План.md', currentVersion: 'ver-x', now });
  assert.equal(dup.status, 'exists');
  assert.equal(dup.note.id, noteId);

  const [casA, casB] = await Promise.all([
    vaultRepo.compareAndSwapNote({ vaultId: v1.id, noteId, baseVersion: 'ver-1', nextVersion: 'ver-2a', now: now + 10 }),
    vaultRepo.compareAndSwapNote({ vaultId: v1.id, noteId, baseVersion: 'ver-1', nextVersion: 'ver-2b', now: now + 10 }),
  ]);
  assert.deepEqual([casA.status, casB.status].sort(), ['conflict', 'updated']);
  const winner = casA.status === 'updated' ? casA.note : casB.note;

  // Cyrillic pg_trgm search for both notes and OCR attachment text.
  const entry = extractNoteIndexEntry(winner, '---\ntitle: Квартальный план\ntags: [работа]\n---\n\nПодготовить архитектуру репликации и миграции.\n');
  await vaultRepo.upsertNoteIndex({ vaultId: v1.id, entry });
  const ftsHits = await vaultRepo.searchFtsNoteIds({ vaultId: v1.id, terms: ['реплик'] });
  assert.deepEqual(ftsHits, [noteId]);
  const escapedHits = await vaultRepo.searchFtsNoteIds({ vaultId: v1.id, terms: ['100%'] });
  assert.deepEqual(escapedHits, []);

  await vaultRepo.upsertAttachmentText({ vaultId: v1.id, blobId: 'sha256-abc', text: 'Договор аренды №42 от января', status: 'ok', now });
  const ocrHits = await vaultRepo.searchAttachmentFts({ vaultId: v1.id, terms: ['аренд'] });
  assert.equal(ocrHits.length, 1);
  assert.equal(ocrHits[0].blobId, 'sha256-abc');
  assert.equal((await vaultRepo.listAttachmentTextStats(v1.id)).indexedCount, 1);

  // Shares, comments, notifications, custom domain.
  const fShare = await vaultRepo.upsertFolderShare({
    id: randomUUID(), ownerVaultId: v1.id, ownerUserId: owner.id, ownerEmail: owner.email,
    folderPath: 'Projects', targetUserId: verified.id, targetEmail: verified.email, permission: 'comment', now,
  });
  assert.equal((await vaultRepo.listFolderSharesCoveringPath({ ownerVaultId: v1.id, notePath: 'Projects/План.md' }))[0].id, fShare.id);
  const c1 = await vaultRepo.createNoteComment({
    id: randomUUID(), vaultId: v1.id, noteId, authorUserId: verified.id, authorEmail: verified.email, body: 'Looks solid', now,
  });
  assert.equal(await vaultRepo.countOpenNoteComments({ vaultId: v1.id, noteId }), 1);
  await vaultRepo.updateNoteComment({ vaultId: v1.id, commentId: c1.id, resolvedAt: now + 5, resolvedBy: owner.email, now: now + 5 });
  assert.equal(await vaultRepo.countOpenNoteComments({ vaultId: v1.id, noteId }), 0);

  const pub = await vaultRepo.upsertFolderPublicShare({
    token: 'tok_' + randomUUID().replace(/-/g, ''), vaultId: v1.id, folderPath: 'Projects', title: 'Docs', now, lang: 'ru', customDomain: 'docs.monos.test',
  });
  const pubUpdated = await vaultRepo.upsertFolderPublicShare({
    token: 'ignored_new_token_123456', vaultId: v1.id, folderPath: 'Projects', title: 'Docs V2', now: now + 10, lang: 'en', customDomain: 'docs.monos.test',
  });
  assert.equal(pubUpdated.token, pub.token);
  assert.equal((await vaultRepo.findFolderPublicShareByDomain('DOCS.MONOS.TEST')).title, 'Docs V2');

  const n1 = await vaultRepo.createNotification({ id: randomUUID(), userId: owner.id, kind: 'mention', actorEmail: verified.email, noteId, now });
  assert.equal(await vaultRepo.countUnreadNotifications(owner.id), 1);
  await vaultRepo.markNotificationRead({ userId: owner.id, notificationId: n1.id, now: now + 1 });
  assert.equal(await vaultRepo.countUnreadNotifications(owner.id), 0);

  // Trash & restore + referenced versions/blobs check.
  const trashed = await vaultRepo.trashNote({ vaultId: v1.id, noteId, now: now + 20 });
  assert.equal(trashed.originalPath, 'Projects/План.md');
  assert.equal(await vaultRepo.findNote({ vaultId: v1.id, noteId }), null);
  const refs = await vaultRepo.listReferencedVersionsAndBlobs();
  assert.equal(refs.isVersionReferenced({ vaultId: v1.id, noteId, version: winner.currentVersion }), true);
  const restored = await vaultRepo.restoreTrashedNote({ vaultId: v1.id, noteId, targetPath: 'Projects/План.md', now: now + 30 });
  assert.equal(restored.status, 'restored');

  // Auth / OAuth GC prunes expired sessions, stale codes, revoked tokens, and unreferenced clients.
  await authRepo.createOAuthClient({
    clientId: 'pg-stale-cli', clientName: 'Stale', redirectUris: ['https://stale.example/cb'],
    grantTypes: ['authorization_code'], responseTypes: ['code'],
    tokenEndpointAuthMethod: 'none', scope: 'mcp:read', now,
  });
  await authRepo.createOAuthClient({
    clientId: 'pg-active-cli', clientName: 'Active', redirectUris: ['https://active.example/cb'],
    grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'],
    tokenEndpointAuthMethod: 'none', scope: 'mcp:read', now,
  });
  await authRepo.createOAuthToken({
    id: randomUUID(), grantId: 'pg-grant-active', userId: owner.id, clientId: 'pg-active-cli', clientName: 'Active',
    accessTokenHash: 'pg-at-active', refreshTokenHash: 'pg-rt-active', scope: 'mcp:read', resource: 'https://monos.test/mcp',
    accessExpiresAt: now + 60 * 24 * 60 * 60 * 1000, refreshExpiresAt: now + 90 * 24 * 60 * 60 * 1000, now,
  });
  const pruned = await authRepo.pruneExpiredAuthRecords({ now: now + 35 * 24 * 60 * 60 * 1000 });
  assert.ok(pruned.removedCodes >= 1);
  assert.ok(pruned.removedOAuthTokens >= 1);
  assert.equal(pruned.removedOAuthClients, 2); // pg-cli (token pruned) + pg-stale-cli (unreferenced)
  assert.equal(await authRepo.findOAuthClient('pg-stale-cli'), null);
  assert.ok(await authRepo.findOAuthClient('pg-active-cli'));

  // Consolidated session+user lookup, touchSession minIntervalMs, and countNotes.
  await authRepo.createSession({ userId: owner.id, tokenHash: 'sess-join', expiresAt: now + 86_400_000, createdAt: now, lastSeenAt: now, userAgent: 'JoinTest' });
  const joined = await authRepo.findActiveSessionWithUser({ tokenHash: 'sess-join', now });
  assert.equal(joined.user.id, owner.id);
  assert.equal(joined.disabled, false);
  assert.equal(joined.session.tokenHash, 'sess-join');
  assert.equal(await authRepo.findActiveSessionWithUser({ tokenHash: 'sess-join', now: now + 90_000_000 }), null);
  await authRepo.touchSession({ tokenHash: 'sess-join', now: now + 1000, minIntervalMs: 300_000 });
  assert.equal((await authRepo.getSessionMeta('sess-join')).lastSeenAt, now);
  await authRepo.touchSession({ tokenHash: 'sess-join', now: now + 400_000, minIntervalMs: 300_000 });
  assert.equal((await authRepo.getSessionMeta('sess-join')).lastSeenAt, now + 400_000);

  // SQL-pushed queryIndexedNotes, task candidates, due reminders, tag stats, properties check, and KV batch.
  const rootNoteId = randomUUID();
  const rootIns = await vaultRepo.insertNote({ vaultId: v1.id, noteId: rootNoteId, path: 'Root.md', currentVersion: 'rv-1', now: now + 50 });
  const taskNoteId = randomUUID();
  const taskIns = await vaultRepo.insertNote({ vaultId: v1.id, noteId: taskNoteId, path: 'Projects/Tasks.md', currentVersion: 'tv-1', now: now + 60 });
  await vaultRepo.upsertNoteIndex({
    vaultId: v1.id,
    entry: extractNoteIndexEntry(rootIns.note, '---\ntitle: Альфа\ntags: [работа, идеи]\nstatus: active\n---\n\nТекст корня.\n'),
  });
  await vaultRepo.upsertNoteIndex({
    vaultId: v1.id,
    entry: extractNoteIndexEntry(taskIns.note, '---\ntitle: Бета\ntags: [работа]\ndue: 2026-10-01\ntodo: true\n---\n\n- [ ] Сделать индекс\n'),
  });
  await vaultRepo.upsertNoteIndex({
    vaultId: v1.id,
    entry: extractNoteIndexEntry(restored.note, '---\ntitle: Квартальный план\ntags: [работа]\n---\n\nПодготовить архитектуру репликации.\n'),
  });

  assert.equal(await vaultRepo.countNotes({ vaultId: v1.id }), 3);
  const directRoot = await vaultRepo.queryIndexedNotes({ vaultId: v1.id, folder: '', direct: true, sort: 'recent', limit: 10, offset: 0 });
  assert.deepEqual(directRoot.notes.map((n) => n.id), [rootNoteId]);
  assert.equal(directRoot.total, 1);

  const directProj = await vaultRepo.queryIndexedNotes({ vaultId: v1.id, folder: 'Projects', direct: true, tag: 'РАБОТА', sort: 'title', limit: 10, offset: 0 });
  assert.equal(directProj.total, 2);
  assert.deepEqual(directProj.notes.map((n) => n.id), [taskNoteId, noteId]);

  const beyondEnd = await vaultRepo.queryIndexedNotes({ vaultId: v1.id, folder: 'Projects', direct: true, sort: 'recent', limit: 10, offset: 50 });
  assert.equal(beyondEnd.notes.length, 0);
  assert.equal(beyondEnd.total, 2);

  const listedMeta = await vaultRepo.listIndexedNotes({ vaultId: v1.id });
  assert.equal(listedMeta.length, 3);
  assert.equal('bodyText' in listedMeta[0], false);

  const taskCands = await vaultRepo.listTaskCandidateNotes({ vaultId: v1.id });
  assert.deepEqual(taskCands.map((n) => n.id), [taskNoteId]);

  const duePending = await vaultRepo.listDueNotesForReminders({ vaultId: v1.id });
  assert.deepEqual(duePending.map((n) => n.id), [taskNoteId]);
  await vaultRepo.markReminderSent({ vaultId: v1.id, noteId: taskNoteId, dueValue: '2026-10-01', now: now + 70 });
  assert.equal((await vaultRepo.listDueNotesForReminders({ vaultId: v1.id })).length, 0);

  const tagStats = await vaultRepo.getTagStatsAggregated({ vaultId: v1.id });
  assert.deepEqual(tagStats, [{ tag: 'работа', count: 3 }, { tag: 'идеи', count: 1 }]);
  assert.equal(await vaultRepo.hasAnyCustomProperties({ vaultId: v1.id }), true);

  await vaultRepo.setPreferences({ vaultId: v1.id, data: { theme: 'washi' } });
  await vaultRepo.setSavedSearches({ vaultId: v1.id, data: [{ id: 's1', name: 'Work', query: 'tag:работа' }] });
  const kvBatch = await vaultRepo.getVaultKvBatch({ vaultId: v1.id, keys: ['preferences', 'templates', 'savedSearches'] });
  assert.equal(kvBatch.preferences.theme, 'washi');
  assert.equal(kvBatch.savedSearches.length, 1);

  // Batch attachment trash & SQL-filtered folder share cover.
  await vaultRepo.insertAttachment({
    vaultId: v1.id,
    attachment: { id: randomUUID(), path: '_attachments/a.png', name: 'a.png', blobId: 'b1', size: 10, mime: 'image/png', modified: now },
  });
  await vaultRepo.insertAttachment({
    vaultId: v1.id,
    attachment: { id: randomUUID(), path: '_attachments/b.png', name: 'b.png', blobId: 'b2', size: 20, mime: 'image/png', modified: now },
  });
  const trashedAtts = await vaultRepo.trashAttachments({ vaultId: v1.id, paths: ['_attachments/a.png', '_attachments/b.png'], batchId: 'batch-1', now: now + 80 });
  assert.equal(trashedAtts.length, 2);
  assert.equal((await vaultRepo.listAttachments({ vaultId: v1.id })).length, 0);

  // Verify migration 0003 indexes exist and redundant indexes were dropped.
  const idxRows = (await client.pool.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)).rows;
  const idxNames = new Set(idxRows.map((r) => r.indexname));
  assert.equal(idxNames.has('idx_attachments_vault'), false);
  assert.equal(idxNames.has('idx_folder_public_shares_vault'), false);
  for (const expectedIdx of [
    'idx_attachments_vault_blob',
    'idx_attachments_vault_updated',
    'idx_folder_public_shares_vault_created',
    'idx_notes_vault_last_opened',
    'idx_notes_vault_created',
    'idx_notes_vault_path_pattern',
    'idx_note_index_vault_path_pattern',
    'idx_note_index_vault_category',
    'idx_note_index_vault_favorite',
    'idx_note_index_vault_pinned',
    'idx_note_index_vault_due',
    'idx_note_index_vault_tasks',
    'idx_notifications_user_unread',
    'idx_note_comments_open',
    'idx_note_comments_parent',
    'idx_attachment_text_vault_ok',
    'idx_sessions_expires',
    'idx_codes_expires',
    'idx_codes_active_invites',
    'idx_oauth_codes_expires',
    'idx_oauth_tokens_refresh_expires',
    'idx_user_passkeys_user',
    'idx_auth_challenges_expires',
    'idx_note_embeddings_vault',
  ]) {
    assert.equal(idxNames.has(expectedIdx), true, `missing index ${expectedIdx}`);
  }

  // Migration 0004: TOTP, auth challenges, passkeys, E2EE keyring, and note embeddings.
  assert.equal(await authRepo.setUserTotp({ userId: owner.id, secret: 'GEZDGNBVGY3TQOJQ', enabledAt: now, recoveryCodesJson: JSON.stringify(['hash1']) }), true);
  assert.equal((await authRepo.getUserTotp(owner.id)).secret, 'GEZDGNBVGY3TQOJQ');
  await authRepo.createAuthChallenge({ tokenHash: 'ch-1', kind: 'mfa_login', userId: owner.id, payloadJson: '{}', expiresAt: now + 60_000, now });
  assert.equal((await authRepo.consumeAuthChallenge({ tokenHash: 'ch-1', kind: 'mfa_login', now })).userId, owner.id);
  assert.equal(await authRepo.consumeAuthChallenge({ tokenHash: 'ch-1', kind: 'mfa_login', now }), null);
  const ledger = { tokenHash: 'ch-2', kind: 'totp_used', userId: owner.id, payloadJson: '{"a":1}', expiresAt: now + 60_000, now };
  assert.ok(await authRepo.createAuthChallenge(ledger));
  assert.equal(await authRepo.createAuthChallenge(ledger), null);
  const attempt = () => authRepo.attemptAuthChallenge({ tokenHash: 'ch-2', kind: 'totp_used', now, maxAttempts: 2 });
  assert.equal((await attempt()).userId, owner.id);
  assert.deepEqual(JSON.parse((await attempt()).payloadJson), { a: 1, attempts: 2 });
  assert.equal(await attempt(), null);
  const spend = () => authRepo.updateUserRecoveryCodes({ userId: owner.id, recoveryCodesJson: '[]', expectedJson: JSON.stringify(['hash1']) });
  assert.equal(await spend(), true);
  assert.equal(await spend(), false);
  const pk = await authRepo.createPasskey({
    userId: owner.id,
    credentialId: 'cred-pg-1',
    publicKeySpki: 'AAAA',
    algorithm: -7,
    signCount: 0,
    name: 'Phone',
    transports: ['internal'],
    createdAt: now,
  });
  assert.equal((await authRepo.listPasskeysForUser(owner.id)).length, 1);
  assert.equal((await authRepo.findPasskeyByCredentialId('cred-pg-1')).id, pk.id);
  await authRepo.updatePasskeyUsage({ id: pk.id, signCount: 3, lastUsedAt: now + 5000 });
  assert.equal((await authRepo.findPasskeyByCredentialId('cred-pg-1')).signCount, 3);
  assert.equal(await authRepo.deletePasskeyForUser({ userId: owner.id, id: pk.id }), true);

  await vaultRepo.setE2eeKeyring({
    userId: owner.id,
    version: 1,
    wrappedByPassphraseJson: JSON.stringify({ data: 'x' }),
    wrappedByRecoveryJson: JSON.stringify({ data: 'y' }),
    recoveryHint: 'desk',
    now,
  });
  assert.equal((await vaultRepo.getE2eeKeyring({ userId: owner.id })).recoveryHint, 'desk');

  await vaultRepo.upsertNoteEmbedding({
    vaultId: v1.id,
    noteId: 'emb-note-1',
    indexedVersion: 'ver-1',
    model: 'local-v1',
    dims: 4,
    vectorJson: JSON.stringify([0.5, 0.5, 0.5, 0.5]),
    now,
  });
  assert.equal((await vaultRepo.listNoteEmbeddings({ vaultId: v1.id })).length, 1);
  await vaultRepo.deleteNoteEmbedding({ vaultId: v1.id, noteId: 'emb-note-1' });
  assert.equal((await vaultRepo.listNoteEmbeddings({ vaultId: v1.id })).length, 0);
});
