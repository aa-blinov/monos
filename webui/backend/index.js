import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { closeDb } from './database.js';
import { apiErrorBodies, errorResponse } from './api-errors.js';
import { ROOT_DIR, NOTES_DIR } from './config.js';
import { indexAllFiles, indexAllFilesAsync, stopIndexWorker, waitForIndexing } from './indexing.js';
import { ensureAgentSkill } from './agent-skill.js';
import { registerFileRoutes } from './routes/files.js';
import { registerTreeRoutes } from './routes/tree.js';
import { registerNoteRoutes } from './routes/notes.js';
import { registerConnectionRoutes } from './routes/connections.js';
import { registerDirectoryRoutes } from './routes/directories.js';
import { registerAttachmentRoutes, registerOrphanRoutes } from './routes/attachments.js';
import { awaitGitIdle, beginGitShutdown, hasActiveGitTask, registerGitRoutes, resetGitShutdown } from './routes/git.js';
import { registerSavedSearchRoutes } from './routes/saved-searches.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerBackupRoutes } from './routes/backup.js';
import { registerPrintRoutes } from './routes/print.js';
import { registerClipRoutes } from './routes/clip.js';
import { registerPublishRoutes } from './routes/publish.js';
import { registerLockRoutes } from './routes/locks.js';
import { registerLanRoutes } from './routes/lan.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { closeMcpRuntime, registerMcpRuntime, SUPPORTED_PROTOCOL_VERSIONS } from './mcp-runtime.js';
import { removeMcpEndpoint, writeMcpEndpoint } from './mcp-config.js';
import { registerStorageRoutes } from './routes/storage.js';
import { registerEventRoutes, startNotesWatcher, stopNotesWatcher } from './watcher.js';
import { registerAgentRoutes } from './routes/agent.js';
import {
  ACCESS_COOKIE,
  accessCookie,
  bindHostFor,
  hostAllowed,
  isThisComputerRequest,
  readCookie,
  readLanConfig,
  requestAuthorized,
} from './lan-access.js';

const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
// Notes are plain text, but one long note is still one JSON body. The default
// 100 kB limit answered 413 to saves of longer notes, so they never reached disk.
const JSON_BODY_LIMIT = '20mb';
const SHUTDOWN_GRACE_MS = 5000;
// How long shutdown waits for git work already running before closing the database under it anyway.
// Bounded, so a hung network cannot hold the quit, and sized to the shell's stop budget
// (QUIT_STOP_TIMEOUT_MS in electron/main.cjs): a wait longer than that budget was never honoured,
// because the shell forced the exit first.
const GIT_SHUTDOWN_GRACE_MS = 8000;

function getAllowedOrigins() {
  return new Set((process.env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS.join(','))
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean));
}

function isAllowedOrigin(origin) {
  return !origin || getAllowedOrigins().has(origin);
}

// The server listens on this computer only, unless the person turned access from other
// devices on (lan-access.js). Checking the Host header also rejects DNS-rebinding pages:
// they reach this server under their own host name, and a same-origin request from them
// carries no Origin header to refuse.
function rejectForeignHosts(req, res, next) {
  if (!hostAllowed(req.hostname, readLanConfig().enabled)) {
    return res.status(403).json({ detail: 'Host not allowed', code: 'host' });
  }
  next();
}

// The clipper is reached by a browser extension, whose Origin is an extension
// scheme that cannot be enumerated ahead of install. Allowing those schemes
// globally would let any installed extension read the notes API, so the path is
// exempted here and re-checked — origin *and* a bearer token — inside
// routes/clip.js, where the extension schemes are the only extra thing allowed.
const EXEMPT_PREFIXES = ['/api/clip/'];

// A page this server serves has this server's own origin, and browsers send that
// origin on module scripts and stylesheets as well as on API calls. The Host check
// has already limited the request to loopback, so this origin can only be ours.
function isOwnOrigin(req) {
  const origin = req.get('Origin');
  return Boolean(origin) && origin.toLowerCase() === `${req.protocol}://${req.get('Host')}`.toLowerCase();
}

function rejectCrossOriginRequests(req, res, next) {
  if (EXEMPT_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
    next();
    return;
  }
  const origin = req.get('Origin');
  if (!isOwnOrigin(req) && !isAllowedOrigin(origin)) {
    return res.status(403).json({ detail: 'Origin not allowed', code: 'origin' });
  }
  next();
}

const ACCESS_PAGE = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Monos</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; margin: 16px;">
<p>Откройте ссылку с токеном, которую показывает Monos на вашем компьютере: Настройки → Телефон и другие устройства.</p>
<p>Open the link with the access token that Monos shows on your computer: Settings → Phone and other devices.</p>
</body></html>`;

// Another device gets in with the access token. Its first page load carries the token in
// the link; the server answers with a cookie and sends the page back without the token in
// the address. This computer never needs it. The clipper checks its own token (routes/clip.js).
function requireAccessToken(req, res, next) {
  if (EXEMPT_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
    next();
    return;
  }
  const authorization = String(req.get('Authorization') || '');
  const queryToken = typeof req.query.token === 'string' ? req.query.token : null;
  const authorized = requestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    headers: req.headers,
    config: readLanConfig(),
    cookieToken: readCookie(req.get('Cookie'), ACCESS_COOKIE),
    bearerToken: authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : null,
    queryToken,
    pathname: req.path,
  });
  if (!authorized) {
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ detail: 'Access token required', code: 'access_token_required' });
    } else {
      res.status(401).type('html').send(ACCESS_PAGE);
    }
    return;
  }
  if (queryToken && req.method === 'GET' && req.path === '/' && !isThisComputerRequest({ remoteAddress: req.socket.remoteAddress, headers: req.headers })) {
    res.setHeader('Set-Cookie', accessCookie(queryToken));
    res.redirect(302, '/');
    return;
  }
  next();
}

// Errors Express passes on (a broken JSON body, a body over the limit, a sync throw in a route) go out as the same
// {"detail","code"} JSON as other API errors instead of Express's HTML page with a stack trace. The stack of a
// server error goes to the server log instead (api-errors.js).
function sendJsonError(err, req, res, next) {
  // A response that has already started cannot take a JSON body; hand it to Express.
  if (res.headersSent) {
    next(err);
    return;
  }
  const { status, body } = errorResponse(err);
  res.status(status).json(body);
}

const app = express();
app.use(rejectForeignHosts);
app.use(rejectCrossOriginRequests);
app.use(cors({
  origin(origin, callback) {
    callback(null, origin && isAllowedOrigin(origin) ? origin : false);
  },
}));
app.use(apiErrorBodies);
app.use(express.json({ limit: JSON_BODY_LIMIT }));
// A request without a body has none to read: a route that takes fields from it must find an empty object, not throw.
app.use((req, res, next) => {
  if (req.body === undefined || req.body === null) req.body = {};
  next();
});

// MCP authenticates itself before the LAN/page middleware: a LAN token is not an MCP credential, and the
// endpoint remains loopback-only even when the web app is deliberately available to other devices.
registerMcpRuntime(app);
// Every other address keeps the existing LAN/page credential. MCP has already answered or refused its own
// path above, so a LAN token can never double as an MCP token.
app.use(requireAccessToken);

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

registerFileRoutes(app);
registerTreeRoutes(app);
registerNoteRoutes(app);
registerConnectionRoutes(app);
registerDirectoryRoutes(app);
registerAttachmentRoutes(app);
registerOrphanRoutes(app);
registerGitRoutes(app);
registerTemplateRoutes(app);
registerSavedSearchRoutes(app);
registerBackupRoutes(app);
registerPrintRoutes(app);
registerClipRoutes(app, { appOrigins: () => [...getAllowedOrigins()] });
registerPublishRoutes(app);
registerLockRoutes(app);

let server = null;
let boundHost = null;
const instanceId = randomUUID();
let signalHandlersRegistered = false;
let frontendStaticRegistered = false;

/** The address and port the server listens on now, or null when it does not listen. */
export function currentListening() {
  if (!server) return null;
  return { port: server.address().port, host: boundHost };
}

function publishMcpEndpoint() {
  const current = currentListening();
  if (!current) return;
  try {
    writeMcpEndpoint({ port: current.port, instanceId, protocolVersions: SUPPORTED_PROTOCOL_VERSIONS });
  } catch (error) {
    console.error('Could not write MCP discovery file:', error);
  }
}

registerLanRoutes(app, { listening: currentListening });
registerMcpRoutes(app, { listening: currentListening, instanceId });
registerStorageRoutes(app);
registerEventRoutes(app);
registerAgentRoutes(app);
// An address under /api that no route answers is a JSON 404, not the page of the app or Express's HTML.
app.use('/api', (req, res) => {
  res.status(404).json({ detail: 'Not found', code: 'not_found' });
});
// Last, so it catches errors from every route registered above.
app.use(sendJsonError);

function registerFrontendStatic() {
  if (frontendStaticRegistered) return;
  frontendStaticRegistered = true;

  const frontendDist = process.env.FRONTEND_DIST
    ? path.resolve(process.env.FRONTEND_DIST)
    : '';
  const indexPath = frontendDist ? path.join(frontendDist, 'index.html') : '';

  if (!frontendDist || !fs.existsSync(indexPath)) return;

  // A page address with a broken percent sequence ("/notes/100%%20done.md") is still a page address:
  // static serving would answer it with an error instead of handing it to the app.
  app.use((req, res, next) => {
    let malformed = false;
    try { decodeURIComponent(req.path); } catch { malformed = true; }
    if (malformed && !req.path.startsWith('/api/') && req.path !== '/health') {
      res.sendFile(indexPath);
      return;
    }
    next();
  });
  app.use(express.static(frontendDist));
  // Express 5 reads a bare '*' as a path-to-regexp pattern and throws; a regex
  // keeps the SPA fallback for every page address, root included.
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/health') {
      next();
      return;
    }
    res.sendFile(indexPath);
  });
}

function registerSignalHandlers() {
  // Electron owns application shutdown: it flushes the renderer before stopping the backend. A second
  // signal handler here would close HTTP and SQLite while that flush is still writing.
  if (process.versions?.electron) return;
  if (signalHandlersRegistered) return;
  signalHandlersRegistered = true;

  const shutdown = () => {
    void stopServer();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export function startServer({ port = 8000, host } = {}) {
  if (server) {
    return Promise.resolve({ app, server, port: server.address().port });
  }

  // A restart in this process (the e2e fixture) must not inherit a previous shutdown's refusal.
  resetGitShutdown();
  registerFrontendStatic();
  registerSignalHandlers();

  const bindHost = host || bindHostFor();
  return new Promise((resolve, reject) => {
    // Express 5 hands a failure to listen (a busy port) to this callback as its first argument; the server it
    // would have returned is not there then.
    const nextServer = app.listen(port, bindHost, async (error) => {
      if (error) {
        reject(error);
        return;
      }
      server = nextServer;
      boundHost = bindHost;
      // Only a server that listens owns the folder: a second one that lost the port must not index it or watch it.
      // The assistants' guide to this folder is made once and then left alone (a failure here must not stop the app).
      try { ensureAgentSkill(); } catch (skillError) { console.error('Could not write the agent skill:', skillError); }
      // An unreadable note is skipped inside the pass (indexing.js); a failure of the pass itself must not stop the app.
      try { await indexAllFilesAsync(); } catch (indexError) { console.error('Could not index the notes:', indexError); }
      startNotesWatcher();
      publishMcpEndpoint();
      resolve({ app, server, port: server.address().port });
    });

    nextServer.on('error', reject);
  });
}

// Git in flight finishes before the database closes under it, within GIT_SHUTDOWN_GRACE_MS: quitting
// mid-sync used to leave the HTTP caller aborted while the queued task ran on into a closed database.
// New tasks were refused by beginGitShutdown, so the queue cannot grow while waiting; the loop is a
// belt over that braces, re-reading the chain each round.
async function waitForGitIdleBounded() {
  const deadline = Date.now() + GIT_SHUTDOWN_GRACE_MS;
  for (;;) {
    if (!hasActiveGitTask()) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    await Promise.race([
      awaitGitIdle().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, remaining)),
    ]);
  }
}

// The HTTP side closes first, so a save still in flight finishes writing before
// the database goes away. A connection that never ends cannot hold shutdown
// open for longer than SHUTDOWN_GRACE_MS.
export async function stopServer() {
  stopIndexWorker();
  await waitForIndexing().catch(() => {});
  // Refuse new git work from here on, and close the HTTP side before waiting: waiting first, while the
  // server still accepted requests, let a fresh sync queue behind the snapshot and start after it.
  beginGitShutdown();
  if (!server) {
    await waitForGitIdleBounded();
    await closeMcpRuntime().catch(() => {});
    closeDb();
    return;
  }

  stopNotesWatcher();
  const activeServer = server;
  server = null;
  boundHost = null;
  try { removeMcpEndpoint(instanceId); } catch (error) { console.error('Could not remove MCP discovery file:', error); }
  // MCP owns in-flight protocol exchanges. Close it before HTTP and SQLite, so no tool call outlives the
  // database it is reading or the discovery credential that authorized it.
  await closeMcpRuntime().catch((error) => { console.error('Could not close MCP cleanly:', error); });
  await new Promise((resolve) => {
    const grace = setTimeout(() => activeServer.closeAllConnections?.(), SHUTDOWN_GRACE_MS);
    activeServer.close(() => {
      clearTimeout(grace);
      resolve();
    });
    activeServer.closeIdleConnections?.();
  });
  await waitForGitIdleBounded();
  closeDb();
}

export { app, indexAllFiles, ROOT_DIR, NOTES_DIR };

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const PORT = 8000;
  startServer({ port: PORT })
    .then(() => {
      console.log(`Monos backend running on http://127.0.0.1:${PORT}`);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
