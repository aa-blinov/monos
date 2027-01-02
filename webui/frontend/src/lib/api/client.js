/**
 * Domain-typed error thrown by every api call on non-2xx responses
 * or network failures. Carries the HTTP status, parsed body (if any),
 * and a human-readable message for logs/UI.
 */
export class ApiError extends Error {
  /**
   * @param {number} status - HTTP status, or 0 for network failure
   * @param {*} body - parsed response body (object) or raw text, may be null
   * @param {string} message - human-readable summary
   */
  constructor(status, body, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

function isPlainSerializable(value) {
  return value !== null && typeof value === 'object' && !(value instanceof FormData) && !(value instanceof Blob);
}

function buildQuery(params) {
  if (!params) return '';
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

function appendQuery(path, query) {
  if (!query) return path;
  return path.includes('?') ? `${path}&${query.slice(1)}` : `${path}${query}`;
}

function serializeBody(body) {
  if (body === undefined || body === null) {
    return { body: undefined, headers: {} };
  }
  if (isPlainSerializable(body)) {
    return { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
  }
  return { body, headers: {} };
}

function mergeHeaders(defaultHeaders, extra) {
  return { ...defaultHeaders, ...(extra || {}) };
}

function withBody(method, body, options = {}) {
  const { body: serialized, headers } = serializeBody(body);
  const finalHeaders = mergeHeaders(headers, options.headers);
  const { query, ...rest } = options;
  const init = { ...rest, method };
  if (serialized !== undefined) init.body = serialized;
  if (Object.keys(finalHeaders).length > 0) init.headers = finalHeaders;
  return { init, query };
}

const DEFAULT_TIMEOUT_MS = 20_000;
const RETRYABLE_GET_STATUSES = new Set([502, 503, 504]);

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 20));
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Single point that talks to fetch. Defaults to GET, normalises errors
 * into ApiError, and parses JSON for both success and failure bodies.
 * A 204 or empty success body resolves to null.
 *
 * @param {string} path - URL or path (proxy-aware)
 * @param {RequestInit & { timeoutMs?: number, retries?: number }} [init]
 * @returns {Promise<*>} parsed JSON, or null when the success body is empty
 */
export async function request(path, init = {}) {
  const { timeoutMs, retries = 0, signal: callerSignal, ...rest } = init;
  const finalInit = { method: 'GET', ...rest };
  const method = String(finalInit.method || 'GET').toUpperCase();
  const maxRetries = method === 'GET' && Number.isInteger(retries) && retries > 0 ? retries : 0;
  const effectiveTimeout = typeof timeoutMs === 'number'
    ? timeoutMs
    : (!finalInit.keepalive && typeof AbortController === 'function' ? DEFAULT_TIMEOUT_MS : 0);

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let controller = null;
    let timer = null;
    let timedOut = false;
    let onCallerAbort = null;
    let attemptSignal = callerSignal;

    if (effectiveTimeout > 0 && typeof AbortController === 'function') {
      controller = new AbortController();
      if (callerSignal) {
        if (callerSignal.aborted) {
          controller.abort(callerSignal.reason);
        } else {
          onCallerAbort = () => controller.abort(callerSignal.reason);
          callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        }
      }
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, effectiveTimeout);
      attemptSignal = controller.signal;
    }

    const requestInit = attemptSignal ? { ...finalInit, signal: attemptSignal } : finalInit;
    let response;
    try {
      response = await fetch(path, requestInit);
    } catch (err) {
      if (timedOut) {
        throw new ApiError(0, { code: 'timeout' }, 'Request timed out');
      }
      if (callerSignal?.aborted || isAbortError(err)) {
        const abortErr = new ApiError(0, null, err?.message || 'Request aborted');
        abortErr.name = 'AbortError';
        abortErr.aborted = true;
        throw abortErr;
      }
      throw new ApiError(0, null, err?.message || 'Network error');
    } finally {
      if (timer) clearTimeout(timer);
      if (callerSignal && onCallerAbort) callerSignal.removeEventListener('abort', onCallerAbort);
    }

    if (!response.ok) {
      if (attempt < maxRetries && RETRYABLE_GET_STATUSES.has(response.status)) {
        const jitter = Math.floor(Math.random() * 120);
        await waitMs(250 * (2 ** attempt) + jitter);
        continue;
      }
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = await response.text().catch(() => null);
      }
      // The server says why in `detail`; a bare "HTTP 500" is left for an answer that is not ours.
      const detail = typeof body?.detail === 'string' ? body.detail.trim() : '';
      throw new ApiError(response.status, body, detail || `HTTP ${response.status}`);
    }

    // A 204 or an empty success body carries nothing to parse: resolve to null
    // instead of throwing. Responses that only implement json() (as many existing
    // test doubles do) keep the exact previous behavior.
    if (response.status === 204) return null;
    if (typeof response.text !== 'function') return response.json();
    const text = await response.text();
    if (!text) return null;
    return JSON.parse(text);
  }
  throw new ApiError(0, null, 'Request failed');
}

/** GET with optional query params. */
export function get(path, params, options = {}) {
  return request(appendQuery(path, buildQuery(params)), { ...options, method: 'GET' });
}

/** POST with JSON body (or pass FormData/Blob to skip Content-Type). */
export function post(path, body, options = {}) {
  const { init, query } = withBody('POST', body, options);
  return request(appendQuery(path, buildQuery(query)), init);
}

/** PUT with JSON body. */
export function put(path, body, options = {}) {
  const { init, query } = withBody('PUT', body, options);
  return request(appendQuery(path, buildQuery(query)), init);
}

/** PATCH with JSON body. */
export function patch(path, body, options = {}) {
  const { init, query } = withBody('PATCH', body, options);
  return request(appendQuery(path, buildQuery(query)), init);
}

/** DELETE without body. */
export function del(path, options = {}) {
  const { query, ...rest } = options;
  return request(appendQuery(path, buildQuery(query)), { ...rest, method: 'DELETE' });
}
