import { pathToFileURL } from 'node:url';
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
    'Production startup requires real repository, mailer, and rate-limit adapters and an HTTPS deployment; this entry point provides neither',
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
export async function startServer({ repo, mailer, rateLimitStore, config, clock = () => Date.now(), port = 0 } = {}) {
  assertValidPort(port);
  const app = createApp({ repo, mailer, rateLimitStore, config, clock });
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, LOOPBACK_HOST, () => resolve(listener));
    listener.once('error', reject);
  });
  const { port: boundPort } = server.address();
  const base = `http://${LOOPBACK_HOST}:${boundPort}`;

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections();
    });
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
export async function main(env = process.env) {
  const config = loadConfig(env);
  if (config.isProduction) {
    throw productionEntryPointUnavailable();
  }
  if (env[DEV_ADAPTERS_OPT_IN_NAME] !== DEV_ADAPTERS_OPT_IN_VALUE) {
    throw devAdaptersNotOptedIn();
  }
  const port = parseCloudPort(env);
  const { createMemoryAuthRepository } = await import('../support/memory-auth-repository.js');
  const { createOutboxMailer } = await import('../support/outbox-mailer.js');
  const { createMemoryRateLimitStore } = await import('../support/memory-rate-limit-store.js');
  return startServer({
    repo: createMemoryAuthRepository(),
    mailer: createOutboxMailer(),
    rateLimitStore: createMemoryRateLimitStore(),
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
      console.log(`monos-cloud-api listening on ${handle.base} (development adapters, loopback only)`);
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
      // Leak-free refusal output: CloudError codes and details are fixed
      // strings; anything unexpected is reported generically without
      // err.message, which can contain local paths.
      if (err instanceof CloudError) {
        console.error(`monos-cloud-api refused to start [${err.code}]: ${err.detail}`);
      } else {
        console.error('monos-cloud-api refused to start [internal_error]');
      }
      process.exitCode = 1;
    },
  );
}
