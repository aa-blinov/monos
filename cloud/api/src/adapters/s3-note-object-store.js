import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { CloudError } from '../errors.js';

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

function assertSegment(value, name) {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value)) {
    throw new CloudError(400, 'invalid_object_key', `Invalid ${name}`);
  }
  return value;
}

function isNotFound(err) {
  const status = err?.$metadata?.httpStatusCode;
  return status === 404 || err?.name === 'NoSuchKey' || err?.name === 'NotFound' || err?.Code === 'NoSuchKey' || err?.Code === 'NoSuchBucket';
}

async function bodyToBuffer(body) {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (typeof body.transformToByteArray === 'function') {
    return Buffer.from(await body.transformToByteArray());
  }
  const chunks = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function createS3NoteObjectStore({
  endpoint = null,
  region = 'us-east-1',
  bucket,
  accessKeyId,
  secretAccessKey,
  forcePathStyle = Boolean(endpoint),
  client: injectedClient = null,
} = {}) {
  if (!bucket || typeof bucket !== 'string') {
    throw new CloudError(500, 'invalid_object_store', 'S3 bucket is required');
  }
  const client = injectedClient || new S3Client({
    region: region || 'us-east-1',
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle: Boolean(forcePathStyle),
    credentials: { accessKeyId, secretAccessKey },
  });

  const versionKey = (vaultId, noteId, version) =>
    `vaults/${assertSegment(vaultId, 'vaultId')}/notes/${assertSegment(noteId, 'noteId')}/${assertSegment(version, 'version')}.md`;
  const blobKey = (vaultId, blobId) =>
    `vaults/${assertSegment(vaultId, 'vaultId')}/blobs/${assertSegment(blobId, 'blobId')}`;
  const thumbKey = (vaultId, key) =>
    `vaults/${assertSegment(vaultId, 'vaultId')}/thumbs/${String(key || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 180)}.webp`;

  async function deleteKeys(keys) {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      if (batch.length === 0) continue;
      await client.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }));
    }
  }

  async function listAllObjects(prefix) {
    const items = [];
    let continuationToken = undefined;
    do {
      const res = await client.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }));
      for (const obj of res.Contents || []) items.push(obj);
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);
    return items;
  }

  async function headOrNull(Key) {
    try {
      return await client.send(new HeadObjectCommand({ Bucket: bucket, Key }));
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  return {
    isMemoryAdapter: false,

    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch (err) {
        if (!isNotFound(err)) throw err;
        try {
          await client.send(new CreateBucketCommand({ Bucket: bucket }));
        } catch (createErr) {
          const code = createErr?.name || createErr?.Code || '';
          if (code !== 'BucketAlreadyOwnedByYou' && code !== 'BucketAlreadyExists') throw createErr;
        }
      }
    },

    async ping() {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
      return true;
    },

    async putVersion({ vaultId, noteId, version, content }) {
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: versionKey(vaultId, noteId, version),
        Body: Buffer.from(String(content), 'utf8'),
        ContentType: 'text/markdown; charset=utf-8',
      }));
    },

    async getVersion({ vaultId, noteId, version }) {
      try {
        const res = await client.send(new GetObjectCommand({
          Bucket: bucket,
          Key: versionKey(vaultId, noteId, version),
        }));
        return { content: (await bodyToBuffer(res.Body)).toString('utf8') };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async deleteVersion({ vaultId, noteId, version }) {
      await client.send(new DeleteObjectCommand({
        Bucket: bucket,
        Key: versionKey(vaultId, noteId, version),
      }));
    },

    async deleteAllNoteVersions({ vaultId, noteId }) {
      const prefix = `vaults/${assertSegment(vaultId, 'vaultId')}/notes/${assertSegment(noteId, 'noteId')}/`;
      const items = await listAllObjects(prefix);
      await deleteKeys(items.map((i) => i.Key).filter(Boolean));
    },

    async putBlob({ vaultId, blobId, data }) {
      const Key = blobKey(vaultId, blobId);
      if (await headOrNull(Key)) return;
      const body = Buffer.from(data);
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key,
        Body: body,
        ContentLength: body.length,
        ContentType: 'application/octet-stream',
      }));
    },

    async putBlobFromFile({ vaultId, blobId, tempPath }) {
      const Key = blobKey(vaultId, blobId);
      try {
        if (await headOrNull(Key)) return;
        const stat = await fsp.stat(tempPath);
        await client.send(new PutObjectCommand({
          Bucket: bucket,
          Key,
          Body: fs.createReadStream(tempPath),
          ContentLength: stat.size,
          ContentType: 'application/octet-stream',
        }));
      } finally {
        await fsp.unlink(tempPath).catch(() => {});
      }
    },

    async getBlob({ vaultId, blobId }) {
      try {
        const res = await client.send(new GetObjectCommand({
          Bucket: bucket,
          Key: blobKey(vaultId, blobId),
        }));
        return await bodyToBuffer(res.Body);
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async getBlobMeta({ vaultId, blobId }) {
      const head = await headOrNull(blobKey(vaultId, blobId));
      if (!head) return null;
      return {
        size: Number(head.ContentLength ?? 0),
        mtimeMs: head.LastModified ? head.LastModified.getTime() : 0,
        path: null,
      };
    },

    async createBlobStream({ vaultId, blobId, start, end } = {}) {
      const params = {
        Bucket: bucket,
        Key: blobKey(vaultId, blobId),
      };
      if (Number.isInteger(start) && start >= 0 && Number.isInteger(end) && end >= start) {
        params.Range = `bytes=${start}-${end}`;
      } else if (Number.isInteger(start) && start >= 0) {
        params.Range = `bytes=${start}-`;
      }
      try {
        const res = await client.send(new GetObjectCommand(params));
        return res.Body || null;
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async deleteBlob({ vaultId, blobId }) {
      await client.send(new DeleteObjectCommand({
        Bucket: bucket,
        Key: blobKey(vaultId, blobId),
      }));
    },

    async getThumb({ vaultId, key }) {
      try {
        const res = await client.send(new GetObjectCommand({
          Bucket: bucket,
          Key: thumbKey(vaultId, key),
        }));
        return await bodyToBuffer(res.Body);
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async putThumb({ vaultId, key, data }) {
      const body = Buffer.from(data);
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: thumbKey(vaultId, key),
        Body: body,
        ContentLength: body.length,
        ContentType: 'image/webp',
      }));
    },

    async purgeOldThumbnails({ maxAgeMs = 30 * 24 * 60 * 60 * 1000 } = {}) {
      const cutoff = Date.now() - maxAgeMs;
      const items = await listAllObjects('vaults/');
      const expired = items
        .filter((obj) => obj.Key?.includes('/thumbs/') && obj.LastModified && obj.LastModified.getTime() < cutoff)
        .map((obj) => obj.Key);
      await deleteKeys(expired);
      return expired.length;
    },

    async sweepOrphans({ isVersionReferenced, isBlobReferenced, minAgeMs = 5 * 60 * 1000 } = {}) {
      const cutoff = Date.now() - minAgeMs;
      const items = await listAllObjects('vaults/');
      const toDelete = [];
      let removedVersions = 0;
      let removedBlobs = 0;
      for (const obj of items) {
        const key = obj.Key || '';
        const modified = obj.LastModified ? obj.LastModified.getTime() : Date.now();
        if (modified >= cutoff) continue;
        const verMatch = /^vaults\/([^/]+)\/notes\/([^/]+)\/([^/]+)\.md$/.exec(key);
        if (verMatch && typeof isVersionReferenced === 'function') {
          if (!isVersionReferenced({ vaultId: verMatch[1], noteId: verMatch[2], version: verMatch[3] })) {
            toDelete.push(key);
            removedVersions += 1;
          }
          continue;
        }
        const blobMatch = /^vaults\/([^/]+)\/blobs\/([^/]+)$/.exec(key);
        if (blobMatch && typeof isBlobReferenced === 'function') {
          if (!isBlobReferenced({ vaultId: blobMatch[1], blobId: blobMatch[2] })) {
            toDelete.push(key);
            removedBlobs += 1;
          }
        }
      }
      await deleteKeys(toDelete);
      return { removedVersions, removedBlobs };
    },

    close() {
      client.destroy();
    },
  };
}
