import express from 'express';
import { CloudError, errorHandler } from './errors.js';
import { isLoadedConfig } from './config.js';
import { createAuthRouter } from './auth/routes.js';
import { createAuthService } from './auth/service.js';

// Auth request bodies are small (emails, passwords, one-time codes); note and
// attachment payloads arrive with their own later plans and limits.
const JSON_BODY_LIMIT = '10kb';

// Composition contract for adapters. Every repo, mailer, and rate-limit store
// declares a boolean isMemoryAdapter marker: support memory adapters declare
// true (Tasks 3 and 6), production adapters declare false. Unmarked or
// non-boolean markers are refused in every environment; production
// additionally refuses memory adapters. The guard keys on the declared marker
// only, so it never imports the support modules themselves. Task 8 extends
// this same guard.
function assertAdapterContract({ repo, mailer, rateLimitStore }, config) {
  for (const [name, adapter] of Object.entries({ repo, mailer, rateLimitStore })) {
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
}

export function createApp(args) {
  const { repo, mailer, rateLimitStore, config, clock = () => Date.now() } = args ?? {};
  // Fail closed: only a config produced by loadConfig establishes production
  // state. An omitted, forged, or tampered config is refused before any
  // adapter is trusted or any listener could open.
  if (!isLoadedConfig(config)) {
    throw new CloudError(500, 'invalid_config', 'createApp requires a config produced by loadConfig()');
  }
  assertAdapterContract({ repo, mailer, rateLimitStore }, config);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  // Expose the already validated explicit store for the auth router. No
  // default store is instantiated here: composition without an explicit store
  // already failed the adapter guard above.
  app.locals.rateLimitStore = rateLimitStore;

  // Task 7 has exactly one service and one router per app. The same clock is
  // passed to the service, requireSession (inside the router), and every
  // limiter; no adapter or clock fallback is selected behind this boundary.
  const service = createAuthService({ repo, mailer, config, clock });
  const authRouter = createAuthRouter({
    service,
    repo,
    config,
    rateLimitStore: app.locals.rateLimitStore,
    clock,
  });
  app.use('/api/cloud/auth', authRouter);

  app.get('/api/cloud/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // Every other /api route is a JSON 404 rather than an HTML error page.
  app.use('/api', (req, res, next) => {
    next(new CloudError(404, 'not_found', 'Not found'));
  });

  app.use(errorHandler);
  return app;
}
