// Implements the NoteObjectStore contract in src/vault/contracts.js. All state
// is closure-owned by one factory call. The store keeps no reference
// information: deleteVersion removes exactly the addressed
// (vaultId, noteId, version) object, and callers must only delete versions
// that no note record references.
export function createMemoryNoteObjectStore() {
  const versionsByNoteByVaultId = new Map(); // vaultId -> Map<noteId, Map<version, string>>
  const blobsByVaultId = new Map(); // vaultId -> Map<blobId, Buffer>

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

    deleteBlob({ vaultId, blobId }) {
      const blobs = blobsByVaultId.get(vaultId);
      if (!blobs) return;
      blobs.delete(blobId);
      if (blobs.size === 0) blobsByVaultId.delete(vaultId);
    },
  };
}
