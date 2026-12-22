import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CloudError } from '../errors.js';

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

function assertSegment(value, name) {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value)) {
    throw new CloudError(400, 'invalid_object_key', `Invalid ${name}`);
  }
  return value;
}

function writeFileAtomic(targetPath, data) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.tmp-${randomUUID()}`);
  try {
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function unlinkIfExists(targetPath) {
  try {
    fs.unlinkSync(targetPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

export function createFsNoteObjectStore({ rootDir }) {
  if (typeof rootDir !== 'string' || rootDir.trim().length === 0) {
    throw new CloudError(500, 'invalid_object_store', 'rootDir is required');
  }
  const resolvedRoot = path.resolve(rootDir);
  fs.mkdirSync(resolvedRoot, { recursive: true });

  function versionPath(vaultId, noteId, version) {
    return path.join(
      resolvedRoot,
      assertSegment(vaultId, 'vaultId'),
      'notes',
      assertSegment(noteId, 'noteId'),
      `${assertSegment(version, 'version')}.md`,
    );
  }

  function blobPath(vaultId, blobId) {
    return path.join(
      resolvedRoot,
      assertSegment(vaultId, 'vaultId'),
      'blobs',
      assertSegment(blobId, 'blobId'),
    );
  }

  return {
    isMemoryAdapter: false,

    putVersion({ vaultId, noteId, version, content }) {
      writeFileAtomic(versionPath(vaultId, noteId, version), Buffer.from(String(content), 'utf8'));
    },

    getVersion({ vaultId, noteId, version }) {
      const target = versionPath(vaultId, noteId, version);
      try {
        return { content: fs.readFileSync(target, 'utf8') };
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },

    deleteVersion({ vaultId, noteId, version }) {
      unlinkIfExists(versionPath(vaultId, noteId, version));
    },

    putBlob({ vaultId, blobId, data }) {
      writeFileAtomic(blobPath(vaultId, blobId), Buffer.from(data));
    },

    getBlob({ vaultId, blobId }) {
      const target = blobPath(vaultId, blobId);
      try {
        return fs.readFileSync(target);
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },

    deleteBlob({ vaultId, blobId }) {
      unlinkIfExists(blobPath(vaultId, blobId));
    },
  };
}
