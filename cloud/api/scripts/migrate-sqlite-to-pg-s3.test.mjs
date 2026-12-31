import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openCloudDatabase } from '../src/adapters/sqlite-db.js';
import { createFsNoteObjectStore } from '../src/adapters/fs-note-object-store.js';
import { createPostgresClient } from '../src/db/client.js';
import { createDrizzleVaultRepository } from '../src/db/repositories/vault-repository.js';
import { migrateSqliteToPgS3 } from './migrate-sqlite-to-pg-s3.mjs';

const PG_URL = process.env.TEST_DATABASE_URL || '';
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT || '';
const S3_KEY = process.env.TEST_S3_ACCESS_KEY_ID || 'monos';
const S3_SECRET = process.env.TEST_S3_SECRET_ACCESS_KEY || 'monos-secret';

test('migrateSqliteToPgS3 migrates all 27 tables + S3 objects idempotently with FTS hydration and sequence reset', { skip: !PG_URL || !S3_ENDPOINT }, async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-migrate-test-'));
  const sqlitePath = path.join(tmpDir, 'monos-cloud.sqlite');
  const objectsDir = path.join(tmpDir, 'objects');
  const pgClient = createPostgresClient({ connectionString: PG_URL, max: 4 });
  const bucket = `monos-migrate-${Date.now()}`;

  t.after(async () => {
    await pgClient.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await pgClient.migrate();
  await pgClient.pool.query(`
    TRUNCATE TABLE
      users, codes, sessions, mcp_tokens, mcp_api_tokens, mcp_audit_log,
      vaults, notes, note_versions, trashed_notes, folders, folder_configs,
      attachments, attachment_trash, note_index, vault_kv, app_kv,
      push_subscriptions, sent_reminders, note_shares, folder_shares,
      inbound_email_tokens, attachment_text, note_comments,
      folder_public_shares, notifications, note_user_shares
    RESTART IDENTITY CASCADE
  `);

  // Seed legacy SQLite + filesystem object store.
  const opened = openCloudDatabase(sqlitePath);
  const fsStore = createFsNoteObjectStore({ rootDir: objectsDir });
  const now = Date.now();
  const userId = 'u-owner-1';
  const vaultId = 'v-owner-1';
  const noteId = '11111111-1111-4111-8111-111111111111';
  const blobId = 'blob-abc-123';
  const noteBody = '---\ntitle: Migrated Note\ntags: [migration]\n---\n\nUniqueSearchNeedle inside body text';
  const blobBytes = Buffer.from('hello-blob-bytes');

  opened.db.prepare('INSERT INTO users (id, email, password_hash, role, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, 'owner@example.com', 'hash', 'owner', now, now);
  opened.db.prepare('INSERT INTO vaults (id, user_id) VALUES (?, ?)').run(vaultId, userId);
  opened.db.prepare('INSERT INTO sessions (token_hash, id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('th-1', 'sess-1', userId, now + 60000, now);
  opened.db.prepare('INSERT INTO notes (id, vault_id, path, current_version, created_at, updated_at, color) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(noteId, vaultId, 'Work/Migrated.md', 'v1', now, now, '#fabd2f');
  opened.db.prepare('INSERT INTO note_versions (seq, vault_id, note_id, version, created_at, summary) VALUES (?, ?, ?, ?, ?, ?)')
    .run(7, vaultId, noteId, 'v1', now, 'Initial version');
  opened.db.prepare('INSERT INTO folders (vault_id, path) VALUES (?, ?)').run(vaultId, 'Work');
  opened.db.prepare('INSERT INTO folder_configs (vault_id, path, icon, color) VALUES (?, ?, ?, ?)')
    .run(vaultId, 'Work', 'folder', '#8ec07c');
  opened.db.prepare('INSERT INTO attachments (id, vault_id, path, name, blob_id, size, mime, created_at, updated_at, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('att-1', vaultId, 'Work/_attachments/hello.txt', 'hello.txt', blobId, blobBytes.length, 'text/plain', now, now, '{}');
  opened.db.prepare('INSERT INTO attachment_text (vault_id, blob_id, extracted_text, status, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(vaultId, blobId, 'OCR text needle', 'ok', now);
  opened.db.prepare('INSERT INTO note_index (note_id, vault_id, path, title, category, tags_json, props_json, pinned, favorite, locked, excerpt, links_json, attachment_refs_json, indexed_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(noteId, vaultId, 'Work/Migrated.md', 'Migrated Note', 'Work', '["migration"]', '[]', 1, 1, 0, 'UniqueSearchNeedle', '[]', '[]', 'v1');
  opened.db.prepare('INSERT INTO notes_fts (note_id, vault_id, path, title, tags, body) VALUES (?, ?, ?, ?, ?, ?)')
    .run(noteId, vaultId, 'Work/Migrated.md', 'Migrated Note', 'migration', 'UniqueSearchNeedle inside body text');
  opened.db.prepare('INSERT INTO vault_kv (vault_id, key, value_json) VALUES (?, ?, ?)').run(vaultId, 'prefs', '{"theme":"washi"}');
  opened.db.prepare('INSERT INTO app_kv (key, value_json) VALUES (?, ?)').run('custom_app_setting', '"ok"');
  opened.db.prepare('INSERT INTO note_comments (id, vault_id, note_id, author_user_id, author_email, quote, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('cmt-1', vaultId, noteId, userId, 'owner@example.com', 'needle', 'looks good', now, now);
  opened.db.prepare('INSERT INTO notifications (id, user_id, kind, actor_email, note_id, note_title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('ntf-1', userId, 'mention', 'yan@example.com', noteId, 'Migrated Note', now);
  opened.db.prepare('INSERT INTO folder_public_shares (token, vault_id, folder_path, title, allow_copy, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('pub-1', vaultId, 'Work', 'Public Work', 1, now);
  opened.close();

  fsStore.putVersion({ vaultId, noteId, version: 'v1', content: noteBody });
  fsStore.putBlob({ vaultId, blobId, data: blobBytes });

  const s3Config = {
    endpoint: S3_ENDPOINT,
    region: 'us-east-1',
    bucket,
    accessKeyId: S3_KEY,
    secretAccessKey: S3_SECRET,
    forcePathStyle: true,
  };

  // First run.
  const first = await migrateSqliteToPgS3({ sqlitePath, objectsDir, databaseUrl: PG_URL, s3Config });
  assert.equal(first.ok, true);
  assert.equal(first.tables.users.postgres, 1);
  assert.equal(first.tables.notes.postgres, 1);
  assert.equal(first.tables.note_versions.postgres, 1);
  assert.equal(first.tables.attachments.postgres, 1);
  assert.equal(first.tables.note_index.postgres, 1);
  assert.equal(first.objects.versionsVerified, 1);
  assert.equal(first.objects.blobsVerified, 1);

  // Verify FTS search works on migrated Postgres body_text.
  const vaultRepo = createDrizzleVaultRepository(pgClient);
  const hits = await vaultRepo.searchFtsNoteIds({ vaultId, terms: ['UniqueSearchNeedle'] });
  assert.ok(hits.includes(noteId));

  // Verify note_versions serial sequence was advanced past seq=7.
  const inserted = await pgClient.pool.query(
    "INSERT INTO note_versions (vault_id, note_id, version, created_at, summary) VALUES ($1, $2, 'v2', $3, 'After migration') RETURNING seq",
    [vaultId, noteId, now + 1000],
  );
  assert.ok(Number(inserted.rows[0].seq) > 7);

  // Second run must be completely idempotent.
  const second = await migrateSqliteToPgS3({ sqlitePath, objectsDir, databaseUrl: PG_URL, s3Config });
  assert.equal(second.ok, true);
  assert.equal(second.tables.note_versions.postgres, 2);
  assert.equal(second.objects.versionsVerified, 1);
  assert.equal(second.objects.blobsVerified, 1);
});
