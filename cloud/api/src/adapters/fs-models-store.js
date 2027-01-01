import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CloudError } from '../errors.js';

export function createFsModelsStore({ dir, bucketName = 'models' } = {}) {
  if (!dir || typeof dir !== 'string') {
    throw new CloudError(500, 'invalid_models_store', 'Filesystem models dir is required');
  }
  const rootDir = path.resolve(dir);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;

  function resolveKey(key) {
    if (typeof key !== 'string' || !key || key.includes('\0')) {
      throw new CloudError(400, 'invalid_object_key', 'Invalid model key');
    }
    const target = path.resolve(rootDir, key);
    if (!target.startsWith(rootPrefix)) {
      throw new CloudError(400, 'invalid_object_key', 'Invalid model key');
    }
    return target;
  }

  return {
    isMemoryAdapter: false,
    bucketName,

    async ensureBucket() {
      await fsp.mkdir(rootDir, { recursive: true });
    },

    async headObject(key) {
      const filePath = resolveKey(key);
      try {
        const stat = await fsp.stat(filePath);
        if (!stat.isFile()) return null;
        return { size: stat.size, etag: null, contentType: 'application/octet-stream' };
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },

    async getObjectStream(key) {
      const filePath = resolveKey(key);
      try {
        const stat = await fsp.stat(filePath);
        if (!stat.isFile()) return null;
        return {
          stream: fs.createReadStream(filePath),
          size: stat.size,
          etag: null,
          contentType: 'application/octet-stream',
        };
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },

    async putObject(key, buffer) {
      const filePath = resolveKey(key);
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.${randomUUID()}.tmp`;
      const body = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
      try {
        await fsp.writeFile(tmpPath, body);
        await fsp.rename(tmpPath, filePath);
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => {});
        throw err;
      }
    },

    close() {},
  };
}
