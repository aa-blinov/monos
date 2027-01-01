import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  createMetricsRegistry,
  createObservabilityMiddleware,
  createSafeErrorLogger,
  getRequestId,
  sanitizeLogPath,
} from './observability.js';
import { errorHandler } from '../errors.js';

test('sanitizeLogPath strips query strings, masks tokens, and collapses UUIDs', () => {
  assert.equal(sanitizeLogPath('/oauth/authorize?code=secret&state=xyz#frag'), '/oauth/authorize');
  assert.equal(
    sanitizeLogPath('/api/cloud/notes/550e8400-e29b-41d4-a716-446655440000/metadata?foo=bar'),
    '/api/cloud/notes/:id/metadata',
  );
  assert.equal(sanitizeLogPath('/s/my-secret-token-123/asset/photo.png'), '/s/:token/asset/photo.png');
  assert.equal(sanitizeLogPath('/f/folder-token-abc/p/550e8400-e29b-41d4-a716-446655440000'), '/f/:token/p/:id');
  assert.equal(
    sanitizeLogPath('/api/cloud/inbound-email/receive/em_supersecretvalue'),
    '/api/cloud/inbound-email/receive/:token',
  );
});

test('createMetricsRegistry tracks HTTP/MCP metrics, caps cardinality, and renders Prometheus', () => {
  const metrics = createMetricsRegistry({ instanceId: 'api-test', clock: () => 1_700_000_000_000 });
  metrics.incInFlight();
  metrics.recordHttp({ method: 'GET', route: '/api/cloud/notes', status: 200, durationMs: 12.5 });
  metrics.recordHttp({ method: 'POST', route: '/api/cloud/notes', status: 500, durationMs: 85 });
  metrics.decInFlight();
  metrics.recordMcpCall({ method: 'tools/call', tool: 'monos_search', status: 'ok' });
  metrics.recordMcpCall({ method: 'tools/call', tool: 'monos_delete_note', status: 'error' });

  for (let i = 0; i < 220; i += 1) {
    metrics.recordHttp({ method: 'GET', route: `/dyn/${i}`, status: 404, durationMs: 1 });
  }
  const snap = metrics.snapshot();
  assert.equal(snap.instanceId, 'api-test');
  assert.equal(snap.http.inFlight, 0);
  assert.equal(snap.http.total, 222);
  assert.equal(snap.http.errors5xx, 1);
  assert.equal(snap.mcp.total, 2);
  assert.equal(snap.mcp.errors, 1);
  assert.ok(snap.http.byRoute.length <= 201);
  assert.ok(snap.http.byRoute.some((r) => r.route === '__other__'));

  const prom = metrics.toPrometheus();
  assert.match(prom, /# TYPE monos_http_requests_total counter/);
  assert.match(prom, /monos_http_requests_total\{method="GET",route="\/api\/cloud\/notes",status="200"\} 1/);
  assert.match(prom, /monos_http_request_duration_ms_bucket\{le="\+Inf"\} 222/);
  assert.match(prom, /monos_mcp_calls_total\{method="tools\/call",tool="monos_search",status="ok"\} 1/);
  assert.match(prom, /monos_http_errors_5xx_total 1/);
});

test('observability middleware echoes valid X-Request-Id, replaces invalid ones, logs safely, and captures 5xx without secrets', async (t) => {
  const infoLines = [];
  const errorLines = [];
  const logger = {
    info: (line) => infoLines.push(JSON.parse(line)),
    error: (line) => errorLines.push(JSON.parse(line)),
  };
  const metrics = createMetricsRegistry({ instanceId: 'obs-1' });
  const logError = createSafeErrorLogger({ instanceId: 'obs-1', isProduction: false, logger });

  const app = express();
  app.locals.logError = logError;
  app.use(createObservabilityMiddleware({ instanceId: 'obs-1', logRequests: true, logger, metrics }));
  app.get('/api/cloud/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/cloud/items/:id', (req, res) => res.json({ id: req.requestId, ctxId: getRequestId() }));
  app.get('/api/cloud/boom', () => { throw new Error('secret-db-password-leak /srv/private'); });
  app.use(errorHandler);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const echoed = await fetch(`${base}/api/cloud/items/550e8400-e29b-41d4-a716-446655440000?secret=abc`, {
    headers: { 'X-Request-Id': 'req-client_123.ok' },
  });
  assert.equal(echoed.status, 200);
  assert.equal(echoed.headers.get('x-request-id'), 'req-client_123.ok');
  const echoedBody = await echoed.json();
  assert.equal(echoedBody.id, 'req-client_123.ok');
  assert.equal(echoedBody.ctxId, 'req-client_123.ok');

  const replaced = await fetch(`${base}/api/cloud/health`, {
    headers: { 'X-Request-Id': 'bad id with spaces\r\n' },
  });
  assert.equal(replaced.status, 200);
  assert.match(replaced.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);

  const boom = await fetch(`${base}/api/cloud/boom?token=topsecret`, {
    headers: { 'X-Request-Id': 'req-boom-1' },
  });
  assert.equal(boom.status, 500);
  assert.deepEqual(await boom.json(), { detail: 'Internal server error', code: 'internal_error' });

  // Healthy /api/cloud/health is suppressed from request logs.
  assert.equal(infoLines.some((l) => l.route === '/api/cloud/health'), false);
  const itemLog = infoLines.find((l) => l.requestId === 'req-client_123.ok');
  assert.ok(itemLog);
  assert.equal(itemLog.route, '/api/cloud/items/:id');
  assert.ok(!JSON.stringify(itemLog).includes('secret=abc'));

  assert.equal(errorLines.length, 1);
  assert.equal(errorLines[0].requestId, 'req-boom-1');
  assert.equal(errorLines[0].code, 'internal_error');
  assert.equal(errorLines[0].status, 500);
  assert.ok(!JSON.stringify(errorLines[0]).includes('secret-db-password-leak'));
  assert.ok(!JSON.stringify(errorLines[0]).includes('topsecret'));
  assert.ok(!JSON.stringify(errorLines[0]).includes('/srv/private'));
});
