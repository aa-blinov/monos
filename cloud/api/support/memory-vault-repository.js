import { CloudError } from '../src/errors.js';
import { assertValidEpochMs } from '../src/auth/time.js';

// Validates a `now` input against the epoch discipline shared with the
// identity foundation before any comparison or write.
function assertNow(now) {
  return assertValidEpochMs(now, 'invalid_epoch', 'now must be a nonnegative safe-integer epoch milliseconds');
}

// Implements the VaultRepository contract in src/vault/contracts.js. All maps
// are closure-owned by one factory call, and returned records are copies so
// callers cannot mutate repository state outside its methods. Every multi-step
// operation is synchronous with no intervening await, so check-and-write
// sequences are atomic within this memory instance; production adapters must
// enforce the same invariants in cross-process transactions with enforceable
// unique constraints — a process-local mutex does not satisfy the contract.
export function createMemoryVaultRepository() {
  const vaultsById = new Map(); // vaultId -> VaultRecord
  const vaultIdByUserId = new Map(); // userId -> vaultId (one vault per user)
  const notesByVaultId = new Map(); // vaultId -> Map<noteId, NoteRecord>
  const noteIdByPathByVaultId = new Map(); // vaultId -> Map<path, noteId> (unique (vaultId, path))

  return {
    isMemoryAdapter: true,

    ensureVault({ userId, vaultId }) {
      // Synchronous get-or-create: no await occurs between the lookup and the
      // insert, so two callers cannot both create a vault for one user.
      const existingVaultId = vaultIdByUserId.get(userId);
      if (existingVaultId !== undefined) {
        return { ...vaultsById.get(existingVaultId) };
      }
      if (vaultsById.has(vaultId)) {
        throw new CloudError(409, 'vault_id_conflict', 'Vault id already belongs to another user');
      }
      const vault = { id: vaultId, userId };
      vaultsById.set(vaultId, vault);
      vaultIdByUserId.set(userId, vaultId);
      return { ...vault };
    },

    listNotes({ vaultId, limit, offset }) {
      const notes = notesByVaultId.get(vaultId);
      const all = notes ? [...notes.values()] : [];
      // updatedAt DESC with id ASC as the tie-break: a total, deterministic
      // order, so limit/offset pages never overlap or reorder between calls.
      all.sort((a, b) => {
        if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      const total = all.length;
      return { notes: all.slice(offset, offset + limit).map((note) => ({ ...note })), total };
    },

    findNote({ vaultId, noteId }) {
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      return note ? { ...note } : null;
    },

    findNoteByPath({ vaultId, path }) {
      const noteId = noteIdByPathByVaultId.get(vaultId)?.get(path);
      if (noteId === undefined) return null;
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      return note ? { ...note } : null;
    },

    insertNote({ vaultId, noteId, path, currentVersion, now }) {
      assertNow(now);
      // Synchronous check-and-insert on (vaultId, path): no await occurs
      // between the uniqueness check and the insertion, so the pair is atomic
      // within this memory instance.
      let notes = notesByVaultId.get(vaultId);
      let pathIndex = noteIdByPathByVaultId.get(vaultId);
      const existingNoteId = pathIndex?.get(path);
      if (existingNoteId !== undefined) {
        return { status: 'exists', note: { ...notes.get(existingNoteId) } };
      }
      if (notes?.has(noteId)) {
        throw new CloudError(409, 'note_id_conflict', 'Note id already exists in this vault');
      }
      if (!notes) {
        notes = new Map();
        pathIndex = new Map();
        notesByVaultId.set(vaultId, notes);
        noteIdByPathByVaultId.set(vaultId, pathIndex);
      }
      const note = { id: noteId, vaultId, path, currentVersion, createdAt: now, updatedAt: now };
      notes.set(noteId, note);
      pathIndex.set(path, noteId);
      return { status: 'created', note: { ...note } };
    },

    compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now }) {
      assertNow(now);
      // Synchronous read-check-write: no await occurs between reading the
      // current version and writing the next one, so exactly one of two
      // same-base calls can win within this memory instance.
      const note = notesByVaultId.get(vaultId)?.get(noteId);
      if (!note) return { status: 'missing' };
      if (note.currentVersion !== baseVersion) {
        return { status: 'conflict', note: { ...note } };
      }
      note.currentVersion = nextVersion;
      note.updatedAt = now;
      return { status: 'updated', note: { ...note } };
    },
  };
}
