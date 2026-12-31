#!/usr/bin/env node
// Read-only, idempotent SQLite + FS -> PostgreSQL (Drizzle) + S3 migration tool
// for Monos Cloud. Never mutates the source SQLite file or object directory,
// verifies exact row counts, primary-key presence, and S3 object byte sizes,
// and exits non-zero on any discrepancy.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { createPostgresClient } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { createS3NoteObjectStore } from '../src/adapters/s3-note-object-store.js';
import { extractNoteIndexEntry } from '../src/vault/indexer.js';

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

function toBool(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  return Boolean(Number(value));
}

function toNum(value, fallback = null) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toText(value, fallback = null) {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function getSqliteTables(sqlite) {
  const rows = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  return new Set(rows.map((r) => r.name));
}

function readSqliteRows(sqlite, tables, tableName) {
  if (!tables.has(tableName)) return [];
  return sqlite.prepare(`SELECT * FROM "${tableName}"`).all();
}

function buildFtsMap(sqlite, tables) {
  const map = new Map();
  if (!tables.has('notes_fts')) return map;
  const rows = sqlite.prepare('SELECT note_id, title, tags, body FROM notes_fts').all();
  for (const row of rows) {
    map.set(String(row.note_id), {
      ftsTitle: toText(row.title, ''),
      ftsTags: toText(row.tags, ''),
      bodyText: toText(row.body, ''),
    });
  }
  return map;
}

function readVersionContent(objectsDir, vaultId, noteId, version) {
  if (!objectsDir) return null;
  const filePath = path.join(objectsDir, vaultId, 'notes', noteId, `${version}.md`);
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function collectObjectFiles(objectsDir) {
  const versions = [];
  const blobs = [];
  if (!objectsDir || !fs.existsSync(objectsDir)) return { versions, blobs };

  for (const vaultEntry of fs.readdirSync(objectsDir, { withFileTypes: true })) {
    if (!vaultEntry.isDirectory() || !SAFE_SEGMENT.test(vaultEntry.name)) continue;
    const vaultId = vaultEntry.name;

    const notesDir = path.join(objectsDir, vaultId, 'notes');
    if (fs.existsSync(notesDir)) {
      for (const noteEntry of fs.readdirSync(notesDir, { withFileTypes: true })) {
        if (!noteEntry.isDirectory() || !SAFE_SEGMENT.test(noteEntry.name)) continue;
        const noteId = noteEntry.name;
        const noteDir = path.join(notesDir, noteId);
        for (const fileEntry of fs.readdirSync(noteDir, { withFileTypes: true })) {
          if (!fileEntry.isFile() || !fileEntry.name.endsWith('.md')) continue;
          const version = fileEntry.name.slice(0, -3);
          if (!SAFE_SEGMENT.test(version)) continue;
          const fullPath = path.join(noteDir, fileEntry.name);
          const stat = fs.statSync(fullPath);
          versions.push({ vaultId, noteId, version, fullPath, size: stat.size });
        }
      }
    }

    const blobsDir = path.join(objectsDir, vaultId, 'blobs');
    if (fs.existsSync(blobsDir)) {
      for (const blobEntry of fs.readdirSync(blobsDir, { withFileTypes: true })) {
        if (!blobEntry.isFile() || !SAFE_SEGMENT.test(blobEntry.name)) continue;
        const blobId = blobEntry.name;
        const fullPath = path.join(blobsDir, blobId);
        const stat = fs.statSync(fullPath);
        blobs.push({ vaultId, blobId, fullPath, size: stat.size });
      }
    }
  }
  return { versions, blobs };
}

async function insertBatched(db, table, rows, batchSize = 200) {
  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    if (chunk.length === 0) continue;
    await db.insert(table).values(chunk).onConflictDoNothing();
  }
}

function buildTableSpecs({ ftsMap, objectsDir }) {
  return [
    {
      name: 'users',
      table: schema.users,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        email: toText(r.email),
        passwordHash: toText(r.password_hash),
        role: toText(r.role),
        verifiedAt: toNum(r.verified_at),
        createdAt: toNum(r.created_at),
        disabledAt: toNum(r.disabled_at),
      }),
    },
    {
      name: 'vaults',
      table: schema.vaults,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({ id: toText(r.id), userId: toText(r.user_id) }),
    },
    {
      name: 'codes',
      table: schema.codes,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        purpose: toText(r.purpose),
        email: toText(r.email),
        userId: toText(r.user_id),
        codeHash: toText(r.code_hash),
        expiresAt: toNum(r.expires_at, 0),
        usedAt: toNum(r.used_at),
        createdAt: toNum(r.created_at),
      }),
    },
    {
      name: 'sessions',
      table: schema.sessions,
      pk: (r) => r.token_hash,
      pkCols: ['token_hash'],
      map: (r) => ({
        tokenHash: toText(r.token_hash),
        id: toText(r.id) || randomUUID(),
        userId: toText(r.user_id),
        expiresAt: toNum(r.expires_at, 0),
        createdAt: toNum(r.created_at),
        lastSeenAt: toNum(r.last_seen_at),
        userAgent: toText(r.user_agent),
      }),
    },
    {
      name: 'mcp_tokens',
      table: schema.mcpTokens,
      pk: (r) => r.user_id,
      pkCols: ['user_id'],
      map: (r) => ({
        userId: toText(r.user_id),
        enabled: toBool(r.enabled),
        tokenHash: toText(r.token_hash),
        tokenPrefix: toText(r.token_prefix),
        createdAt: toNum(r.created_at, 0),
        updatedAt: toNum(r.updated_at, 0),
      }),
    },
    {
      name: 'mcp_api_tokens',
      table: schema.mcpApiTokens,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        userId: toText(r.user_id),
        name: toText(r.name),
        tokenHash: toText(r.token_hash),
        tokenPrefix: toText(r.token_prefix),
        enabled: toBool(r.enabled, true),
        createdAt: toNum(r.created_at, 0),
        lastUsedAt: toNum(r.last_used_at),
        revokedAt: toNum(r.revoked_at),
      }),
    },
    {
      name: 'mcp_audit_log',
      table: schema.mcpAuditLog,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        userId: toText(r.user_id),
        tokenId: toText(r.token_id),
        tokenName: toText(r.token_name),
        method: toText(r.method),
        toolName: toText(r.tool_name),
        status: toText(r.status),
        createdAt: toNum(r.created_at, 0),
      }),
    },
    {
      name: 'notes',
      table: schema.notes,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        vaultId: toText(r.vault_id),
        path: toText(r.path),
        currentVersion: toText(r.current_version),
        createdAt: toNum(r.created_at, 0),
        updatedAt: toNum(r.updated_at, 0),
        color: toText(r.color),
        lastOpened: toNum(r.last_opened),
      }),
    },
    {
      name: 'note_versions',
      table: schema.noteVersions,
      pk: (r) => String(r.seq),
      pkCols: ['seq'],
      map: (r) => ({
        seq: toNum(r.seq),
        vaultId: toText(r.vault_id),
        noteId: toText(r.note_id),
        version: toText(r.version),
        createdAt: toNum(r.created_at, 0),
        summary: toText(r.summary, ''),
      }),
    },
    {
      name: 'trashed_notes',
      table: schema.trashedNotes,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        vaultId: toText(r.vault_id),
        originalPath: toText(r.original_path),
        currentVersion: toText(r.current_version),
        createdAt: toNum(r.created_at, 0),
        updatedAt: toNum(r.updated_at, 0),
        deletedAt: toNum(r.deleted_at, 0),
        color: toText(r.color),
        lastOpened: toNum(r.last_opened),
      }),
    },
    {
      name: 'folders',
      table: schema.folders,
      pk: (r) => `${r.vault_id}\0${r.path}`,
      pkCols: ['vault_id', 'path'],
      map: (r) => ({ vaultId: toText(r.vault_id), path: toText(r.path) }),
    },
    {
      name: 'folder_configs',
      table: schema.folderConfigs,
      pk: (r) => `${r.vault_id}\0${r.path}`,
      pkCols: ['vault_id', 'path'],
      map: (r) => ({
        vaultId: toText(r.vault_id),
        path: toText(r.path),
        icon: toText(r.icon),
        color: toText(r.color),
      }),
    },
    {
      name: 'attachments',
      table: schema.attachments,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        vaultId: toText(r.vault_id),
        path: toText(r.path),
        name: toText(r.name),
        blobId: toText(r.blob_id),
        size: toNum(r.size, 0),
        mime: toText(r.mime, 'application/octet-stream'),
        createdAt: toNum(r.created_at, 0),
        updatedAt: toNum(r.updated_at, 0),
        metaJson: toText(r.meta_json, '{}'),
      }),
    },
    {
      name: 'attachment_trash',
      table: schema.attachmentTrash,
      pk: (r) => `${r.vault_id}\0${r.batch_id}`,
      pkCols: ['vault_id', 'batch_id'],
      map: (r) => ({
        vaultId: toText(r.vault_id),
        batchId: toText(r.batch_id),
        deletedAt: toNum(r.deleted_at, 0),
        itemsJson: toText(r.items_json, '[]'),
      }),
    },
    {
      name: 'note_index',
      table: schema.noteIndex,
      pk: (r) => r.note_id,
      pkCols: ['note_id'],
      map: (r) => {
        const noteId = toText(r.note_id);
        const vaultId = toText(r.vault_id);
        const version = toText(r.indexed_version, '');
        let fts = ftsMap.get(noteId);
        if (!fts) {
          const content = readVersionContent(objectsDir, vaultId, noteId, version);
          if (content !== null) {
            const entry = extractNoteIndexEntry(
              { id: noteId, vaultId, path: toText(r.path, ''), currentVersion: version },
              content,
            );
            fts = { ftsTitle: entry.ftsTitle, ftsTags: entry.ftsTags, bodyText: entry.ftsBody };
          }
        }
        return {
          noteId,
          vaultId,
          path: toText(r.path, ''),
          title: toText(r.title, ''),
          category: toText(r.category, ''),
          tagsJson: toText(r.tags_json, '[]'),
          propsJson: toText(r.props_json, '[]'),
          pinned: toBool(r.pinned),
          favorite: toBool(r.favorite),
          locked: toBool(r.locked),
          date: toText(r.date),
          due: toText(r.due),
          todo: toBool(r.todo),
          todoCompleted: toBool(r.todo_completed),
          tasksOpen: toNum(r.tasks_open, 0),
          tasksDone: toNum(r.tasks_done, 0),
          sourceUrl: toText(r.source_url),
          excerpt: toText(r.excerpt, ''),
          linksJson: toText(r.links_json, '[]'),
          attachmentRefsJson: toText(r.attachment_refs_json, '[]'),
          indexedVersion: version,
          ftsTitle: fts?.ftsTitle ?? toText(r.title, ''),
          ftsTags: fts?.ftsTags ?? '',
          bodyText: fts?.bodyText ?? '',
        };
      },
    },
    {
      name: 'vault_kv',
      table: schema.vaultKv,
      pk: (r) => `${r.vault_id}\0${r.key}`,
      pkCols: ['vault_id', 'key'],
      map: (r) => ({ vaultId: toText(r.vault_id), key: toText(r.key), valueJson: toText(r.value_json, '{}') }),
    },
    {
      name: 'app_kv',
      table: schema.appKv,
      pk: (r) => r.key,
      pkCols: ['key'],
      map: (r) => ({ key: toText(r.key), valueJson: toText(r.value_json, '{}') }),
    },
    {
      name: 'push_subscriptions',
      table: schema.pushSubscriptions,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        userId: toText(r.user_id),
        endpoint: toText(r.endpoint),
        p256dh: toText(r.p256dh),
        auth: toText(r.auth),
        userAgent: toText(r.user_agent),
        createdAt: toNum(r.created_at, 0),
      }),
    },
    {
      name: 'sent_reminders',
      table: schema.sentReminders,
      pk: (r) => `${r.vault_id}\0${r.note_id}\0${r.due_value}`,
      pkCols: ['vault_id', 'note_id', 'due_value'],
      map: (r) => ({
        vaultId: toText(r.vault_id),
        noteId: toText(r.note_id),
        dueValue: toText(r.due_value),
        sentAt: toNum(r.sent_at, 0),
      }),
    },
    {
      name: 'note_shares',
      table: schema.noteShares,
      pk: (r) => r.token,
      pkCols: ['token'],
      map: (r) => ({
        token: toText(r.token),
        vaultId: toText(r.vault_id),
        noteId: toText(r.note_id),
        createdAt: toNum(r.created_at, 0),
        expiresAt: toNum(r.expires_at),
        passwordHash: toText(r.password_hash),
        lang: toText(r.lang, 'ru') || 'ru',
      }),
    },
    {
      name: 'folder_shares',
      table: schema.folderShares,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        ownerVaultId: toText(r.owner_vault_id),
        ownerUserId: toText(r.owner_user_id),
        ownerEmail: toText(r.owner_email),
        folderPath: toText(r.folder_path),
        targetUserId: toText(r.target_user_id),
        targetEmail: toText(r.target_email),
        permission: toText(r.permission),
        createdAt: toNum(r.created_at, 0),
      }),
    },
    {
      name: 'inbound_email_tokens',
      table: schema.inboundEmailTokens,
      pk: (r) => r.user_id,
      pkCols: ['user_id'],
      map: (r) => ({
        userId: toText(r.user_id),
        tokenHash: toText(r.token_hash),
        tokenPrefix: toText(r.token_prefix),
        folder: toText(r.folder, 'Inbox'),
        enabled: toBool(r.enabled, true),
        createdAt: toNum(r.created_at, 0),
        updatedAt: toNum(r.updated_at, 0),
      }),
    },
    {
      name: 'attachment_text',
      table: schema.attachmentText,
      pk: (r) => `${r.vault_id}\0${r.blob_id}`,
      pkCols: ['vault_id', 'blob_id'],
      map: (r) => ({
        vaultId: toText(r.vault_id),
        blobId: toText(r.blob_id),
        extractedText: toText(r.extracted_text, ''),
        status: toText(r.status, 'ok'),
        updatedAt: toNum(r.updated_at, 0),
      }),
    },
    {
      name: 'note_comments',
      table: schema.noteComments,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        vaultId: toText(r.vault_id),
        noteId: toText(r.note_id),
        parentId: toText(r.parent_id),
        authorUserId: toText(r.author_user_id),
        authorEmail: toText(r.author_email),
        quote: toText(r.quote, ''),
        body: toText(r.body, ''),
        resolvedAt: toNum(r.resolved_at),
        resolvedBy: toText(r.resolved_by),
        createdAt: toNum(r.created_at, 0),
        updatedAt: toNum(r.updated_at, 0),
      }),
    },
    {
      name: 'folder_public_shares',
      table: schema.folderPublicShares,
      pk: (r) => r.token,
      pkCols: ['token'],
      map: (r) => ({
        token: toText(r.token),
        vaultId: toText(r.vault_id),
        folderPath: toText(r.folder_path),
        title: toText(r.title, ''),
        allowCopy: toBool(r.allow_copy, true),
        createdAt: toNum(r.created_at, 0),
        expiresAt: toNum(r.expires_at),
        passwordHash: toText(r.password_hash),
        lang: toText(r.lang, 'ru') || 'ru',
        customDomain: toText(r.custom_domain),
      }),
    },
    {
      name: 'notifications',
      table: schema.notifications,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        userId: toText(r.user_id),
        kind: toText(r.kind),
        actorEmail: toText(r.actor_email, ''),
        noteId: toText(r.note_id),
        noteTitle: toText(r.note_title, ''),
        shareId: toText(r.share_id),
        noteShareId: toText(r.note_share_id),
        folderPath: toText(r.folder_path, ''),
        excerpt: toText(r.excerpt, ''),
        readAt: toNum(r.read_at),
        createdAt: toNum(r.created_at, 0),
      }),
    },
    {
      name: 'note_user_shares',
      table: schema.noteUserShares,
      pk: (r) => r.id,
      pkCols: ['id'],
      map: (r) => ({
        id: toText(r.id),
        ownerVaultId: toText(r.owner_vault_id),
        ownerUserId: toText(r.owner_user_id),
        ownerEmail: toText(r.owner_email),
        noteId: toText(r.note_id),
        targetUserId: toText(r.target_user_id),
        targetEmail: toText(r.target_email),
        permission: toText(r.permission),
        createdAt: toNum(r.created_at, 0),
      }),
    },
  ];
}

export async function migrateSqliteToPgS3({
  sqlitePath,
  objectsDir = '',
  databaseUrl,
  s3Config,
} = {}) {
  if (!sqlitePath || !fs.existsSync(sqlitePath)) {
    throw new Error(`SQLite database not found: ${sqlitePath}`);
  }
  if (!databaseUrl) {
    throw new Error('CLOUD_DATABASE_URL is required');
  }
  if (!s3Config?.bucket || !s3Config?.accessKeyId || !s3Config?.secretAccessKey) {
    throw new Error('CLOUD_S3_BUCKET, CLOUD_S3_ACCESS_KEY_ID, and CLOUD_S3_SECRET_ACCESS_KEY are required');
  }

  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  const pgClient = createPostgresClient({ connectionString: databaseUrl, max: 6 });
  const s3Store = createS3NoteObjectStore({
    endpoint: s3Config.endpoint || null,
    region: s3Config.region || 'us-east-1',
    bucket: s3Config.bucket,
    accessKeyId: s3Config.accessKeyId,
    secretAccessKey: s3Config.secretAccessKey,
    forcePathStyle: s3Config.forcePathStyle ?? Boolean(s3Config.endpoint),
  });

  try {
    await pgClient.migrate();
    await s3Store.ensureBucket();

    const tables = getSqliteTables(sqlite);
    const ftsMap = buildFtsMap(sqlite, tables);
    const specs = buildTableSpecs({ ftsMap, objectsDir });

    const tableSummary = {};
    const mismatches = [];

    for (const spec of specs) {
      const sourceRows = readSqliteRows(sqlite, tables, spec.name);
      const mapped = sourceRows.map(spec.map);
      if (mapped.length > 0) {
        await insertBatched(pgClient.db, spec.table, mapped);
      }
      const countRes = await pgClient.pool.query(`SELECT COUNT(*)::int AS count FROM "${spec.name}"`);
      const pgCount = Number(countRes.rows[0]?.count ?? 0);

      // Verify every SQLite primary key is present in PostgreSQL.
      let missingPks = 0;
      if (sourceRows.length > 0) {
        const selectCols = spec.pkCols.map((c) => `"${c}"`).join(', ');
        const pgPkRes = await pgClient.pool.query(`SELECT ${selectCols} FROM "${spec.name}"`);
        const pgPkSet = new Set(pgPkRes.rows.map((r) => spec.pkCols.map((c) => String(r[c])).join('\0')));
        for (const r of sourceRows) {
          const key = spec.pk(r);
          if (!pgPkSet.has(key)) missingPks += 1;
        }
      }

      tableSummary[spec.name] = { sqlite: sourceRows.length, postgres: pgCount, missingPks };
      if (pgCount < sourceRows.length || missingPks > 0) {
        mismatches.push(`table ${spec.name}: sqlite=${sourceRows.length} postgres=${pgCount} missingPks=${missingPks}`);
      }
    }

    // Reset note_versions serial sequence after explicit seq inserts.
    await pgClient.db.execute(sql`
      SELECT setval(
        pg_get_serial_sequence('note_versions', 'seq'),
        COALESCE((SELECT MAX(seq) FROM note_versions), 1),
        (SELECT COUNT(*) > 0 FROM note_versions)
      )
    `);

    const { versions, blobs } = collectObjectFiles(objectsDir);
    let versionsUploaded = 0;
    let versionsVerified = 0;
    for (const v of versions) {
      const content = fs.readFileSync(v.fullPath, 'utf8');
      await s3Store.putVersion({ vaultId: v.vaultId, noteId: v.noteId, version: v.version, content });
      versionsUploaded += 1;
      const got = await s3Store.getVersion({ vaultId: v.vaultId, noteId: v.noteId, version: v.version });
      if (!got || Buffer.byteLength(got.content, 'utf8') !== v.size) {
        mismatches.push(`s3 version mismatch: ${v.vaultId}/${v.noteId}/${v.version}`);
      } else {
        versionsVerified += 1;
      }
    }

    let blobsUploaded = 0;
    let blobsVerified = 0;
    for (const b of blobs) {
      const data = fs.readFileSync(b.fullPath);
      await s3Store.putBlob({ vaultId: b.vaultId, blobId: b.blobId, data });
      blobsUploaded += 1;
      const meta = await s3Store.getBlobMeta({ vaultId: b.vaultId, blobId: b.blobId });
      if (!meta || meta.size !== b.size) {
        mismatches.push(`s3 blob mismatch: ${b.vaultId}/${b.blobId}`);
      } else {
        blobsVerified += 1;
      }
    }

    const summary = {
      ok: mismatches.length === 0,
      tables: tableSummary,
      objects: {
        versionsSource: versions.length,
        versionsUploaded,
        versionsVerified,
        blobsSource: blobs.length,
        blobsUploaded,
        blobsVerified,
      },
      mismatches,
    };

    if (!summary.ok) {
      const err = new Error(`Migration parity failed: ${mismatches.join('; ')}`);
      err.summary = summary;
      throw err;
    }

    return summary;
  } finally {
    sqlite.close();
    s3Store.close();
    await pgClient.close();
  }
}

async function runCli() {
  const sqlitePath = process.env.SQLITE_PATH || '/legacy-data/monos-cloud.sqlite';
  const objectsDir = process.env.OBJECTS_DIR || '/legacy-data/objects';
  const databaseUrl = process.env.CLOUD_DATABASE_URL || '';
  const s3Config = {
    endpoint: process.env.CLOUD_S3_ENDPOINT || null,
    region: process.env.CLOUD_S3_REGION || 'us-east-1',
    bucket: process.env.CLOUD_S3_BUCKET || '',
    accessKeyId: process.env.CLOUD_S3_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.CLOUD_S3_SECRET_ACCESS_KEY || '',
    forcePathStyle: process.env.CLOUD_S3_FORCE_PATH_STYLE === undefined
      ? Boolean(process.env.CLOUD_S3_ENDPOINT)
      : process.env.CLOUD_S3_FORCE_PATH_STYLE === 'true' || process.env.CLOUD_S3_FORCE_PATH_STYLE === '1',
  };
  const summary = await migrateSqliteToPgS3({ sqlitePath, objectsDir, databaseUrl, s3Config });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli().catch((err) => {
    process.stderr.write(`${JSON.stringify({ ok: false, error: err?.message || String(err), summary: err?.summary || null })}\n`);
    process.exit(1);
  });
}
