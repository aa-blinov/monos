import { Queue, QueueEvents } from 'bullmq';
import { createBullRedisConnection } from '../adapters/redis-client.js';
import { isOcrCandidate } from '../vault/ocr.js';
import { clampThumbWidth } from '../vault/thumbnails.js';

export const OCR_QUEUE = 'monos-ocr';
export const THUMB_QUEUE = 'monos-thumb';
export const MAINTENANCE_QUEUE = 'monos-maintenance';
export const OCR_CAPABILITIES_KEY = 'monos:worker:ocr-capabilities';
export const WORKER_HEARTBEAT_KEY = 'monos:worker:heartbeat';

function safeJobId(...parts) {
  return parts
    .map((p) => String(p ?? '').replace(/[^A-Za-z0-9_-]/g, '_'))
    .join('_')
    .slice(0, 200);
}

/**
 * Distributed BullMQ job producer used by stateless API replicas.
 * Heavy OCR, thumbnail rendering, due-date reminders, and GC execute
 * exclusively in the dedicated worker process (`src/worker.js`).
 */
export function createBullJobClient({ redisUrl, redis, thumbTimeoutMs = 15_000 } = {}) {
  if (!redisUrl || !redis) {
    throw new Error('createBullJobClient requires redisUrl and redis command client');
  }
  const ocrConn = createBullRedisConnection(redisUrl);
  const thumbConn = createBullRedisConnection(redisUrl);
  const eventsConn = createBullRedisConnection(redisUrl);
  ocrConn.on('error', () => {});
  thumbConn.on('error', () => {});
  eventsConn.on('error', () => {});

  const ocrQueue = new Queue(OCR_QUEUE, { connection: ocrConn });
  const thumbQueue = new Queue(THUMB_QUEUE, { connection: thumbConn });
  const thumbEvents = new QueueEvents(THUMB_QUEUE, { connection: eventsConn });
  const eventsReady = thumbEvents.waitUntilReady();
  eventsReady.catch(() => {});

  let closed = false;

  async function enqueueOcr({ vaultId, blobId, name, mime }) {
    if (closed || !vaultId || !blobId || !isOcrCandidate(name, mime)) return false;
    await ocrQueue.add(
      'extract',
      { vaultId, blobId, name, mime },
      {
        jobId: safeJobId('ocr', vaultId, blobId),
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 200 },
      },
    );
    return true;
  }

  async function requestThumbnail({ vaultId, blobId, modified = 0, name, width }) {
    if (closed) return { kind: 'original' };
    const safeWidth = clampThumbWidth(width);
    await eventsReady;
    const job = await thumbQueue.add(
      'render',
      { vaultId, blobId, modified: Number(modified || 0), name, width: safeWidth },
      {
        jobId: safeJobId('thumb', vaultId, blobId, modified || 0, safeWidth),
        attempts: 2,
        backoff: { type: 'fixed', delay: 500 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
    const result = await job.waitUntilFinished(thumbEvents, thumbTimeoutMs);
    return result && typeof result === 'object' ? result : { kind: 'original' };
  }

  async function prewarmThumbnail({ vaultId, blobId, modified = 0, name, width = 480 }) {
    if (closed || !vaultId || !blobId || !name) return false;
    const safeWidth = clampThumbWidth(width);
    await thumbQueue.add(
      'render',
      { vaultId, blobId, modified: Number(modified || 0), name, width: safeWidth },
      {
        jobId: safeJobId('thumb', vaultId, blobId, modified || 0, safeWidth),
        attempts: 2,
        backoff: { type: 'fixed', delay: 500 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
    return true;
  }

  async function getOcrCapabilities() {
    try {
      const raw = await redis.get(OCR_CAPABILITIES_KEY);
      if (!raw) return { pdf: false, image: false };
      const parsed = JSON.parse(raw);
      return { pdf: Boolean(parsed?.pdf), image: Boolean(parsed?.image) };
    } catch {
      return { pdf: false, image: false };
    }
  }

  async function getPendingOcrCount({ vaultId }) {
    try {
      const jobs = await ocrQueue.getJobs(['waiting', 'active', 'delayed', 'prioritized'], 0, 500);
      let count = 0;
      for (const job of jobs) {
        if (job?.data?.vaultId === vaultId) count += 1;
      }
      return count;
    } catch {
      return 0;
    }
  }

  async function close() {
    if (closed) return;
    closed = true;
    await Promise.allSettled([
      thumbEvents.close(),
      ocrQueue.close(),
      thumbQueue.close(),
    ]);
    await Promise.allSettled([
      eventsConn.quit().catch(() => eventsConn.disconnect()),
      ocrConn.quit().catch(() => ocrConn.disconnect()),
      thumbConn.quit().catch(() => thumbConn.disconnect()),
    ]);
  }

  return {
    isMemoryAdapter: false,
    enqueueOcr,
    requestThumbnail,
    prewarmThumbnail,
    getOcrCapabilities,
    getPendingOcrCount,
    close,
  };
}
