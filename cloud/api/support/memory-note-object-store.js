import { Readable } from 'node:stream';

// Implements the NoteObjectStore contract in src/vault/contracts.js. All state
// is closure-owned by one factory call. The store keeps no reference
// information: deleteVersion removes exactly the addressed
// (vaultId, noteId, version) object, and callers must only delete versions
// that no note record references.
export function createMemoryNoteObjectStore() {
  const versionsByNoteByVaultId = new Map(); // vaultId -> Map<noteId, Map<version, string>>
  const blobsByVaultId = new Map(); // vaultId -> Map<blobId, Buffer>
  const thumbsByVaultId = new Map(); // vaultId -> Map<key, { data: Buffer, updatedAt: number }>

  return {
    isMemoryAdapter: true,

    putVersion({ vaultId, noteId, version, content }) {
      let notes = versionsByNoteByVaultId.get(vaultId);
      if (!notes) {
        notes = new Map();
        versionsByNoteByVaultId.set(vaultId, notes);
      }
      let versions = notes.get(noteId);
      if (!versions) {
        versions = new Map();
        notes.set(noteId, versions);
      }
      versions.set(version, content);
    },

    getVersion({ vaultId, noteId, version }) {
      const content = versionsByNoteByVaultId.get(vaultId)?.get(noteId)?.get(version);
      return content === undefined ? null : { content };
    },

    deleteVersion({ vaultId, noteId, version }) {
      const notes = versionsByNoteByVaultId.get(vaultId);
      const versions = notes?.get(noteId);
      if (!versions) return;
      versions.delete(version);
      if (versions.size === 0) notes.delete(noteId);
      if (notes.size === 0) versionsByNoteByVaultId.delete(vaultId);
    },

    deleteAllNoteVersions({ vaultId, noteId }) {
      const notes = versionsByNoteByVaultId.get(vaultId);
      if (!notes) return;
      notes.delete(noteId);
      if (notes.size === 0) versionsByNoteByVaultId.delete(vaultId);
    },

    putBlob({ vaultId, blobId, data }) {
      let blobs = blobsByVaultId.get(vaultId);
      if (!blobs) {
        blobs = new Map();
        blobsByVaultId.set(vaultId, blobs);
      }
      blobs.set(blobId, Buffer.from(data));
    },

    getBlob({ vaultId, blobId }) {
      const data = blobsByVaultId.get(vaultId)?.get(blobId);
      return data === undefined ? null : Buffer.from(data);
    },

    getBlobMeta({ vaultId, blobId }) {
      const data = blobsByVaultId.get(vaultId)?.get(blobId);
      return data === undefined ? null : { size: data.length, mtimeMs: 0, path: null };
    },

    createBlobStream({ vaultId, blobId, start, end } = {}) {
      const data = blobsByVaultId.get(vaultId)?.get(blobId);
      if (data === undefined) return null;
      const slice = (Number.isInteger(start) || Number.isInteger(end))
        ? data.subarray(start ?? 0, end !== undefined ? end + 1 : data.length)
        : data;
      return Readable.from([Buffer.from(slice)]);
    },

    deleteBlob({ vaultId, blobId }) {
      const blobs = blobsByVaultId.get(vaultId);
      if (!blobs) return;
      blobs.delete(blobId);
      if (blobs.size === 0) blobsByVaultId.delete(vaultId);
    },

    getThumb({ vaultId, key }) {
      const entry = thumbsByVaultId.get(vaultId)?.get(key);
      return entry ? Buffer.from(entry.data) : null;
    },

    putThumb({ vaultId, key, data }) {
      let map = thumbsByVaultId.get(vaultId);
      if (!map) {
        map = new Map();
        thumbsByVaultId.set(vaultId, map);
      }
      map.set(key, { data: Buffer.from(data), updatedAt: Date.now() });
    },

    purgeOldThumbnails({ maxAgeMs = 30 * 24 * 60 * 60 * 1000 } = {}) {
      const cutoff = Date.now() - maxAgeMs;
      let removed = 0;
      for (const [vaultId, map] of thumbsByVaultId.entries()) {
        for (const [k, v] of map.entries()) {
          if (v.updatedAt < cutoff) {
            map.delete(k);
            removed += 1;
          }
        }
        if (map.size === 0) thumbsByVaultId.delete(vaultId);
      }
      return removed;
    },
  };
}
