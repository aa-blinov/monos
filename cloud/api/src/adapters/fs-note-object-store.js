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

    deleteAllNoteVersions({ vaultId, noteId }) {
      const dir = path.join(
        resolvedRoot,
        assertSegment(vaultId, 'vaultId'),
        'notes',
        assertSegment(noteId, 'noteId'),
      );
      fs.rmSync(dir, { recursive: true, force: true });
    },

    putBlob({ vaultId, blobId, data }) {
      const target = blobPath(vaultId, blobId);
      if (fs.existsSync(target)) return;
      writeFileAtomic(target, Buffer.from(data));
    },

    putBlobFromFile({ vaultId, blobId, tempPath }) {
      const target = blobPath(vaultId, blobId);
      if (fs.existsSync(target)) {
        unlinkIfExists(tempPath);
        return;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        fs.renameSync(tempPath, target);
      } catch (err) {
        if (err?.code === 'EXDEV') {
          fs.copyFileSync(tempPath, target);
          unlinkIfExists(tempPath);
          return;
        }
        throw err;
      }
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

    getBlobMeta({ vaultId, blobId }) {
      const target = blobPath(vaultId, blobId);
      try {
        const stat = fs.statSync(target);
        return { size: stat.size, mtimeMs: stat.mtimeMs, path: target };
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },

    createBlobStream({ vaultId, blobId, start, end } = {}) {
      const target = blobPath(vaultId, blobId);
      const opts = {};
      if (Number.isInteger(start) && start >= 0) opts.start = start;
      if (Number.isInteger(end) && end >= 0) opts.end = end;
      return fs.createReadStream(target, opts);
    },

    deleteBlob({ vaultId, blobId }) {
      unlinkIfExists(blobPath(vaultId, blobId));
    },

    sweepOrphans({ isVersionReferenced, isBlobReferenced, minAgeMs = 5 * 60 * 1000 } = {}) {
      const cutoff = Date.now() - minAgeMs;
      let removedVersions = 0;
      let removedBlobs = 0;
      let vaultEntries = [];
      try { vaultEntries = fs.readdirSync(resolvedRoot, { withFileTypes: true }); } catch { return { removedVersions, removedBlobs }; }

      for (const vEntry of vaultEntries) {
        if (!vEntry.isDirectory() || !SAFE_SEGMENT.test(vEntry.name)) continue;
        const vaultId = vEntry.name;

        if (typeof isVersionReferenced === 'function') {
          const notesDir = path.join(resolvedRoot, vaultId, 'notes');
          if (fs.existsSync(notesDir)) {
            for (const nEntry of fs.readdirSync(notesDir, { withFileTypes: true })) {
              if (!nEntry.isDirectory() || !SAFE_SEGMENT.test(nEntry.name)) continue;
              const noteId = nEntry.name;
              const noteDir = path.join(notesDir, noteId);
              const files = fs.readdirSync(noteDir, { withFileTypes: true });
              for (const fEntry of files) {
                if (!fEntry.isFile() || !fEntry.name.endsWith('.md')) continue;
                const version = fEntry.name.slice(0, -3);
                const full = path.join(noteDir, fEntry.name);
                try {
                  const stat = fs.statSync(full);
                  if (stat.mtimeMs < cutoff && !isVersionReferenced({ vaultId, noteId, version })) {
                    fs.unlinkSync(full);
                    removedVersions += 1;
                  }
                } catch { /* ignore race */ }
              }
              try {
                if (fs.readdirSync(noteDir).length === 0) fs.rmdirSync(noteDir);
              } catch { /* non-empty */ }
            }
          }
        }

        if (typeof isBlobReferenced === 'function') {
          const blobsDir = path.join(resolvedRoot, vaultId, 'blobs');
          if (fs.existsSync(blobsDir)) {
            for (const bEntry of fs.readdirSync(blobsDir, { withFileTypes: true })) {
              if (!bEntry.isFile() || !SAFE_SEGMENT.test(bEntry.name)) continue;
              const blobId = bEntry.name;
              const full = path.join(blobsDir, blobId);
              try {
                const stat = fs.statSync(full);
                if (stat.mtimeMs < cutoff && !isBlobReferenced({ vaultId, blobId })) {
                  fs.unlinkSync(full);
                  removedBlobs += 1;
                }
              } catch { /* ignore race */ }
            }
          }
        }
      }
      return { removedVersions, removedBlobs };
    },
  };
}
