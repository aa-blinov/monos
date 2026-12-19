import express from 'express';
import { CloudError, errorHandler } from './errors.js';

// Auth request bodies are small (emails, passwords, one-time codes); note and
// attachment payloads arrive with their own later plans and limits.
const JSON_BODY_LIMIT = '10kb';

// Production composition refuses development adapters. Support adapters carry
// an isMemoryAdapter marker (added by Tasks 3 and 6); the guard keys on the
// marker only, so it never imports the support modules themselves.
function assertProductionAdapters({ repo, mailer, rateLimitStore }, config) {
  if (config?.isProduction !== true) return;
  for (const [name, adapter] of Object.entries({ repo, mailer, rateLimitStore })) {
    if (adapter?.isMemoryAdapter === true) {
      throw new CloudError(
        500,
        'development_adapters_forbidden',
        `NODE_ENV=production refuses the development ${name} adapter`,
      );
    }
  }
}

export function createApp({ repo, mailer, rateLimitStore, config } = {}) {
  assertProductionAdapters({ repo, mailer, rateLimitStore }, config);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.get('/api/cloud/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // The auth router arrives with Task 7; until then every other /api route is
  // a JSON 404 rather than an HTML error page.
  app.use('/api', (req, res, next) => {
    next(new CloudError(404, 'not_found', 'Not found'));
  });

  app.use(errorHandler);
  return app;
}
