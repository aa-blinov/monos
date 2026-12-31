import { createVaultNotesRepository } from './vault-notes-repository.js';
import { createVaultIndexRepository } from './vault-index-repository.js';
import { createVaultAttachmentsRepository } from './vault-attachments-repository.js';
import { createVaultSharingRepository } from './vault-sharing-repository.js';
import { createVaultKvPushRepository } from './vault-kv-push-repository.js';

export function createDrizzleVaultRepository(pgClient, { lockSessionStore, isMemoryAdapter = false } = {}) {
  const { db } = pgClient;
  return {
    isMemoryAdapter,
    supportsIndex: true,
    ...createVaultNotesRepository(db),
    ...createVaultIndexRepository(db),
    ...createVaultAttachmentsRepository(db),
    ...createVaultSharingRepository(db),
    ...createVaultKvPushRepository(db, lockSessionStore ? { lockSessionStore } : undefined),
  };
}
