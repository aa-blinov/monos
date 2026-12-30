import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  verified_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_single_owner ON users(role) WHERE role = 'owner';

CREATE TABLE IF NOT EXISTS codes (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  email TEXT NOT NULL,
  user_id TEXT,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_codes_purpose_hash ON codes(purpose, code_hash);
CREATE INDEX IF NOT EXISTS idx_codes_user_purpose ON codes(user_id, purpose);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  user_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  token_hash TEXT UNIQUE,
  token_prefix TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_tokens_hash ON mcp_tokens(token_hash) WHERE token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vaults (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  path TEXT NOT NULL,
  current_version TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  color TEXT,
  last_opened INTEGER,
  UNIQUE(vault_id, path)
);
CREATE INDEX IF NOT EXISTS idx_notes_vault_updated ON notes(vault_id, updated_at DESC, id ASC);

CREATE TABLE IF NOT EXISTS note_versions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  vault_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  version TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_note_versions_lookup ON note_versions(vault_id, note_id, seq DESC);

CREATE TABLE IF NOT EXISTS trashed_notes (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  original_path TEXT NOT NULL,
  current_version TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER NOT NULL,
  color TEXT,
  last_opened INTEGER
);
CREATE INDEX IF NOT EXISTS idx_trashed_notes_vault ON trashed_notes(vault_id, deleted_at DESC, id ASC);

CREATE TABLE IF NOT EXISTS folders (
  vault_id TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY(vault_id, path)
);

CREATE TABLE IF NOT EXISTS folder_configs (
  vault_id TEXT NOT NULL,
  path TEXT NOT NULL,
  icon TEXT,
  color TEXT,
  PRIMARY KEY(vault_id, path)
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  blob_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(vault_id, path)
);
CREATE INDEX IF NOT EXISTS idx_attachments_vault ON attachments(vault_id, path);

CREATE TABLE IF NOT EXISTS attachment_trash (
  vault_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  items_json TEXT NOT NULL,
  PRIMARY KEY(vault_id, batch_id)
);
CREATE INDEX IF NOT EXISTS idx_attachment_trash_vault ON attachment_trash(vault_id, deleted_at DESC);

CREATE TABLE IF NOT EXISTS vault_kv (
  vault_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  PRIMARY KEY(vault_id, key)
);
`;

export function plainRow(row) {
  return row ? { ...row } : null;
}

export function bindValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

export function openCloudDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);

  let closed = false;
  let txDepth = 0;

  function runInTransaction(fn) {
    if (txDepth > 0) {
      txDepth += 1;
      try {
        return fn();
      } finally {
        txDepth -= 1;
      }
    }
    txDepth = 1;
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error when SQLite already aborted the transaction
      }
      throw err;
    } finally {
      txDepth = 0;
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return { db, runInTransaction, close, isClosed: () => closed };
}
