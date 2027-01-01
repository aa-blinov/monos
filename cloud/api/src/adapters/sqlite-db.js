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

CREATE TABLE IF NOT EXISTS mcp_api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  token_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT 'mcp:read mcp:write mcp:admin',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mcp_api_tokens_user ON mcp_api_tokens(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_secret_hash TEXT,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  grant_types_json TEXT NOT NULL,
  response_types_json TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL,
  scope TEXT NOT NULL,
  client_uri TEXT,
  logo_uri TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_user ON oauth_codes(user_id);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  access_token_hash TEXT UNIQUE NOT NULL,
  refresh_token_hash TEXT UNIQUE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  access_expires_at INTEGER NOT NULL,
  refresh_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  rotated_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user ON oauth_tokens(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_grant ON oauth_tokens(grant_id);

CREATE TABLE IF NOT EXISTS mcp_audit_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_id TEXT,
  token_name TEXT,
  method TEXT NOT NULL,
  tool_name TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_user_created ON mcp_audit_log(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS note_index (
  note_id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  props_json TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  favorite INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0,
  date TEXT,
  excerpt TEXT NOT NULL,
  links_json TEXT NOT NULL,
  attachment_refs_json TEXT NOT NULL,
  indexed_version TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_note_index_vault ON note_index(vault_id);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  note_id UNINDEXED,
  vault_id UNINDEXED,
  path,
  title,
  tags,
  body,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS vault_kv (
  vault_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  PRIMARY KEY(vault_id, key)
);

CREATE TABLE IF NOT EXISTS app_kv (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS sent_reminders (
  vault_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  due_value TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY(vault_id, note_id, due_value)
);

CREATE TABLE IF NOT EXISTS note_shares (
  token TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  note_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  password_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_note_shares_vault ON note_shares(vault_id);

CREATE TABLE IF NOT EXISTS folder_shares (
  id TEXT PRIMARY KEY,
  owner_vault_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  target_email TEXT NOT NULL,
  permission TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(owner_vault_id, folder_path, target_user_id)
);
CREATE INDEX IF NOT EXISTS idx_folder_shares_owner ON folder_shares(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_folder_shares_target ON folder_shares(target_user_id);

CREATE TABLE IF NOT EXISTS inbound_email_tokens (
  user_id TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  token_prefix TEXT NOT NULL,
  folder TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS attachment_text (
  vault_id TEXT NOT NULL,
  blob_id TEXT NOT NULL,
  extracted_text TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(vault_id, blob_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS attachments_fts USING fts5(
  blob_id UNINDEXED,
  vault_id UNINDEXED,
  text,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS note_comments (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  parent_id TEXT,
  author_user_id TEXT NOT NULL,
  author_email TEXT NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_note_comments_note ON note_comments(vault_id, note_id, created_at ASC);

CREATE TABLE IF NOT EXISTS folder_public_shares (
  token TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  allow_copy INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  password_hash TEXT,
  lang TEXT NOT NULL DEFAULT 'ru',
  custom_domain TEXT,
  UNIQUE(vault_id, folder_path)
);
CREATE INDEX IF NOT EXISTS idx_folder_public_shares_vault ON folder_public_shares(vault_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor_email TEXT NOT NULL DEFAULT '',
  note_id TEXT,
  note_title TEXT NOT NULL DEFAULT '',
  share_id TEXT,
  note_share_id TEXT,
  folder_path TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC, id ASC);

CREATE TABLE IF NOT EXISTS note_user_shares (
  id TEXT PRIMARY KEY,
  owner_vault_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  note_id TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  target_email TEXT NOT NULL,
  permission TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(owner_vault_id, note_id, target_user_id)
);
CREATE INDEX IF NOT EXISTS idx_note_user_shares_owner ON note_user_shares(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_note_user_shares_target ON note_user_shares(target_user_id);
CREATE INDEX IF NOT EXISTS idx_note_user_shares_note ON note_user_shares(owner_vault_id, note_id);
`;

export function bindValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

export function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function runMigrations(db) {
  ensureColumn(db, 'users', 'created_at', 'INTEGER');
  ensureColumn(db, 'users', 'disabled_at', 'INTEGER');
  ensureColumn(db, 'codes', 'created_at', 'INTEGER');
  ensureColumn(db, 'sessions', 'id', 'TEXT');
  ensureColumn(db, 'sessions', 'created_at', 'INTEGER');
  ensureColumn(db, 'sessions', 'last_seen_at', 'INTEGER');
  ensureColumn(db, 'sessions', 'user_agent', 'TEXT');
  ensureColumn(db, 'note_index', 'due', 'TEXT');
  ensureColumn(db, 'note_index', 'todo', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'note_index', 'todo_completed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'note_index', 'tasks_open', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'note_index', 'tasks_done', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'note_index', 'source_url', 'TEXT');
  ensureColumn(db, 'folder_public_shares', 'lang', "TEXT NOT NULL DEFAULT 'ru'");
  ensureColumn(db, 'folder_public_shares', 'custom_domain', 'TEXT');
  ensureColumn(db, 'note_shares', 'lang', "TEXT NOT NULL DEFAULT 'ru'");
  ensureColumn(db, 'mcp_api_tokens', 'scopes', "TEXT NOT NULL DEFAULT 'mcp:read mcp:write mcp:admin'");

  db.exec(`
    UPDATE sessions SET id = lower(hex(randomblob(16))) WHERE id IS NULL OR id = '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_folder_public_shares_domain ON folder_public_shares(custom_domain) WHERE custom_domain IS NOT NULL;
  `);

  // Seamlessly migrate any legacy single MCP token into mcp_api_tokens.
  const legacyRows = db.prepare('SELECT user_id, enabled, token_hash, token_prefix, created_at, updated_at FROM mcp_tokens WHERE token_hash IS NOT NULL').all();
  const stmtHasHash = db.prepare('SELECT 1 FROM mcp_api_tokens WHERE token_hash = ? LIMIT 1');
  const stmtInsertMigrated = db.prepare(`
    INSERT INTO mcp_api_tokens (id, user_id, name, token_hash, token_prefix, enabled, created_at, last_used_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
  `);
  for (const row of legacyRows) {
    if (!stmtHasHash.get(row.token_hash)) {
      const id = db.prepare('SELECT lower(hex(randomblob(16))) AS id').get().id;
      stmtInsertMigrated.run(id, row.user_id, 'Default', row.token_hash, row.token_prefix || 'mcp_', row.enabled ? 1 : 0, row.created_at || Date.now());
    }
  }

  // Force one-time reindex so pre-existing notes populate due/todo/tasks/source_url columns.
  const idxVerRow = db.prepare("SELECT value_json FROM app_kv WHERE key = 'note_index_schema_version'").get();
  let idxVer = 0;
  try { idxVer = Number(JSON.parse(idxVerRow?.value_json || '0')) || 0; } catch { idxVer = 0; }
  if (idxVer < 2) {
    db.exec("UPDATE note_index SET indexed_version = ''");
    db.prepare("INSERT INTO app_kv (key, value_json) VALUES ('note_index_schema_version', '2') ON CONFLICT(key) DO UPDATE SET value_json = '2'").run();
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS e2ee_keyrings (
      user_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 1,
      wrapped_by_passphrase_json TEXT NOT NULL,
      wrapped_by_recovery_json TEXT NOT NULL,
      recovery_hint TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS note_embeddings (
      note_id TEXT PRIMARY KEY,
      vault_id TEXT NOT NULL,
      indexed_version TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT 'local-v1',
      dims INTEGER NOT NULL DEFAULT 128,
      vector_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_note_embeddings_vault ON note_embeddings(vault_id);
  `);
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
  runMigrations(db);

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
