import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { CloudError } from '../errors.js';

function isNotFound(err) {
  const status = err?.$metadata?.httpStatusCode;
  return status === 404 || err?.name === 'NoSuchKey' || err?.name === 'NotFound' || err?.Code === 'NoSuchKey' || err?.Code === 'NoSuchBucket';
}

export function createS3ModelsStore({
  endpoint = null,
  region = 'us-east-1',
  bucket = 'models',
  accessKeyId,
  secretAccessKey,
  forcePathStyle = Boolean(endpoint),
  client: injectedClient = null,
} = {}) {
  if (!bucket || typeof bucket !== 'string') {
    throw new CloudError(500, 'invalid_models_store', 'S3 models bucket is required');
  }
  const client = injectedClient || new S3Client({
    region: region || 'us-east-1',
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle: Boolean(forcePathStyle),
    credentials: { accessKeyId, secretAccessKey },
  });

  return {
    isMemoryAdapter: false,
    bucketName: bucket,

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

    async headObject(Key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key }));
        return {
          size: Number(res.ContentLength ?? 0),
          etag: res.ETag || null,
          contentType: res.ContentType || 'application/octet-stream',
        };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async getObjectStream(Key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key }));
        return {
          stream: res.Body || null,
          size: Number(res.ContentLength ?? 0),
          etag: res.ETag || null,
          contentType: res.ContentType || 'application/octet-stream',
        };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async putObject(Key, buffer, contentType = 'application/octet-stream') {
      const body = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key,
        Body: body,
        ContentLength: body.length,
        ContentType: contentType,
      }));
    },

    close() {
      client.destroy();
    },
  };
}
