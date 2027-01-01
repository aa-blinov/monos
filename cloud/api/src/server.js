import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { CloudError } from './errors.js';

// The only interface this entry point ever binds: the loopback address. There
// is deliberately no host option, so a development server cannot be exposed to
// the network by configuration. TLS termination is not provided here; a real
// HTTPS deployment is separate infrastructure that does not exist yet.
const LOOPBACK_HOST = '127.0.0.1';

// The exact development opt-in. Memory repository, outbox mailer, and memory
// rate-limit store may be selected only when this variable is exactly '1' and
// the environment is not production; every other value refuses startup.
const DEV_ADAPTERS_OPT_IN_NAME = 'CLOUD_ALLOW_DEV_ADAPTERS';
const DEV_ADAPTERS_OPT_IN_VALUE = '1';

// Stable, leak-free refusal codes for the entry point. These are startup
// composition failures (status 500, like invalid_config), never per-request
// responses, and their messages are fixed strings that echo no env values.
function devAdaptersNotOptedIn() {
  return new CloudError(
    500,
    'dev_adapters_not_opted_in',
    'Development adapters require the explicit CLOUD_ALLOW_DEV_ADAPTERS=1 opt-in',
  );
}

function productionEntryPointUnavailable() {
  return new CloudError(
    500,
    'production_entry_point_unavailable',
    'Production startup requires CLOUD_DATABASE_URL, CLOUD_REDIS_URL, CLOUD_S3_*, and mail configuration',
  );
}

function invalidCloudPort(detail) {
  return new CloudError(500, 'invalid_cloud_port', detail);
}

function assertValidPort(port) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw invalidCloudPort('port must be an integer between 0 and 65535');
  }
}

// CLOUD_PORT is an optional, documented override for the development listener.
// Unset or empty means the ephemeral default (port 0); any other value must be
// a plain decimal integer in range, so a typo refuses startup instead of
// binding something unexpected.
function parseCloudPort(env) {
  const raw = env.CLOUD_PORT;
  if (raw === undefined || raw === '') {
    return 0;
  }
  if (!/^\d+$/.test(raw)) {
    throw invalidCloudPort('CLOUD_PORT must be an integer between 0 and 65535');
  }
  const port = Number(raw);
  if (port > 65535) {
    throw invalidCloudPort('CLOUD_PORT must be an integer between 0 and 65535');
  }
  return port;
}

// Programmatic composition/start. Every adapter is explicit: createApp's
// authoritative config and adapter guards (invalid_config,
// invalid_adapter_contract, development_adapters_forbidden) run here before
// any listener opens, and this module adds no default, fallback, or hidden
// adapter of its own. The listener binds LOOPBACK_HOST only; port 0 (the
// default) asks the operating system for an ephemeral port.
//
// The returned stop() is idempotent and always releases the listener,
// including fetch keep-alive sockets, so tests and tools leave nothing
// behind. Listening here is a composition mechanic, not a production
// deployment claim: production startup goes through main() below, which
// refuses until real adapters and an HTTPS deployment exist.
export async function startServer({
  repo,
  mailer,
  rateLimitStore,
  vaultRepo,
  noteObjects,
  modelsStore = null,
  config,
  clock = () => Date.now(),
  port = 0,
  host = LOOPBACK_HOST,
  staticDir,
  pubsub = null,
  redis = null,
  instanceId,
  readinessCheck = null,
  jobClient = null,
  disableBackgroundTimers = false,
  onStop,
  onServerError,
} = {}) {
  assertValidPort(port);
  const app = createApp({
    repo,
    mailer,
    rateLimitStore,
    vaultRepo,
    noteObjects,
    modelsStore,
    config,
    clock,
    staticDir,
    pubsub,
    redis,
    instanceId,
    readinessCheck,
    jobClient,
  });

  // M-4: deliberate persistent post-listen lifecycle handling. Every 'error'
  // event is observed — through an injectable observer or a fixed, leak-free
  // diagnostic that never prints the error message, stack, or local path — so
  // no post-listen error is silently swallowed once and then left to crash the
  // process as an uncaught exception. stop() removes this listener as its
  // cleanup policy.
  const handleServerError = (err) => {
    if (typeof onServerError === 'function') {
      onServerError(err);
      return;
    }
    console.error('monos-cloud-api server error [post_listen_error]');
  };

  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, host);
    // Startup-only error listener, swapped for the persistent lifecycle handler
    // atomically the moment listening succeeds, so no post-listen error ever
    // falls into a listener-less gap.
    const onStartupError = (err) => reject(err);
    listener.once('error', onStartupError);
    listener.once('listening', () => {
      listener.removeListener('error', onStartupError);
      listener.on('error', handleServerError);
      if (typeof app.locals?.attachCollab === 'function') app.locals.attachCollab(listener);
      resolve(listener);
    });
  });
  const { port: boundPort } = server.address();
  const base = `http://${host}:${boundPort}`;

  const runLocalTimers = !disableBackgroundTimers && !jobClient;
  const gcTimer = runLocalTimers
    ? setTimeout(() => {
      Promise.resolve(app.locals?.runGarbageCollection?.()).catch(() => {});
    }, 5000)
    : null;
  gcTimer?.unref?.();

  const reminderTimer = runLocalTimers
    ? setInterval(() => {
      Promise.resolve(app.locals?.checkDueReminders?.()).catch(() => {});
    }, 60_000)
    : null;
  reminderTimer?.unref?.();

  // M-3: stop() is idempotent and retryable. The latch is held only around the
  // actual close promise: concurrent or repeated calls share one in-flight
  // close, a failed close clears the latch so it can be retried, and an
  // already-closed server (for example closed externally) is idempotent success.
  let stopPromise = null;
  function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      try {
        if (gcTimer) clearTimeout(gcTimer);
        if (reminderTimer) clearInterval(reminderTimer);
        if (typeof app.locals?.closeCollab === 'function') app.locals.closeCollab();
        if (typeof app.locals?.closeEvents === 'function') app.locals.closeEvents();
        await new Promise((resolve, reject) => {
          server.close((err) => {
            // ERR_SERVER_NOT_RUNNING means the server is already closed.
            if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err);
            else resolve();
          });
          server.closeAllConnections();
        });
        // Cleanup policy: remove the persistent lifecycle listener once closed.
        server.removeListener('error', handleServerError);
        if (typeof app.locals?.closeMcp === 'function') await app.locals.closeMcp();
        if (typeof onStop === 'function') await onStop();
      } catch (err) {
        // A failed close clears the latch so stop() can be retried.
        stopPromise = null;
        throw err;
      }
    })();
    return stopPromise;
  }

  return { app, server, port: boundPort, base, stop };
}

// The CLI composition path. Order matters: every refusal happens before
// listen, and the existing guards stay authoritative.
//
// 1. loadConfig validates the environment; in production it already refuses
//    missing origins/bootstrap secret (missing_production_config) and
//    non-HTTPS origins (invalid_allowed_origins).
// 2. Production never starts from this CLI — even with the development
//    opt-in — because no real repository, mailer, or rate-limit provider and
//    no HTTPS deployment have been selected. No provider is invented and no
//    silent fallback exists.
// 3. Non-production startup selects the support memory/outbox adapters only
//    after the exact CLOUD_ALLOW_DEV_ADAPTERS=1 opt-in.
// 4. CLOUD_PORT is validated, then the support adapters are loaded (only
//    inside this opted-in branch, so production refusal never even imports
//    them) and startServer composes through createApp before listen.
//
// Resolves with the running handle ({ app, server, port, base, stop }) so
// tests and embedders can stop the server; the direct CLI wrapper below turns
// it into a long-running process.
function resolveDefaultStaticDir() {
  const candidate = fileURLToPath(new URL('../../../webui/frontend/dist-cloud', import.meta.url));
  return fs.existsSync(path.join(candidate, 'cloud.html')) ? candidate : '';
}

export async function main(env = process.env) {
  const config = loadConfig(env);
  if (config.isProduction) {
    // Production is stateless and horizontally scalable: it requires PostgreSQL,
    // Redis, S3-compatible object storage, and a real mail transport.
    // The development opt-in is never honored in production.
    if (!config.databaseUrl || !config.redisUrl || !config.s3 || !config.mail) {
      throw productionEntryPointUnavailable();
    }
    const port = parseCloudPort(env);
    const { createPostgresClient } = await import('./db/client.js');
    const { createDrizzleAuthRepository } = await import('./db/repositories/auth-repository.js');
    const { createDrizzleVaultRepository } = await import('./db/repositories/vault-repository.js');
    const { createS3NoteObjectStore } = await import('./adapters/s3-note-object-store.js');
    const { createS3ModelsStore } = await import('./adapters/s3-models-store.js');
    const { createRedisClients } = await import('./adapters/redis-client.js');
    const { createRedisRateLimitStore } = await import('./adapters/redis-rate-limit-store.js');
    const { createRedisLockSessionStore } = await import('./adapters/redis-lock-session-store.js');
    const { createRedisPubSub } = await import('./adapters/redis-pubsub.js');
    const { createBullJobClient } = await import('./jobs/queue.js');
    const { createProductionMailer } = await import('./adapters/production-mailer.js');

    const pgClient = createPostgresClient({ connectionString: config.databaseUrl });
    const s3Store = createS3NoteObjectStore(config.s3);
    const s3ModelsStore = config.s3Models ? createS3ModelsStore(config.s3Models) : null;
    const redisClients = createRedisClients({ url: config.redisUrl });
    const pubsub = createRedisPubSub({ command: redisClients.command, subscriber: redisClients.subscriber });
    const lockSessionStore = createRedisLockSessionStore({ redis: redisClients.command });
    const rateLimitStore = createRedisRateLimitStore({ redis: redisClients.command });
    const jobClient = createBullJobClient({ redisUrl: config.redisUrl, redis: redisClients.command });

    const cleanupResources = async () => {
      await Promise.allSettled([
        jobClient.close(),
        pubsub.close(),
        redisClients.close(),
        pgClient.close(),
      ]);
      s3ModelsStore?.close();
      s3Store.close();
    };

    try {
      await pgClient.migrate();
      await s3Store.ensureBucket();
      if (s3ModelsStore) {
        await s3ModelsStore.ensureBucket();
      }
      await redisClients.ping();
      const staticDir = config.staticDir || resolveDefaultStaticDir();
      const instanceId = String(env.CLOUD_INSTANCE_ID || '').trim() || undefined;
      return await startServer({
        repo: createDrizzleAuthRepository(pgClient),
        mailer: createProductionMailer({
          ...config.mail,
          publicOrigin: config.allowedOrigins[0] || '',
        }),
        rateLimitStore,
        vaultRepo: createDrizzleVaultRepository(pgClient, { lockSessionStore }),
        noteObjects: s3Store,
        modelsStore: s3ModelsStore,
        config,
        port,
        host: config.host,
        staticDir,
        pubsub,
        redis: redisClients.command,
        instanceId,
        jobClient,
        disableBackgroundTimers: true,
        readinessCheck: async () => {
          await Promise.all([pgClient.ping(), redisClients.ping(), s3Store.ping()]);
        },
        onStop: cleanupResources,
      });
    } catch (err) {
      await cleanupResources();
      throw err;
    }
  }
  if (env[DEV_ADAPTERS_OPT_IN_NAME] !== DEV_ADAPTERS_OPT_IN_VALUE) {
    throw devAdaptersNotOptedIn();
  }
  const port = parseCloudPort(env);
  const { createMemoryAuthRepository } = await import('../support/memory-auth-repository.js');
  const { createOutboxMailer } = await import('../support/outbox-mailer.js');
  const { createMemoryRateLimitStore } = await import('../support/memory-rate-limit-store.js');
  const { createMemoryVaultRepository } = await import('../support/memory-vault-repository.js');
  const { createMemoryNoteObjectStore } = await import('../support/memory-note-object-store.js');
  let modelsStore;
  if (config.asrModelsDir) {
    const { createFsModelsStore } = await import('./adapters/fs-models-store.js');
    modelsStore = createFsModelsStore({ dir: config.asrModelsDir });
  } else {
    const { createMemoryModelsStore } = await import('../support/memory-models-store.js');
    modelsStore = createMemoryModelsStore();
  }
  return startServer({
    repo: createMemoryAuthRepository(),
    mailer: createOutboxMailer(),
    rateLimitStore: createMemoryRateLimitStore(),
    vaultRepo: createMemoryVaultRepository(),
    noteObjects: createMemoryNoteObjectStore(),
    modelsStore,
    config,
    port,
  });
}

// CLI main path. Importing this module — in tests or for programmatic
// composition — never opens a listener: main() runs only when this file is
// the direct entry script (what `npm start` executes).
const invokedAsScript = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedAsScript) {
  main(process.env).then(
    (handle) => {
      const mode = process.env.NODE_ENV === 'production'
        ? 'production persistent adapters'
        : 'development adapters, loopback only';
      console.log(`monos-cloud-api listening on ${handle.base} (${mode})`);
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
      // M-1: leak-free refusal output. Only the stable machine-readable code is
      // printed — never err.detail or err.message, which could echo environment
      // values, credentials, or local paths. Anything unexpected is reported
      // generically.
      if (err instanceof CloudError) {
        console.error(`monos-cloud-api refused to start [${err.code}]`);
      } else {
        console.error('monos-cloud-api refused to start [internal_error]');
      }
      process.exitCode = 1;
    },
  );
}
