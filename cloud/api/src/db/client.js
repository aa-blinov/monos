import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from './schema.js';

const { Pool } = pg;

// Advisory lock key reserved for Monos Cloud schema migrations so multiple
// replicas booting concurrently serialize DDL cleanly.
const MIGRATION_LOCK_KEY = 742910421;
const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../drizzle', import.meta.url));

export function createPostgresClient({ connectionString, max = 20, migrationsFolder = DEFAULT_MIGRATIONS_DIR } = {}) {
  if (typeof connectionString !== 'string' || connectionString.trim().length === 0) {
    throw new Error('Postgres connectionString is required');
  }
  const pool = new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    allowExitOnIdle: true,
    options: '-c statement_timeout=30000',
  });
  const db = drizzle(pool, { schema });
  let closed = false;

  async function migrate() {
    const client = await pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      const lockedDb = drizzle(client, { schema });
      await drizzleMigrate(lockedDb, { migrationsFolder: path.resolve(migrationsFolder) });
    } finally {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      } catch {
        // ignore unlock failure on broken connection
      }
      client.release();
    }
  }

  async function ping() {
    await pool.query('SELECT 1');
    return true;
  }

  async function close() {
    if (closed) return;
    closed = true;
    await pool.end();
  }

  return { pool, db, migrate, ping, close, isClosed: () => closed };
}
