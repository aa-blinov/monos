import { Readable } from 'node:stream';

export function createMemoryModelsStore({ bucketName = 'models' } = {}) {
  const objects = new Map();

  return {
    isMemoryAdapter: true,
    bucketName,

    async ensureBucket() {},

    async headObject(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        size: entry.data.length,
        etag: null,
        contentType: entry.contentType,
      };
    },

    async getObjectStream(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        stream: Readable.from(Buffer.from(entry.data)),
        size: entry.data.length,
        etag: null,
        contentType: entry.contentType,
      };
    },

    async putObject(key, buffer, contentType = 'application/octet-stream') {
      objects.set(key, {
        data: Buffer.from(buffer),
        contentType,
      });
    },

    close() {
      objects.clear();
    },
  };
}
