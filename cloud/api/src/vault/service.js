import { CloudError } from '../errors.js';
import { readValidClock } from '../auth/time.js';
import { validatePortableNotePath } from './path.js';
import { presentNoteDetail, presentNoteSummary } from './presenter.js';

// Canonical note use cases over the Task 1 vault ports (src/vault/contracts.js).
// The service owns the write protocol; the repository and object store stay
// dumb adapters.
//
// Write protocol (create and update alike): generate a fresh note/version UUID
// for every revision, put the new content object FIRST, then insert or
// compare-and-swap the metadata pointer. On a duplicate path, stale base,
// missing note, or pointer error, best-effort delete only that new object and
// preserve the original conflict/error. Older version objects are retained for
// the later history/retention plan. Every read DTO is derived from the current
// canonical object, so a missing object is a fixed 500 note_object_missing —
// never an empty note.
//
// Task 1 CloudError collisions (vault_id_conflict, note_id_conflict) propagate
// unchanged: the service never retries ID generation, rebinds an ID, or wraps
// the repository's error.

// Raised when a compare-and-swap loses because the stored currentVersion no
// longer equals the caller's baseVersion. The HTTP boundary maps it to
// 409 { detail: 'The note changed on the server', code: 'note_changed',
// currentVersion }; there is no automatic stale-write retry or last-write-wins.
export class NoteChangedError extends Error {
  constructor(currentVersion) {
    super('The note changed on the server');
    this.name = 'NoteChangedError';
    this.status = 409;
    this.code = 'note_changed';
    this.currentVersion = currentVersion;
  }
}

// A list page is bounded: the HTTP layer defaults to 36 and never accepts more
// than 100, and the service refuses anything outside that envelope so a page
// performs at most its bounded object reads.
const MAX_LIST_LIMIT = 100;

function noteNotFound() {
  return new CloudError(404, 'note_not_found', 'Note not found');
}

function noteObjectMissing() {
  return new CloudError(500, 'note_object_missing', 'Note content object is missing');
}

function noteExists() {
  return new CloudError(409, 'note_exists', 'A note with this path already exists');
}

function invalidPagination() {
  return new CloudError(400, 'invalid_pagination', 'Invalid pagination');
}

function assertPagination(limit, offset) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIST_LIMIT ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    throw invalidPagination();
  }
}

export function createVaultService({ repo, objects, clock = () => Date.now(), generateId, onDiagnostic } = {}) {
  if (typeof generateId !== 'function') {
    throw new CloudError(500, 'invalid_service_config', 'createVaultService requires an explicit generateId function');
  }
  const diagnostic = typeof onDiagnostic === 'function' ? onDiagnostic : () => {};

  // Atomic get-or-create with a fresh candidate vault UUID on every call; the
  // repository enforces one vault per userId and answers vault_id_conflict
  // unchanged when a candidate id already belongs to another user.
  async function ensureVaultId(userId) {
    const vault = await repo.ensureVault({ userId, vaultId: generateId() });
    return vault.id;
  }

  // The vault epoch discipline shared with the identity foundation: the clock
  // result is validated before any comparison or write, so a malformed clock
  // fails closed with invalid_epoch and no partial write occurs.
  function readNow() {
    return readValidClock(clock, 'invalid_epoch', 'now must be a nonnegative safe-integer epoch milliseconds');
  }

  // Every read DTO is derived from the current canonical object. A missing or
  // malformed object is the fixed 500 note_object_missing, never an empty note.
  async function readCurrentContent(vaultId, record) {
    const object = await objects.getVersion({ vaultId, noteId: record.id, version: record.currentVersion });
    if (!object || typeof object.content !== 'string') {
      throw noteObjectMissing();
    }
    return object.content;
  }

  // Best-effort cleanup of exactly the new (vaultId, noteId, version) object
  // after a failed pointer mutation. A cleanup failure is reported through the
  // injected diagnostic and never replaces the original conflict/error.
  async function cleanupNewObject({ vaultId, noteId, version }) {
    try {
      await objects.deleteVersion({ vaultId, noteId, version });
    } catch {
      diagnostic('note_orphan_cleanup_failed');
    }
  }

  return {
    async getVault({ userId }) {
      const vaultId = await ensureVaultId(userId);
      return { id: vaultId };
    },

    async listNotes({ userId, limit, offset }) {
      assertPagination(limit, offset);
      const vaultId = await ensureVaultId(userId);
      const page = await repo.listNotes({ vaultId, limit, offset });
      // One object read per note in the page — never one per total note.
      const notes = await Promise.all(
        page.notes.map(async (record) => presentNoteSummary(record, await readCurrentContent(vaultId, record))),
      );
      return { notes, total: page.total };
    },

    async readNote({ userId, noteId }) {
      const vaultId = await ensureVaultId(userId);
      const record = await repo.findNote({ vaultId, noteId });
      if (!record) {
        throw noteNotFound();
      }
      return presentNoteDetail(record, await readCurrentContent(vaultId, record));
    },

    async createNote({ userId, path, content }) {
      // Validate before any write: an invalid path consumes no UUID and writes
      // no object.
      const validPath = validatePortableNotePath(path);
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const noteId = generateId();
      const version = generateId();
      // Object before pointer: the new content object exists before any
      // metadata can reference it.
      await objects.putVersion({ vaultId, noteId, version, content });
      let result;
      try {
        result = await repo.insertNote({ vaultId, noteId, path: validPath, currentVersion: version, now });
      } catch (err) {
        // Pointer error (including note_id_conflict): clean up only the new
        // object and propagate the original error unchanged.
        await cleanupNewObject({ vaultId, noteId, version });
        throw err;
      }
      if (result.status === 'exists') {
        await cleanupNewObject({ vaultId, noteId, version });
        throw noteExists();
      }
      return presentNoteDetail(result.note, await readCurrentContent(vaultId, result.note));
    },

    async updateNote({ userId, noteId, content, baseVersion }) {
      const now = readNow();
      const vaultId = await ensureVaultId(userId);
      const existing = await repo.findNote({ vaultId, noteId });
      if (!existing) {
        throw noteNotFound();
      }
      const nextVersion = generateId();
      await objects.putVersion({ vaultId, noteId, version: nextVersion, content });
      let result;
      try {
        result = await repo.compareAndSwapNote({ vaultId, noteId, baseVersion, nextVersion, now });
      } catch (err) {
        await cleanupNewObject({ vaultId, noteId, version: nextVersion });
        throw err;
      }
      if (result.status === 'missing') {
        await cleanupNewObject({ vaultId, noteId, version: nextVersion });
        throw noteNotFound();
      }
      if (result.status === 'conflict') {
        // Stale base: the current record wins, the new object is cleaned up,
        // and the previous version object is retained and still readable.
        await cleanupNewObject({ vaultId, noteId, version: nextVersion });
        throw new NoteChangedError(result.note.currentVersion);
      }
      return presentNoteDetail(result.note, await readCurrentContent(vaultId, result.note));
    },
  };
}
