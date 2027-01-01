#!/usr/bin/env node
// The loopback-only manual Cloud dev stand. One parent process composes the
// explicit development adapters through the production composition root
// (startServer), starts the support-only outbox HTTP server over the same
// explicit outbox mailer instance, and spawns Vite in Cloud mode directly with
// Node (never through npm, so there is no unowned grandchild).
//
// Defaults: web http://localhost:5174, API http://127.0.0.1:8001, dev outbox
// http://127.0.0.1:8002. Everything is validated before any listener opens;
// startup order is API → outbox → both health checks → Vite → web readiness,
// and a single MONOS_CLOUD_DEV_READY line prints the three URLs only after all
// three answer. SIGINT/SIGTERM cleanup is idempotent with a bounded wait and
// kill escalation; an unexpected child exit cleans the remaining listeners and
// exits nonzero; an occupied port fails the new stand and never kills the
// pre-existing process.
//
// This is a development tool, not a shipped surface: the memory/outbox adapters
// are loopback development-only, the outbox server is support-only, and nothing
// here is imported by the production CLI or createApp.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CloudError } from '../cloud/api/src/errors.js';
import { loadConfig } from '../cloud/api/src/config.js';
import { startServer } from '../cloud/api/src/server.js';
import { createFsModelsStore } from '../cloud/api/src/adapters/fs-models-store.js';
import { createMemoryAuthRepository } from '../cloud/api/support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../cloud/api/support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../cloud/api/support/memory-note-object-store.js';
import { createMemoryRateLimitStore } from '../cloud/api/support/memory-rate-limit-store.js';
import { createOutboxMailer } from '../cloud/api/support/outbox-mailer.js';
import { startDevOutboxServer } from '../cloud/api/support/dev-outbox-server.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const FRONTEND_DIR = path.join(REPO_ROOT, 'webui', 'frontend');

const DEFAULT_WEB_PORT = 5174;
const DEFAULT_API_PORT = 8001;
const DEFAULT_OUTBOX_PORT = 8002;

const READINESS_TIMEOUT_MS = 60000;
const READINESS_INTERVAL_MS = 150;
// Each readiness attempt is bounded on its own: an occupied port can accept the
// TCP connection and then never answer HTTP, and an unbounded fetch would hang
// the startup (and its cleanup) until the HTTP stack's own minutes-long
// timeout. A bounded attempt keeps the abort check — including a Vite child
// that already exited — responsive within about a second.
const READINESS_ATTEMPT_TIMEOUT_MS = 2000;
const CHILD_GRACE_MS = 5000;

class StandError extends Error {
  constructor(code, cause) {
    super(code);
    this.name = 'StandError';
    this.code = code;
    this.cause = cause;
  }
}

function configError(detail) {
  // Fixed, leak-free detail strings: a refusal never echoes environment values.
  const err = new Error(detail);
  err.code = 'invalid_cloud_dev_config';
  return err;
}

function parsePort(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw configError(`${name} must be an integer between 1 and 65535`);
  }
  const value = Number(raw);
  if (value < 1 || value > 65535) {
    throw configError(`${name} must be an integer between 1 and 65535`);
  }
  return value;
}

// The parent-owned configuration contract. Pure and exported so the contract
// tests can pin it without spawning anything; importing this module opens no
// listener (the script guard at the bottom runs main only when invoked
// directly).
export function parseCloudDevConfig(env = process.env) {
  const webPort = parsePort(env, 'CLOUD_WEB_PORT', DEFAULT_WEB_PORT);
  const apiPort = parsePort(env, 'CLOUD_PORT', DEFAULT_API_PORT);
  const outboxPort = parsePort(env, 'CLOUD_OUTBOX_PORT', DEFAULT_OUTBOX_PORT);
  if (new Set([webPort, apiPort, outboxPort]).size !== 3) {
    throw configError('CLOUD_WEB_PORT, CLOUD_PORT, and CLOUD_OUTBOX_PORT must be distinct');
  }

  // The two canonical loopback origins for the selected web port, in this
  // order. An override must name exactly these two — no credentials, path,
  // query, fragment, wildcard, or trailing slash can survive exact membership.
  const canonical = [`http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`];
  const rawOrigins = env.CLOUD_ALLOWED_ORIGINS;
  if (rawOrigins !== undefined && String(rawOrigins).trim() !== '') {
    const entries = String(rawOrigins)
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const exact = entries.length === 2 && canonical.every((origin) => entries.includes(origin));
    if (!exact) {
      throw configError('CLOUD_ALLOWED_ORIGINS must name exactly the two canonical loopback origins for the web port');
    }
  }

  const rawToken = env.CLOUD_BOOTSTRAP_TOKEN;
  let bootstrapToken = null;
  if (rawToken !== undefined) {
    if (typeof rawToken !== 'string' || rawToken.trim() === '') {
      throw configError('CLOUD_BOOTSTRAP_TOKEN must be non-empty when set');
    }
    bootstrapToken = rawToken;
  }

  const allowedOrigins = canonical;
  return {
    webPort,
    apiPort,
    outboxPort,
    allowedOrigins,
    originsCsv: allowedOrigins.join(','),
    bootstrapToken,
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, { timeoutMs = READINESS_TIMEOUT_MS, shouldAbort = () => null } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const abort = shouldAbort();
    if (abort) throw abort;
    try {
      const response = await fetch(url, {
        headers: { accept: 'text/html, application/json' },
        signal: AbortSignal.timeout(READINESS_ATTEMPT_TIMEOUT_MS),
      });
      if (response.ok) {
        // Drain the body so the socket releases cleanly.
        await response.text();
        return;
      }
    } catch {
      // Not up yet (or the attempt timed out): retry until the deadline.
    }
    await delay(READINESS_INTERVAL_MS);
  }
  throw new StandError('readiness_timeout');
}

// Bounded wait with kill escalation for the one child this parent owns. Only
// this child object is ever signaled — never an unknown or pre-existing process.
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    child.kill('SIGTERM');
  } catch {
    // Already gone.
  }
  const graceful = await Promise.race([exited.then(() => true), delay(CHILD_GRACE_MS).then(() => false)]);
  if (graceful) return;
  try {
    child.kill('SIGKILL');
  } catch {
    // Already gone.
  }
  await Promise.race([exited, delay(CHILD_GRACE_MS)]);
}

function spawnVite(cfg, apiBase, env) {
  // Direct Node spawn of the Vite bin — no npm wrapper, no unowned grandchild.
  const viteBin = path.join(FRONTEND_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  return spawn(
    process.execPath,
    [viteBin, '--mode', 'cloud', '--host', 'localhost', '--port', String(cfg.webPort), '--strictPort'],
    {
      cwd: FRONTEND_DIR,
      env: { ...env, NODE_ENV: 'development', VITE_CLOUD_API_URL: apiBase },
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
}

function fixedRefusal(code, detail) {
  // Stable machine-readable code plus an optional fixed detail; raw environment
  // values, errors, stacks, and paths are never printed. Written synchronously
  // so an immediate process.exit can never truncate the refusal.
  writeSync(2, `monos-cloud-dev refused to start [${code}]${detail ? ` ${detail}` : ''}\n`);
}

function standRefusalDetail(err) {
  if (err?.cause?.code === 'EADDRINUSE') return 'the port is already in use';
  return '';
}

export async function main(env = process.env) {
  // 1. Validate everything before any listener opens.
  const cfg = parseCloudDevConfig(env);
  const generatedToken = cfg.bootstrapToken === null ? randomBytes(32).toString('base64url') : null;
  const bootstrapToken = cfg.bootstrapToken ?? generatedToken;

  // The stand is explicitly a development tool: it always composes the
  // development configuration through the same loadConfig path production
  // uses, and passes the exact branded object unchanged to startServer.
  const config = loadConfig({
    ...env,
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: cfg.originsCsv,
    CLOUD_BOOTSTRAP_TOKEN: bootstrapToken,
  });

  const webUrl = `http://localhost:${cfg.webPort}`;
  const mailer = createOutboxMailer();

  let api = null;
  let outbox = null;
  let vite = null;
  let cleaning = false;
  let cleanupPromise = null;
  let startupComplete = false;
  let viteExitError = null;

  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      const results = await Promise.allSettled([
        vite ? stopChild(vite) : Promise.resolve(),
        outbox ? outbox.stop() : Promise.resolve(),
        api ? api.stop() : Promise.resolve(),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          console.error('monos-cloud-dev cleanup diagnostic [cleanup_failed]');
        }
      }
    })();
    return cleanupPromise;
  };

  // Signal forwarding starts before any listener opens, so an interrupt at any
  // point still stops every child and listener that exists by then. A second
  // signal never starts a second cleanup.
  const shutdown = (exitCode) => {
    if (cleaning) return;
    cleaning = true;
    void cleanup().then(
      () => process.exit(exitCode),
      () => process.exit(exitCode),
    );
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  try {
    // 2. API first, through the production composition root.
    api = await startServer({
      repo: createMemoryAuthRepository(),
      mailer,
      rateLimitStore: createMemoryRateLimitStore(),
      vaultRepo: createMemoryVaultRepository(),
      noteObjects: createMemoryNoteObjectStore(),
      modelsStore: createFsModelsStore({ dir: env.CLOUD_ASR_MODELS_DIR || path.join(os.tmpdir(), 'monos-cloud-dev-asr-models') }),
      config,
      port: cfg.apiPort,
    }).catch((err) => {
      throw new StandError('api_listener_failed', err);
    });
    if (cleaning) throw new StandError('interrupted');

    // 3. The support-only outbox over the same explicit mailer instance.
    outbox = await startDevOutboxServer({ mailer, port: cfg.outboxPort }).catch((err) => {
      throw new StandError('outbox_listener_failed', err);
    });
    if (cleaning) throw new StandError('interrupted');

    // 4. Both health checks answer before Vite starts.
    await waitForHttp(`${api.base}/api/cloud/health`, { shouldAbort: () => (cleaning ? new StandError('interrupted') : null) });
    await waitForHttp(`${outbox.base}/health`, { shouldAbort: () => (cleaning ? new StandError('interrupted') : null) });
    if (cleaning) throw new StandError('interrupted');

    // 5. Vite in Cloud mode, spawned directly with Node.
    vite = spawnVite(cfg, api.base, env);
    vite.on('exit', (code, signal) => {
      if (cleaning) return;
      if (!startupComplete) {
        viteExitError = new StandError('web_listener_failed', { code, signal });
        return;
      }
      // Unexpected child exit after readiness: clean the remaining listeners
      // and exit nonzero.
      cleaning = true;
      writeSync(2, 'monos-cloud-dev child exited unexpectedly [unexpected_child_exit]\n');
      void cleanup().then(
        () => process.exit(1),
        () => process.exit(1),
      );
    });
    await waitForHttp(`${webUrl}/cloud.html`, {
      timeoutMs: READINESS_TIMEOUT_MS,
      shouldAbort: () => viteExitError ?? (cleaning ? new StandError('interrupted') : null),
    });
    if (cleaning) throw new StandError('interrupted');
  } catch (err) {
    // Any partial-startup failure cleans what already opened.
    await cleanup();
    throw err;
  }

  // 6. All three answer: print the setup output and the single READY line.
  startupComplete = true;
  if (generatedToken !== null) {
    // The generated token appears only here, once, in the explicit development
    // setup output — never in an API response, log line, or the READY line.
    console.log(`MONOS_CLOUD_DEV_BOOTSTRAP_TOKEN=${generatedToken}`);
  }
  console.log(`MONOS_CLOUD_DEV_READY web=${webUrl} api=${api.base} outbox=${outbox.base}`);
}

// Importing this module (in tests or for programmatic use) never opens a
// listener and never spawns a child: main() runs only when this file is the
// direct entry script.
const invokedAsScript =
  Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedAsScript) {
  main(process.env).catch((err) => {
    if (err instanceof StandError) {
      fixedRefusal(err.code, standRefusalDetail(err));
    } else if (err && err.code === 'invalid_cloud_dev_config') {
      fixedRefusal('invalid_cloud_dev_config', err.message);
    } else if (err instanceof CloudError) {
      fixedRefusal(err.code, '');
    } else {
      fixedRefusal('internal_error', '');
    }
    process.exit(1);
  });
}
