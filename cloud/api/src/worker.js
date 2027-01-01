import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Queue, Worker } from 'bullmq';
import { loadConfig } from './config.js';
import { CloudError } from './errors.js';
import { createPostgresClient } from './db/client.js';
import { createDrizzleAuthRepository } from './db/repositories/auth-repository.js';
import { createDrizzleVaultRepository } from './db/repositories/vault-repository.js';
import { createS3NoteObjectStore } from './adapters/s3-note-object-store.js';
import { createS3ModelsStore } from './adapters/s3-models-store.js';
import { TINYASR_PRELOAD_FILES } from './asr/catalog.js';
import { createAsrModelsService } from './asr/service.js';
import { createBullRedisConnection, createRedisClients } from './adapters/redis-client.js';
import { createRedisLockSessionStore } from './adapters/redis-lock-session-store.js';
import { createRedisPubSub } from './adapters/redis-pubsub.js';
import { createVaultEventBus } from './vault/events.js';
import { createVaultService } from './vault/service.js';
import { detectOcrAvailability, extractAttachmentText } from './vault/ocr.js';
import { buildThumbCacheKey, generateAttachmentThumbnail } from './vault/thumbnails.js';
import {
  MAINTENANCE_QUEUE,
  OCR_CAPABILITIES_KEY,
  OCR_QUEUE,
  THUMB_QUEUE,
  WORKER_HEARTBEAT_KEY,
} from './jobs/queue.js';

const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_TTL_SECONDS = 45;
const REMINDER_EVERY_MS = 60_000;
const GC_EVERY_MS = 6 * 60 * 60 * 1000;

function parseHealthPort(env) {
  const raw = env.CLOUD_WORKER_HEALTH_PORT;
  if (raw === undefined || raw === '') return 8002;
  if (!/^\d+$/.test(raw)) {
    throw new CloudError(500, 'invalid_worker_port', 'CLOUD_WORKER_HEALTH_PORT must be an integer between 0 and 65535');
  }
  const port = Number(raw);
  if (port > 65535) {
    throw new CloudError(500, 'invalid_worker_port', 'CLOUD_WORKER_HEALTH_PORT must be an integer between 0 and 65535');
  }
  return port;
}

export async function startWorker(env = process.env, { clock = () => Date.now() } = {}) {
  const config = loadConfig(env);
  if (!config.databaseUrl || !config.redisUrl || !config.s3) {
    throw new CloudError(
      500,
      'worker_config_missing',
      'Worker requires CLOUD_DATABASE_URL, CLOUD_REDIS_URL, and CLOUD_S3_* configuration',
    );
  }
  const healthPort = parseHealthPort(env);
  const healthHost = String(env.CLOUD_WORKER_HEALTH_HOST || '0.0.0.0').trim() || '0.0.0.0';
  const instanceId = String(env.CLOUD_INSTANCE_ID || `worker-${randomUUID().slice(0, 8)}`).trim();

  const pgClient = createPostgresClient({ connectionString: config.databaseUrl, max: 10 });
  const s3Store = createS3NoteObjectStore(config.s3);
  const s3ModelsStore = config.s3Models ? createS3ModelsStore(config.s3Models) : null;
  const redisClients = createRedisClients({ url: config.redisUrl });
  const pubsub = createRedisPubSub({ command: redisClients.command, subscriber: redisClients.subscriber });
  const lockSessionStore = createRedisLockSessionStore({ redis: redisClients.command });

  const ocrConn = createBullRedisConnection(config.redisUrl);
  const thumbConn = createBullRedisConnection(config.redisUrl);
  const maintWorkerConn = createBullRedisConnection(config.redisUrl);
  const maintQueueConn = createBullRedisConnection(config.redisUrl);
  for (const conn of [ocrConn, thumbConn, maintWorkerConn, maintQueueConn]) {
    conn.on('error', () => {});
  }

  let ocrWorker = null;
  let thumbWorker = null;
  let maintWorker = null;
  let maintQueue = null;
  let healthServer = null;
  let heartbeatTimer = null;
  let asrSeedPromise = null;
  const asrAbort = new AbortController();
  const asrSeedState = {
    status: config.asrPreload && s3ModelsStore ? 'pending' : 'disabled',
    bucket: s3ModelsStore?.bucketName || 'models',
    total: TINYASR_PRELOAD_FILES.length,
    cached: 0,
  };

  async function cleanup() {
    asrAbort.abort();
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (healthServer) {
      await new Promise((resolve) => {
        healthServer.close(() => resolve());
        healthServer.closeAllConnections?.();
      });
    }
    if (asrSeedPromise) {
      await Promise.allSettled([asrSeedPromise]);
    }
    await Promise.allSettled([
      ocrWorker?.close(),
      thumbWorker?.close(),
      maintWorker?.close(),
      maintQueue?.close(),
    ]);
    await Promise.allSettled([
      ocrConn.quit().catch(() => ocrConn.disconnect()),
      thumbConn.quit().catch(() => thumbConn.disconnect()),
      maintWorkerConn.quit().catch(() => maintWorkerConn.disconnect()),
      maintQueueConn.quit().catch(() => maintQueueConn.disconnect()),
    ]);
    await pubsub.close();
    await redisClients.close();
    s3ModelsStore?.close();
    s3Store.close();
    await pgClient.close();
  }

  try {
    await pgClient.migrate();
    await s3Store.ensureBucket();
    if (s3ModelsStore) {
      await s3ModelsStore.ensureBucket();
    }
    await redisClients.ping();

    const authRepo = createDrizzleAuthRepository(pgClient);
    const vaultRepo = createDrizzleVaultRepository(pgClient, { lockSessionStore });
    const eventBus = createVaultEventBus({ pubsub, instanceId });
    const vaultService = createVaultService({
      repo: vaultRepo,
      authRepo,
      objects: s3Store,
      clock,
      generateId: randomUUID,
      eventBus,
      onDiagnostic: (code) => console.error(`monos-cloud-worker diagnostic [${code}]`),
    });

    const availability = await detectOcrAvailability({ force: true });
    const writeHeartbeat = async () => {
      try {
        await redisClients.command
          .pipeline()
          .set(OCR_CAPABILITIES_KEY, JSON.stringify(availability), 'EX', HEARTBEAT_TTL_SECONDS)
          .set(WORKER_HEARTBEAT_KEY, JSON.stringify({ instanceId, at: clock(), ocr: availability }), 'EX', HEARTBEAT_TTL_SECONDS)
          .exec();
      } catch {
        // transient redis error retried on next tick
      }
    };
    await writeHeartbeat();
    heartbeatTimer = setInterval(() => {
      void writeHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    ocrWorker = new Worker(
      OCR_QUEUE,
      async (job) => {
        const { vaultId, blobId, name, mime } = job.data || {};
        if (!vaultId || !blobId) return { status: 'skipped' };
        if (await vaultRepo.getAttachmentText({ vaultId, blobId })) return { status: 'cached' };
        const buffer = await s3Store.getBlob({ vaultId, blobId });
        if (!buffer) return { status: 'missing' };
        const result = await extractAttachmentText({ buffer, name, mime, availability });
        if (result.status !== 'skipped' && result.status !== 'unavailable') {
          await vaultRepo.upsertAttachmentText({
            vaultId,
            blobId,
            text: result.text,
            status: result.status,
            now: clock(),
          });
        }
        return { status: result.status, chars: result.text?.length || 0 };
      },
      { connection: ocrConn, concurrency: 2 },
    );

    thumbWorker = new Worker(
      THUMB_QUEUE,
      async (job) => {
        const { vaultId, blobId, modified = 0, name, width } = job.data || {};
        if (!vaultId || !blobId || !name) return { kind: 'original' };
        const key = buildThumbCacheKey({ blobId, modified, width });
        const existing = await s3Store.getThumb({ vaultId, key });
        if (existing) return { kind: 'resized', cached: true, width };
        const res = await generateAttachmentThumbnail({
          readBuffer: () => s3Store.getBlob({ vaultId, blobId }),
          name,
          width,
        });
        if (res.kind === 'resized' && res.data) {
          await s3Store.putThumb({ vaultId, key, data: res.data });
          return { kind: 'resized', cached: false, width: res.width };
        }
        return { kind: res.kind };
      },
      { connection: thumbConn, concurrency: 4 },
    );

    maintWorker = new Worker(
      MAINTENANCE_QUEUE,
      async (job) => {
        if (job.name === 'reminders') {
          return vaultService.checkDueReminders();
        }
        if (job.name === 'gc') {
          const result = await vaultService.runGarbageCollection();
          const cleaned = Number(result?.removedExpiredBlobs || 0)
            + Number(result?.removedVersions || 0)
            + Number(result?.removedBlobs || 0)
            + Number(result?.removedThumbs || 0)
            + Number(result?.authPruned?.removedSessions || 0)
            + Number(result?.authPruned?.removedCodes || 0)
            + Number(result?.authPruned?.removedOAuthCodes || 0)
            + Number(result?.authPruned?.removedOAuthTokens || 0)
            + Number(result?.authPruned?.removedOAuthClients || 0);
          if (cleaned > 0) {
            process.stdout.write(`${JSON.stringify({ ts: new Date(clock()).toISOString(), level: 'info', event: 'worker_gc', instanceId, ...result })}\n`);
          }
          return result;
        }
        return { skipped: true };
      },
      { connection: maintWorkerConn, concurrency: 1 },
    );

    for (const w of [ocrWorker, thumbWorker, maintWorker]) {
      w.on('error', () => {
        console.error('monos-cloud-worker queue error');
      });
    }

    maintQueue = new Queue(MAINTENANCE_QUEUE, { connection: maintQueueConn });
    await maintQueue.upsertJobScheduler('monos-reminders-scheduler', { every: REMINDER_EVERY_MS }, { name: 'reminders' });
    await maintQueue.upsertJobScheduler('monos-gc-scheduler', { every: GC_EVERY_MS }, { name: 'gc' });

    healthServer = http.createServer(async (req, res) => {
      if (req.url === '/health') {
        try {
          await Promise.all([pgClient.ping(), redisClients.ping(), s3Store.ping()]);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', instanceId, ocr: availability, asrModels: asrSeedState }));
        } catch {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'not_ready' }));
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve, reject) => {
      healthServer.once('error', reject);
      healthServer.listen(healthPort, healthHost, () => {
        healthServer.removeListener('error', reject);
        resolve();
      });
    });

    if (config.asrPreload && s3ModelsStore) {
      const asrService = createAsrModelsService({ modelsStore: s3ModelsStore });
      asrSeedPromise = (async () => {
        const delays = [0, 5000, 15000];
        for (let attempt = 0; attempt < delays.length; attempt += 1) {
          if (asrAbort.signal.aborted) return;
          if (delays[attempt] > 0) {
            await new Promise((resolve) => {
              const t = setTimeout(resolve, delays[attempt]);
              t.unref?.();
              asrAbort.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
            });
          }
          if (asrAbort.signal.aborted) return;
          asrSeedState.status = 'seeding';
          const result = await asrService.seedAll({
            signal: asrAbort.signal,
            onProgress: ({ name, status, code }) => {
              if (status === 'cached' || status === 'uploaded') {
                asrSeedState.cached = Math.min(asrSeedState.total, asrSeedState.cached + 1);
              } else if (status === 'failed') {
                console.error(`monos-cloud-worker asr-models failed item=${name} code=${code || 'error'}`);
              }
            },
          });
          if (asrAbort.signal.aborted) return;
          const okCount = result.alreadyPresent + result.uploaded;
          asrSeedState.cached = okCount;
          if (result.failed.length === 0) {
            asrSeedState.status = 'ready';
            console.log(`monos-cloud-worker asr-models ready (${okCount}/${result.total}, bucket=${asrSeedState.bucket}, uploaded=${result.uploaded})`);
            return;
          }
          asrSeedState.status = 'degraded';
          asrSeedState.cached = 0;
        }
        if (!asrAbort.signal.aborted) {
          console.error(`monos-cloud-worker asr-models incomplete (bucket=${asrSeedState.bucket})`);
        }
      })().catch(() => {
        if (!asrAbort.signal.aborted) {
          asrSeedState.status = 'degraded';
          console.error(`monos-cloud-worker asr-models error (bucket=${asrSeedState.bucket})`);
        }
      });
    }

    const boundPort = healthServer.address().port;
    let stopPromise = null;
    const stop = () => {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        vaultService.stopBackgroundJobs?.();
        eventBus.close();
        await cleanup();
      })();
      return stopPromise;
    };

    return {
      instanceId,
      ocr: availability,
      healthPort: boundPort,
      healthUrl: `http://${healthHost === '0.0.0.0' ? '127.0.0.1' : healthHost}:${boundPort}/health`,
      stop,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

const invokedAsScript = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedAsScript) {
  startWorker(process.env).then(
    (handle) => {
      console.log(`monos-cloud-worker ready (${handle.instanceId}) health=${handle.healthUrl}`);
      let shuttingDown = false;
      const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        try {
          await handle.stop();
          process.exit(0);
        } catch {
          process.exit(1);
        }
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    },
    (err) => {
      if (err instanceof CloudError) {
        console.error(`monos-cloud-worker refused to start [${err.code}]`);
      } else {
        console.error('monos-cloud-worker refused to start [internal_error]');
      }
      process.exitCode = 1;
    },
  );
}
