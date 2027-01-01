import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

const UUID_SEG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DURATION_BUCKETS = Object.freeze([5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]);
const MAX_HTTP_KEYS = 200;
const MAX_MCP_KEYS = 100;
const OVERFLOW_LABEL = '__other__';

const requestIdStore = new AsyncLocalStorage();

export function getRequestId() {
  return requestIdStore.getStore() ?? null;
}

export function sanitizeLogPath(rawUrl) {
  let clean = String(rawUrl || '/');
  const q = clean.indexOf('?');
  if (q !== -1) clean = clean.slice(0, q);
  const h = clean.indexOf('#');
  if (h !== -1) clean = clean.slice(0, h);
  if (!clean.startsWith('/')) clean = `/${clean}`;

  clean = clean
    .replace(/^\/(s|f)\/[^/]+(\/.*)?$/, '/$1/:token$2')
    .replace(/\/receive\/[^/]+(\/.*)?$/, '/receive/:token$1');

  const segments = clean.split('/').map((seg) => (UUID_SEG_RE.test(seg) ? ':id' : seg));
  const result = segments.join('/');
  return result.length > 256 ? result.slice(0, 256) : result;
}

function escapePromLabel(val) {
  return String(val ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
}

function percentileFromBuckets(bucketCounts, totalCount, pct) {
  if (totalCount <= 0) return 0;
  const target = totalCount * pct;
  let cumulative = 0;
  for (let i = 0; i < DURATION_BUCKETS.length; i += 1) {
    cumulative += bucketCounts[i];
    if (cumulative >= target) return DURATION_BUCKETS[i];
  }
  return DURATION_BUCKETS[DURATION_BUCKETS.length - 1];
}

export function createMetricsRegistry({ instanceId = 'default', clock = () => Date.now() } = {}) {
  let inFlight = 0;
  let httpTotal = 0;
  let httpErrors5xx = 0;
  let durationCount = 0;
  let durationSum = 0;
  const durationBuckets = new Array(DURATION_BUCKETS.length).fill(0);
  const httpByKey = new Map();

  let mcpTotal = 0;
  let mcpErrors = 0;
  const mcpByKey = new Map();

  function incInFlight() {
    inFlight += 1;
  }

  function decInFlight() {
    if (inFlight > 0) inFlight -= 1;
  }

  function recordHttp({ method, route, status, durationMs }) {
    const safeMethod = String(method || 'GET').toUpperCase().slice(0, 16);
    const safeRoute = String(route || '/').slice(0, 160);
    const safeStatus = Number.isInteger(status) ? status : 0;
    const ms = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;

    httpTotal += 1;
    if (safeStatus >= 500) httpErrors5xx += 1;

    durationCount += 1;
    durationSum += ms;
    for (let i = 0; i < DURATION_BUCKETS.length; i += 1) {
      if (ms <= DURATION_BUCKETS[i]) durationBuckets[i] += 1;
    }

    let key = `${safeMethod} ${safeRoute} ${safeStatus}`;
    if (!httpByKey.has(key) && httpByKey.size >= MAX_HTTP_KEYS) {
      key = `${OVERFLOW_LABEL} ${OVERFLOW_LABEL} ${safeStatus}`;
    }
    const existing = httpByKey.get(key) || {
      method: key.startsWith(OVERFLOW_LABEL) ? OVERFLOW_LABEL : safeMethod,
      route: key.startsWith(OVERFLOW_LABEL) ? OVERFLOW_LABEL : safeRoute,
      status: safeStatus,
      count: 0,
      durationSumMs: 0,
    };
    existing.count += 1;
    existing.durationSumMs += ms;
    httpByKey.set(key, existing);
  }

  function recordMcpCall({ method, tool, status }) {
    const safeMethod = String(method || 'unknown').slice(0, 48);
    const safeTool = String(tool || 'unknown').slice(0, 120);
    const safeStatus = status === 'ok' ? 'ok' : 'error';

    mcpTotal += 1;
    if (safeStatus !== 'ok') mcpErrors += 1;

    let key = `${safeMethod} ${safeTool} ${safeStatus}`;
    if (!mcpByKey.has(key) && mcpByKey.size >= MAX_MCP_KEYS) {
      key = `${OVERFLOW_LABEL} ${OVERFLOW_LABEL} ${safeStatus}`;
    }
    const existing = mcpByKey.get(key) || {
      method: key.startsWith(OVERFLOW_LABEL) ? OVERFLOW_LABEL : safeMethod,
      tool: key.startsWith(OVERFLOW_LABEL) ? OVERFLOW_LABEL : safeTool,
      status: safeStatus,
      count: 0,
    };
    existing.count += 1;
    mcpByKey.set(key, existing);
  }

  function snapshot() {
    const mem = process.memoryUsage();
    const bucketsObj = {};
    for (let i = 0; i < DURATION_BUCKETS.length; i += 1) {
      bucketsObj[String(DURATION_BUCKETS[i])] = durationBuckets[i];
    }
    bucketsObj['+Inf'] = durationCount;
    return {
      instanceId,
      timestamp: clock(),
      uptimeSeconds: Math.floor(process.uptime()),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
      },
      http: {
        inFlight,
        total: httpTotal,
        errors5xx: httpErrors5xx,
        durationMs: {
          count: durationCount,
          sum: Number(durationSum.toFixed(2)),
          p50: percentileFromBuckets(durationBuckets, durationCount, 0.5),
          p95: percentileFromBuckets(durationBuckets, durationCount, 0.95),
          p99: percentileFromBuckets(durationBuckets, durationCount, 0.99),
          buckets: bucketsObj,
        },
        byRoute: [...httpByKey.values()].map((item) => ({
          ...item,
          durationSumMs: Number(item.durationSumMs.toFixed(2)),
        })),
      },
      mcp: {
        total: mcpTotal,
        errors: mcpErrors,
        byTool: [...mcpByKey.values()],
      },
    };
  }

  function toPrometheus() {
    const mem = process.memoryUsage();
    const lines = [
      '# HELP monos_http_requests_total Total HTTP requests handled by this API instance.',
      '# TYPE monos_http_requests_total counter',
    ];
    for (const item of httpByKey.values()) {
      lines.push(
        `monos_http_requests_total{method="${escapePromLabel(item.method)}",route="${escapePromLabel(item.route)}",status="${item.status}"} ${item.count}`,
      );
    }
    lines.push(
      '# HELP monos_http_request_duration_ms HTTP request latency in milliseconds.',
      '# TYPE monos_http_request_duration_ms histogram',
    );
    for (let i = 0; i < DURATION_BUCKETS.length; i += 1) {
      lines.push(`monos_http_request_duration_ms_bucket{le="${DURATION_BUCKETS[i]}"} ${durationBuckets[i]}`);
    }
    lines.push(`monos_http_request_duration_ms_bucket{le="+Inf"} ${durationCount}`);
    lines.push(`monos_http_request_duration_ms_sum ${Number(durationSum.toFixed(2))}`);
    lines.push(`monos_http_request_duration_ms_count ${durationCount}`);

    lines.push(
      '# HELP monos_http_in_flight_requests HTTP requests currently being processed.',
      '# TYPE monos_http_in_flight_requests gauge',
      `monos_http_in_flight_requests ${inFlight}`,
      '# HELP monos_http_errors_5xx_total Total HTTP 5xx responses.',
      '# TYPE monos_http_errors_5xx_total counter',
      `monos_http_errors_5xx_total ${httpErrors5xx}`,
      '# HELP monos_mcp_calls_total Total audited MCP tool/resource/prompt calls.',
      '# TYPE monos_mcp_calls_total counter',
    );
    for (const item of mcpByKey.values()) {
      lines.push(
        `monos_mcp_calls_total{method="${escapePromLabel(item.method)}",tool="${escapePromLabel(item.tool)}",status="${escapePromLabel(item.status)}"} ${item.count}`,
      );
    }
    lines.push(
      '# HELP monos_process_uptime_seconds API process uptime in seconds.',
      '# TYPE monos_process_uptime_seconds gauge',
      `monos_process_uptime_seconds ${Math.floor(process.uptime())}`,
      '# HELP monos_process_resident_memory_bytes Resident memory size in bytes.',
      '# TYPE monos_process_resident_memory_bytes gauge',
      `monos_process_resident_memory_bytes ${mem.rss}`,
      '# HELP monos_nodejs_heap_used_bytes Heap memory currently used in bytes.',
      '# TYPE monos_nodejs_heap_used_bytes gauge',
      `monos_nodejs_heap_used_bytes ${mem.heapUsed}`,
    );
    return `${lines.join('\n')}\n`;
  }

  return {
    incInFlight,
    decInFlight,
    recordHttp,
    recordMcpCall,
    snapshot,
    toPrometheus,
  };
}

function resolveRouteTemplate(req) {
  if (typeof req.route?.path === 'string') {
    const base = String(req.baseUrl || '');
    const joined = `${base}${req.route.path}`.replace(/\/{2,}/g, '/');
    return joined === '' ? '/' : joined;
  }
  return sanitizeLogPath(req.originalUrl || req.url || '/');
}

export function createObservabilityMiddleware({
  instanceId = 'default',
  isProduction = false,
  logRequests = isProduction,
  logger = null,
  metrics = null,
} = {}) {
  return (req, res, next) => {
    const incoming = String(req.get?.('x-request-id') || req.headers?.['x-request-id'] || '').trim();
    const requestId = REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startNs = process.hrtime.bigint();
    let settled = false;
    metrics?.incInFlight();

    const releaseInFlight = () => {
      if (settled) return;
      settled = true;
      metrics?.decInFlight();
    };

    res.once('finish', () => {
      releaseInFlight();
      const durationMs = Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2));
      const status = res.statusCode;
      const route = resolveRouteTemplate(req);
      const method = String(req.method || 'GET').toUpperCase();
      metrics?.recordHttp({ method, route, status, durationMs });

      if ((logRequests || logger) && !(status === 200 && route === '/api/cloud/health')) {
        const line = JSON.stringify({
          ts: new Date().toISOString(),
          level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
          event: 'http_request',
          instanceId,
          requestId,
          method,
          route,
          status,
          durationMs,
        });
        if (typeof logger?.info === 'function') {
          logger.info(line);
        } else if (logRequests) {
          process.stdout.write(`${line}\n`);
        }
      }
    });

    res.once('close', releaseInFlight);
    requestIdStore.run(requestId, next);
  };
}

export function createSafeErrorLogger({
  instanceId = 'default',
  isProduction = false,
  logger = null,
} = {}) {
  return (err, req, status, code) => {
    const enabled = Boolean(logger) || Boolean(isProduction) || process.env.CLOUD_LOG_REQUESTS === '1';
    if (!enabled) return;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      event: 'http_error',
      instanceId,
      requestId: req?.requestId || getRequestId() || null,
      method: req?.method ? String(req.method).toUpperCase() : null,
      path: sanitizeLogPath(req?.originalUrl || req?.url || '/'),
      status,
      code,
      errorName: err?.name ? String(err.name).slice(0, 64) : 'Error',
    });
    if (typeof logger?.error === 'function') {
      logger.error(line);
    } else {
      process.stderr.write(`${line}\n`);
    }
  };
}
