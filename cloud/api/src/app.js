import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { CloudError, errorHandler } from './errors.js';
import { isLoadedConfig } from './config.js';
import { requireOwner, requireSession, requireVerified } from './auth/middleware.js';
import { createAuthRouter } from './auth/routes.js';
import { createAuthService } from './auth/service.js';
import { createVaultRouter } from './vault/routes.js';
import { createVaultService } from './vault/service.js';
import { createVaultEventBus, runWithEventClientId } from './vault/events.js';
import { createAsrRouter } from './asr/routes.js';
import { createAsrModelsService } from './asr/service.js';
import { createMcpManagementRouter } from './mcp/routes.js';
import { canonicalOrigin, createMcpOAuthRouter, createMcpWellKnownRouter } from './mcp/oauth.js';
import { createCloudMcpMiddleware } from './mcp/runtime.js';
import { createCloudClipRouter } from './vault/clip.js';
import { createCustomDomainMiddleware, createPublicShareRouter } from './vault/share.js';
import { createInboundEmailRouter } from './vault/inbound-email.js';
import { createCollabHub } from './vault/collab.js';
import {
  createMetricsRegistry,
  createObservabilityMiddleware,
  createSafeErrorLogger,
} from './http/observability.js';
import { createIdempotencyMiddleware } from './http/idempotency.js';
import { buildOpenApiDocument } from './http/openapi.js';
import {
  createDynamicCompressionMiddleware,
  createPrecompressedStaticMiddleware,
  sendPrecompressedFile,
} from './http-compression.js';

function buildSpaCsp(config) {
  const wsOrigins = (Array.isArray(config?.allowedOrigins) ? config.allowedOrigins : [])
    .map((o) => String(o || '').trim().replace(/^http/i, 'ws'))
    .filter((o) => /^wss?:\/\//i.test(o))
    .join(' ');
  return `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'${wsOrigins ? ` ${wsOrigins}` : ''}; frame-ancestors 'none'; base-uri 'self'; object-src 'none'`;
}

// Auth request bodies are small (emails, passwords, one-time codes); note
// bodies carry whole Markdown documents and arrive with their own larger limit.
const JSON_BODY_LIMIT = '10kb';
const NOTE_JSON_BODY_LIMIT = '20mb';
const PARITY_JSON_BODY_LIMIT = '2mb';
const BINARY_UPLOAD_LIMIT = '50mb';

// Composition contract for adapters. Every repo, mailer, rate-limit store,
// vault repository, and note object store declares a boolean isMemoryAdapter
// marker: support memory adapters declare true (Tasks 3 and 6), production
// adapters declare false. Unmarked or non-boolean markers are refused in every
// environment; production additionally refuses memory adapters. The guard keys
// on the declared marker only, so it never imports the support modules
// themselves. Task 8 extends this same guard.
function assertAdapterContract({ repo, mailer, rateLimitStore, vaultRepo, noteObjects, modelsStore }, config) {
  for (const [name, adapter] of Object.entries({ repo, mailer, rateLimitStore, vaultRepo, noteObjects })) {
    if (typeof adapter?.isMemoryAdapter !== 'boolean') {
      throw new CloudError(
        500,
        'invalid_adapter_contract',
        `${name} must declare a boolean isMemoryAdapter marker`,
      );
    }
    if (config.isProduction && adapter.isMemoryAdapter) {
      throw new CloudError(
        500,
        'development_adapters_forbidden',
        `NODE_ENV=production refuses the development ${name} adapter`,
      );
    }
  }
  if (modelsStore !== null && modelsStore !== undefined) {
    if (typeof modelsStore?.isMemoryAdapter !== 'boolean') {
      throw new CloudError(
        500,
        'invalid_adapter_contract',
        'modelsStore must declare a boolean isMemoryAdapter marker',
      );
    }
    if (config.isProduction && modelsStore.isMemoryAdapter) {
      throw new CloudError(
        500,
        'development_adapters_forbidden',
        'NODE_ENV=production refuses the development modelsStore adapter',
      );
    }
  }
}

export function createApp(args) {
  const {
    repo,
    mailer,
    rateLimitStore,
    vaultRepo,
    noteObjects,
    modelsStore = null,
    config,
    clock = () => Date.now(),
    staticDir = config?.staticDir || '',
    pubsub = null,
    redis = null,
    instanceId = randomUUID().slice(0, 12),
    readinessCheck = null,
    jobClient = null,
    logger = null,
    logRequests,
  } = args ?? {};
  // Fail closed: only a config produced by loadConfig establishes production
  // state. An omitted, forged, or tampered config is refused before any
  // adapter is trusted or any listener could open.
  if (!isLoadedConfig(config)) {
    throw new CloudError(500, 'invalid_config', 'createApp requires a config produced by loadConfig()');
  }
  assertAdapterContract({ repo, mailer, rateLimitStore, vaultRepo, noteObjects, modelsStore }, config);

  const shouldLogRequests = logRequests !== undefined
    ? Boolean(logRequests)
    : (config.isProduction || process.env.CLOUD_LOG_REQUESTS === '1');
  const metrics = createMetricsRegistry({ instanceId, clock });
  const logError = createSafeErrorLogger({ instanceId, isProduction: config.isProduction, logger });
  const idempotency = createIdempotencyMiddleware({ redis, clock });

  const app = express();
  app.locals.metrics = metrics;
  app.locals.logError = logError;
  app.disable('x-powered-by');
  if (config.trustProxy) {
    app.set('trust proxy', config.trustProxy);
  }
  app.use(createObservabilityMiddleware({
    instanceId,
    isProduction: config.isProduction,
    logRequests: shouldLogRequests,
    logger,
    metrics,
  }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    if (config.isProduction) {
      res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
  app.use((req, res, next) => {
    const clientId = String(req.get('x-monos-client-id') || '').trim().slice(0, 64);
    if (!clientId) return next();
    return runWithEventClientId(clientId, () => next());
  });
  app.use(createDynamicCompressionMiddleware());
  // Mount dedicated body parsers before the global 10kb JSON parser:
  // - attachments POST streams multipart/binary bodies straight to disk (JSON routes still parse up to 2mb)
  // - backup accepts raw/multipart binary uploads up to 50mb
  // - notes JSON bodies accept up to 20mb
  // - parity JSON surfaces accept up to 2mb
  // - auth and unknown API routes retain the strict 10kb limit
  app.use('/mcp', express.json({ limit: NOTE_JSON_BODY_LIMIT }));
  app.use('/oauth', express.urlencoded({ extended: false, limit: '32kb' }));
  app.use('/oauth', express.json({ limit: '32kb' }));
  app.use('/api/cloud/clip', express.json({ limit: NOTE_JSON_BODY_LIMIT }));
  app.use('/api/cloud/inbound-email', express.json({ limit: NOTE_JSON_BODY_LIMIT }));
  app.use('/api/cloud/attachments', express.json({ limit: PARITY_JSON_BODY_LIMIT }));
  app.use('/api/cloud/backup', express.raw({
    type: [
      'multipart/form-data',
      'application/zip',
      'application/x-zip-compressed',
      'application/x-tar',
      'application/tar',
      'application/xml',
      'text/xml',
      'application/octet-stream',
    ],
    limit: BINARY_UPLOAD_LIMIT,
  }));
  app.use('/api/cloud/notes', express.json({ limit: NOTE_JSON_BODY_LIMIT }));
  for (const prefix of ['/api/cloud/templates', '/api/cloud/saved-searches', '/api/cloud/preferences', '/api/cloud/search', '/api/cloud/folders', '/api/cloud/tags', '/api/cloud/print', '/api/cloud/push', '/api/cloud/shares', '/api/cloud/shared', '/api/cloud/shared-notes', '/api/cloud/notifications', '/api/cloud/ocr']) {
    app.use(prefix, express.json({ limit: PARITY_JSON_BODY_LIMIT }));
  }
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  // Intercept custom domains bound to published sections before API/SPA routes.
  const customDomainMiddleware = createCustomDomainMiddleware({ vaultRepo, objects: noteObjects, config, clock, rateLimitStore });
  app.use(customDomainMiddleware);

  // Expose the already validated explicit store for the auth router. No
  // default store is instantiated here: composition without an explicit store
  // already failed the adapter guard above.
  app.locals.rateLimitStore = rateLimitStore;

  // Task 7 has exactly one service and one router per app. The same clock is
  // passed to the service, requireSession (inside the router), and every
  // limiter; no adapter or clock fallback is selected behind this boundary.
  const service = createAuthService({
    repo,
    mailer,
    config,
    clock,
    onUserSessionsRevoked: ({ userId }) => vaultRepo.clearLockSessionsForUser?.({ userId }),
  });
  const authRouter = createAuthRouter({
    service,
    repo,
    config,
    rateLimitStore: app.locals.rateLimitStore,
    clock,
    onSessionRevoked: ({ sessionKey }) => vaultRepo.clearLockSessionsForSession?.({ sessionKey }),
  });
  app.use('/api/cloud/auth', authRouter);

  // The vault boundary composes the same way: explicit Task 1 adapters, the
  // shared clock, fresh UUIDs from crypto.randomUUID, and a fixed leak-free
  // diagnostic for best-effort orphan cleanup failures.
  const eventBus = createVaultEventBus({ pubsub, instanceId });
  const thumbCacheDir = !jobClient && config.dataDir ? path.join(config.dataDir, 'thumbs') : '';
  const uploadTempDir = config.dataDir ? path.join(config.dataDir, 'uploads') : '';
  let collabHub = null;
  const reservedHosts = (Array.isArray(config?.allowedOrigins) ? config.allowedOrigins : [])
    .map((entry) => {
      try { return new URL(entry).hostname.toLowerCase(); } catch { return ''; }
    })
    .filter(Boolean);
  const vaultService = createVaultService({
    repo: vaultRepo,
    authRepo: repo,
    objects: noteObjects,
    clock,
    generateId: randomUUID,
    eventBus,
    jobClient,
    thumbCacheDir,
    uploadTempDir,
    reservedHosts,
    onCommentsChanged: (vaultId, noteId) => collabHub?.notifyCommentsChanged(vaultId, noteId),
    onTitleChanged: (vaultId, noteId, title) => collabHub?.notifyTitleChanged(vaultId, noteId, title),
    onDiagnostic: (code) => console.error(`monos-cloud-api vault diagnostic [${code}]`),
  });
  collabHub = createCollabHub({ repo, vaultRepo, vaultService, config, clock, pubsub, redis, instanceId });
  const clipRouter = createCloudClipRouter({ repo, vaultService, config, clock, rateLimitStore, idempotency });
  app.use('/api/cloud/clip', clipRouter);
  const inboundEmailRouter = createInboundEmailRouter({ repo, vaultRepo, vaultService, config, clock, rateLimitStore });
  app.use('/api/cloud/inbound-email', inboundEmailRouter);
  const vaultRouter = createVaultRouter({ service: vaultService, repo, config, clock, eventBus, idempotency });
  app.use('/api/cloud', vaultRouter);
  const asrService = modelsStore ? createAsrModelsService({ modelsStore }) : null;
  const asrRouter = createAsrRouter({ asrService, repo, clock });
  app.use('/api/cloud/asr', asrRouter);
  const publicShareRouter = createPublicShareRouter({ vaultRepo, objects: noteObjects, config, clock, rateLimitStore });
  app.use('/s', publicShareRouter);
  app.locals.attachCollab = (server) => collabHub.attachToServer(server);
  app.locals.closeCollab = () => collabHub.close();
  app.locals.closeEvents = () => {
    vaultService.stopBackgroundJobs?.();
    collabHub.close();
    eventBus.close();
  };
  app.locals.runGarbageCollection = () => vaultService.runGarbageCollection();
  app.locals.checkDueReminders = () => vaultService.checkDueReminders();

  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const fingerprints = Array.isArray(config.androidSha256CertFingerprints)
      ? config.androidSha256CertFingerprints
      : [];
    const payload = fingerprints.length > 0
      ? [{
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: config.androidPackageName || 'monster.blinov.monos',
            sha256_cert_fingerprints: fingerprints,
          },
        }]
      : [];
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json(payload);
  });

  const mcpWellKnownRouter = createMcpWellKnownRouter({ config });
  app.use('/.well-known', mcpWellKnownRouter);

  const mcpOAuthRouter = createMcpOAuthRouter({
    repo,
    authService: service,
    config,
    rateLimitStore: app.locals.rateLimitStore,
    clock,
  });
  app.use('/oauth', mcpOAuthRouter);

  const mcpManagementRouter = createMcpManagementRouter({ repo, config, clock });
  app.use('/api/cloud/mcp', mcpManagementRouter);

  const mcpRuntime = createCloudMcpMiddleware({ repo, vaultService, config, clock, rateLimitStore, metrics });
  app.all('/mcp', mcpRuntime.middleware);
  app.locals.closeMcp = mcpRuntime.close;

  app.get('/api/cloud/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/cloud/ready', async (req, res) => {
    if (typeof readinessCheck !== 'function') {
      res.json({ status: 'ready', instanceId });
      return;
    }
    try {
      await readinessCheck();
      res.json({ status: 'ready', instanceId });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });

  app.get(
    '/api/cloud/metrics',
    requireSession(repo, { clock }),
    requireVerified(),
    requireOwner(),
    (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const wantsProm = req.query?.format === 'prometheus'
        || String(req.get('accept') || '').toLowerCase().includes('text/plain');
      if (wantsProm) {
        res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
        res.send(metrics.toPrometheus());
        return;
      }
      res.json(metrics.snapshot());
    },
  );

  app.get('/api/cloud/openapi.json', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(buildOpenApiDocument({ origin: canonicalOrigin(req, config) }));
  });

  // Every other /api route is a JSON 404 rather than an HTML error page.
  app.use('/api', (req, res, next) => {
    next(new CloudError(404, 'not_found', 'Not found'));
  });

  const spaCsp = buildSpaCsp(config);
  // Optional production static Cloud SPA serving (dist-cloud/cloud.html).
  if (staticDir) {
    const resolvedStatic = path.resolve(staticDir);
    const cloudHtmlPath = path.join(resolvedStatic, 'cloud.html');
    if (fs.existsSync(cloudHtmlPath)) {
      app.use(createPrecompressedStaticMiddleware(resolvedStatic, { csp: spaCsp }));
      app.use('/assets', express.static(path.join(resolvedStatic, 'assets'), {
        fallthrough: true,
        immutable: true,
        maxAge: '365d',
      }));
      app.use('/assets', (_req, res) => {
        res.status(404).type('text/plain').send('Not found');
      });
      app.use(express.static(resolvedStatic, {
        index: false,
        fallthrough: true,
        maxAge: '1h',
        setHeaders(res, filePath) {
          if (filePath.endsWith('.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          }
          if (path.basename(filePath) === 'cloud-sw.js' || path.basename(filePath) === 'cloud.html') {
            if (path.basename(filePath) === 'cloud-sw.js') {
              res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            }
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }));
      app.get(/^\/(?!(?:api|mcp|s|oauth|\.well-known)(?:\/|$)).*/, (req, res) => {
        sendPrecompressedFile(req, res, cloudHtmlPath, {
          contentType: 'text/html; charset=utf-8',
          cacheControl: 'no-cache',
          csp: spaCsp,
        });
      });
    }
  }

  app.use(errorHandler);
  return app;
}
