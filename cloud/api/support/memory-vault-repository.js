import { openCloudDatabase } from '../src/adapters/sqlite-db.js';
import { createSqliteVaultRepository } from '../src/adapters/sqlite-vault-repository.js';

/**
 * In-memory VaultRepository backed by an isolated `:memory:` SQLite database
 * so dev stands and tests exercise real constraints and transactions.
 * Index/FTS5 methods are omitted by default (`supportsIndex: false`) so unit
 * tests covering the non-indexed object-store fallback keep executing it.
 */
export function createMemoryVaultRepository({ supportsIndex = false } = {}) {
  const handle = openCloudDatabase(':memory:');
  const repo = createSqliteVaultRepository(handle, { isMemoryAdapter: true });
  if (!supportsIndex) {
    repo.supportsIndex = false;
    delete repo.upsertNoteIndex;
    delete repo.listStaleNotes;
    delete repo.pruneOrphanIndexEntries;
    delete repo.listIndexedNotes;
    delete repo.searchFtsNoteIds;
  }
  return repo;
}
