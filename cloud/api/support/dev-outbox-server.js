import http from 'node:http';
import { CloudError } from '../src/errors.js';

// Support-only development outbox HTTP server. It exists so a developer (and the
// Cloud browser acceptance run) can read invite/verification/recovery codes from
// the explicit outbox mailer instance without those codes ever appearing in API
// responses or logs. It is deliberately NOT part of the shipped app: no production
// module imports it, createApp never mounts it, and the production CLI never
// reaches it.
//
// The whole surface is two read routes — GET /health and GET /messages with
// optional exact purpose/email filters — answering snapshots of the one explicit
// createOutboxMailer() instance the parent composed. There are no mutation or
// reset routes, no other listeners, and no other adapter is ever read. The server
// binds 127.0.0.1 only: there is no host option, so it cannot be exposed to the
// network by configuration.

const LOOPBACK_HOST = '127.0.0.1';
const FILTER_KEYS = new Set(['purpose', 'email']);

function invalidOutboxMailer() {
  return new CloudError(
    500,
    'invalid_outbox_mailer',
    'the dev outbox server requires the explicit createOutboxMailer() development instance',
  );
}

function notFound() {
  return { status: 404, body: { detail: 'Not found', code: 'not_found' } };
}

function invalidQuery() {
  return { status: 400, body: { detail: 'Invalid request query', code: 'invalid_request' } };
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    // Codes are one-time secrets: no cache may store an outbox answer.
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

// Strict query parsing for GET /messages: only the exact purpose and email
// filters, each at most once. Unknown keys, repeated keys, and malformed
// percent-encoding are refused with the fixed invalid_request answer rather
// than silently ignored, so the surface cannot widen by accident.
function parseMessageFilters(url) {
  let parsed;
  try {
    parsed = new URL(url, `http://${LOOPBACK_HOST}`);
  } catch {
    return { error: invalidQuery() };
  }
  const filters = {};
  for (const key of new Set(parsed.searchParams.keys())) {
    if (!FILTER_KEYS.has(key)) return { error: invalidQuery() };
    const values = parsed.searchParams.getAll(key);
    if (values.length !== 1) return { error: invalidQuery() };
    filters[key] = values[0];
  }
  return { filters };
}

export async function startDevOutboxServer({ mailer, port = 0 } = {}) {
  // Only the explicit development outbox instance is readable: a boolean
  // isMemoryAdapter: true marker plus the per-instance messages array. Anything
  // else is refused before any listener opens.
  if (
    typeof mailer !== 'object' ||
    mailer === null ||
    mailer.isMemoryAdapter !== true ||
    !Array.isArray(mailer.messages)
  ) {
    throw invalidOutboxMailer();
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new CloudError(500, 'invalid_outbox_port', 'port must be an integer between 0 and 65535');
  }

  const server = http.createServer((req, res) => {
    const method = req.method ?? '';
    const url = req.url ?? '';
    const pathname = url.split('?')[0];
    if (method !== 'GET') {
      sendJson(res, notFound().status, notFound().body);
      return;
    }
    if (pathname === '/health') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }
    if (pathname === '/messages') {
      const { filters, error } = parseMessageFilters(url);
      if (error) {
        sendJson(res, error.status, error.body);
        return;
      }
      // A snapshot of the explicit instance only: fresh copies, so a caller
      // cannot mutate the mailer's state through the answer.
      const messages = mailer.messages
        .filter(
          (message) =>
            (filters.purpose === undefined || message.purpose === filters.purpose) &&
            (filters.email === undefined || message.email === filters.email),
        )
        .map((message) => ({ purpose: message.purpose, email: message.email, code: message.code }));
      sendJson(res, 200, { messages });
      return;
    }
    sendJson(res, notFound().status, notFound().body);
  });

  // The same lifecycle discipline as src/server.js: a startup-only error
  // listener swapped for a persistent fixed diagnostic at listen time, and an
  // idempotent stop() that always releases the listener and keep-alive sockets.
  const handleServerError = () => {
    console.error('monos-cloud-dev-outbox server error [post_listen_error]');
  };

  await new Promise((resolve, reject) => {
    const onStartupError = (err) => reject(err);
    server.once('error', onStartupError);
    server.once('listening', () => {
      server.removeListener('error', onStartupError);
      server.on('error', handleServerError);
      resolve();
    });
    server.listen(port, LOOPBACK_HOST);
  });
  const { port: boundPort } = server.address();
  const base = `http://${LOOPBACK_HOST}:${boundPort}`;

  let stopPromise = null;
  function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      try {
        await new Promise((resolve, reject) => {
          server.close((err) => {
            if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err);
            else resolve();
          });
          server.closeAllConnections();
        });
        server.removeListener('error', handleServerError);
      } catch (err) {
        stopPromise = null;
        throw err;
      }
    })();
    return stopPromise;
  }

  return { server, port: boundPort, base, stop };
}
