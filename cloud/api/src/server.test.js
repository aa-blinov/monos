import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { main, startServer } from './server.js';
import { loadConfig } from './config.js';
import { CloudError } from './errors.js';
import { bootTestServer } from '../support/test-server.js';
import { createMemoryAuthRepository } from '../support/memory-auth-repository.js';
import { createMemoryVaultRepository } from '../support/memory-vault-repository.js';
import { createMemoryNoteObjectStore } from '../support/memory-note-object-store.js';
import { createOutboxMailer } from '../support/outbox-mailer.js';
import { createMemoryRateLimitStore } from '../support/memory-rate-limit-store.js';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const serverModuleUrl = pathToFileURL(fileURLToPath(new URL('./server.js', import.meta.url))).href;

const developmentConfig = loadConfig({
  NODE_ENV: 'development',
  CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
  CLOUD_BOOTSTRAP_TOKEN: 'dev-bootstrap',
});

const productionConfig = loadConfig({
  NODE_ENV: 'production',
  CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
  CLOUD_BOOTSTRAP_TOKEN: 'prod-bootstrap',
});

// Real support adapters: the development/test-only implementations the CLI
// may select after the explicit opt-in.
const memoryAdapters = () => ({
  repo: createMemoryAuthRepository(),
  mailer: createOutboxMailer(),
  rateLimitStore: createMemoryRateLimitStore(),
  vaultRepo: createMemoryVaultRepository(),
  noteObjects: createMemoryNoteObjectStore(),
});

// Fakes standing in for real production adapters: explicit isMemoryAdapter:
// false markers, the same contract app.test.js uses. The rate-limit fake
// spreads the real hit implementation because the router builds its limiters
// eagerly; its marker stays explicit for the guard.
const nonMemoryAdapters = () => ({
  repo: { isMemoryAdapter: false },
  mailer: { isMemoryAdapter: false },
  rateLimitStore: { ...createMemoryRateLimitStore(), isMemoryAdapter: false },
  vaultRepo: { isMemoryAdapter: false },
  noteObjects: { isMemoryAdapter: false },
});

const developmentEnv = (extra = {}) => ({
  NODE_ENV: 'development',
  CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
  CLOUD_BOOTSTRAP_TOKEN: 'dev-bootstrap',
  ...extra,
});

function hasCode(code) {
  return (err) => err instanceof CloudError && err.code === code;
}

// A port that is free right now, for proving that a refusal happens before
// listen: after the refusal the port must still refuse connections.
async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.listen(0, '127.0.0.1', resolve);
    probe.once('error', reject);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function assertPortClosed(port) {
  await assert.rejects(
    new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', reject);
    }),
    `expected 127.0.0.1:${port} to refuse connections`,
  );
}

function cliEnv(overrides = {}) {
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5173',
    CLOUD_BOOTSTRAP_TOKEN: 'dev-bootstrap',
    ...overrides,
  };
  // The opt-in and the port override are exactly what each test controls;
  // never let the outer environment decide them for the child.
  for (const key of ['CLOUD_ALLOW_DEV_ADAPTERS', 'CLOUD_PORT']) {
    if (!(key in overrides)) delete env[key];
  }
  return env;
}

function spawnCli(env) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: packageRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  return child;
}

function waitForExit(child, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('timed out waiting for the child process to exit'));
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function waitForListening(child, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      cleanup();
      child.kill('SIGKILL');
      reject(
        new Error(
          `timed out waiting for the listening line; stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`,
        ),
      );
    }, timeoutMs);
    const onStdout = (chunk) => {
      stdout += chunk;
      const match = stdout.match(/listening on (http:\/\/127\.0\.0\.1:(\d+))/);
      if (match) {
        cleanup();
        resolve({ base: match[1], port: Number(match[2]) });
      }
    };
    const onStderr = (chunk) => {
      stderr += chunk;
    };
    const onExit = (code) => {
      cleanup();
      reject(
        new Error(`CLI exited before listening (code=${code}); stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`),
      );
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.off('data', onStdout);
      child.stderr.off('data', onStderr);
      child.off('exit', onExit);
    };
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    child.once('exit', onExit);
  });
}

test('importing server.js opens no listener', async (t) => {
  // Proof runs in a child process: when importing the module opened a
  // listener, the child would keep running and this wait would time out
  // instead of observing a clean exit.
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import(${JSON.stringify(serverModuleUrl)}).then((m) => console.log('imported', typeof m.main, typeof m.startServer))`,
    ],
    { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  t.after(() => {
    child.kill('SIGKILL');
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const { code } = await waitForExit(child);
  assert.equal(code, 0, `stderr=${stderr}`);
  assert.match(stdout, /imported function function/);
});

test('CLI development startup refuses without the exact CLOUD_ALLOW_DEV_ADAPTERS=1 opt-in', async () => {
  for (const extra of [
    {},
    { CLOUD_ALLOW_DEV_ADAPTERS: 'true' },
    { CLOUD_ALLOW_DEV_ADAPTERS: '0' },
    { CLOUD_ALLOW_DEV_ADAPTERS: 'yes' },
    { CLOUD_ALLOW_DEV_ADAPTERS: '1 ' },
  ]) {
    const port = await freePort();
    await assert.rejects(
      () => main(developmentEnv({ ...extra, CLOUD_PORT: String(port) })),
      hasCode('dev_adapters_not_opted_in'),
      `expected opt-in ${JSON.stringify(extra)} to be refused`,
    );
    // The refusal happens before listen: the port was never bound.
    await assertPortClosed(port);
  }
});

test('CLI production startup refuses before listen even with the development opt-in', async () => {
  const port = await freePort();
  await assert.rejects(
    () =>
      main({
        NODE_ENV: 'production',
        CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
        CLOUD_BOOTSTRAP_TOKEN: 'prod-bootstrap',
        CLOUD_ALLOW_DEV_ADAPTERS: '1',
        CLOUD_PORT: String(port),
      }),
    hasCode('production_entry_point_unavailable'),
  );
  await assertPortClosed(port);
});

test('CLI production startup without origins or bootstrap secret fails loadConfig before listen', async () => {
  // The existing loadConfig production guards, verified end-to-end through
  // the new entry point rather than duplicated in it.
  const portMissingBoth = await freePort();
  await assert.rejects(
    () => main({ NODE_ENV: 'production', CLOUD_PORT: String(portMissingBoth) }),
    hasCode('missing_production_config'),
  );
  await assertPortClosed(portMissingBoth);

  const portMissingToken = await freePort();
  await assert.rejects(
    () =>
      main({
        NODE_ENV: 'production',
        CLOUD_ALLOWED_ORIGINS: 'https://cloud.example.com',
        CLOUD_PORT: String(portMissingToken),
      }),
    hasCode('missing_production_config'),
  );
  await assertPortClosed(portMissingToken);
});

test('startServer runs the existing createApp guards before listen', async () => {
  // Memory adapters under a production config: the authoritative createApp
  // guard, verified through the entry point instead of re-implemented in it.
  const portMemory = await freePort();
  await assert.rejects(
    () => startServer({ ...memoryAdapters(), config: productionConfig, port: portMemory }),
    hasCode('development_adapters_forbidden'),
  );
  await assertPortClosed(portMemory);

  // Unmarked adapters fail the adapter contract in every environment.
  const portUnmarked = await freePort();
  await assert.rejects(
    () =>
      startServer({
        repo: {},
        mailer: { isMemoryAdapter: false },
        rateLimitStore: { ...createMemoryRateLimitStore(), isMemoryAdapter: false },
        vaultRepo: { isMemoryAdapter: false },
        noteObjects: { isMemoryAdapter: false },
        config: developmentConfig,
        port: portUnmarked,
      }),
    hasCode('invalid_adapter_contract'),
  );
  await assertPortClosed(portUnmarked);

  // An omitted config fails closed.
  await assert.rejects(() => startServer({ ...memoryAdapters() }), hasCode('invalid_config'));

  // An invalid explicit port is refused before any composition or listen.
  await assert.rejects(
    () => startServer({ ...memoryAdapters(), config: developmentConfig, port: 70000 }),
    hasCode('invalid_cloud_port'),
  );
  await assert.rejects(
    () => startServer({ ...memoryAdapters(), config: developmentConfig, port: -1 }),
    hasCode('invalid_cloud_port'),
  );
});

test('startServer refuses a missing or unmarked vaultRepo or noteObjects before listen', async () => {
  for (const name of ['vaultRepo', 'noteObjects']) {
    for (const mutate of ['omitted', 'unmarked']) {
      const port = await freePort();
      const adapters = { ...memoryAdapters() };
      if (mutate === 'omitted') delete adapters[name];
      else adapters[name] = {};
      let handle;
      try {
        handle = await startServer({ ...adapters, config: developmentConfig, port });
      } catch (err) {
        assert.equal(err.code, 'invalid_adapter_contract', `expected a ${mutate} ${name} to be refused`);
        // The refusal happens before listen: the port was never bound.
        await assertPortClosed(port);
        continue;
      }
      // Pre-fix behavior composes anyway; release the listener before failing
      // so the test run cannot hang on an open server.
      await handle.stop();
      assert.fail(`expected a ${mutate} ${name} to be refused before listen`);
    }
  }
});

test('startServer refuses memory vault adapters in production before listen', async () => {
  for (const name of ['vaultRepo', 'noteObjects']) {
    const port = await freePort();
    const memoryVaultAdapter = name === 'vaultRepo' ? createMemoryVaultRepository() : createMemoryNoteObjectStore();
    let handle;
    try {
      handle = await startServer({ ...nonMemoryAdapters(), [name]: memoryVaultAdapter, config: productionConfig, port });
    } catch (err) {
      assert.equal(err.code, 'development_adapters_forbidden', `expected a memory ${name} to be refused in production`);
      await assertPortClosed(port);
      continue;
    }
    // Pre-fix behavior composes anyway; release the listener before failing so
    // the test run cannot hang on an open server.
    await handle.stop();
    assert.fail(`expected a memory ${name} to be refused in production before listen`);
  }
});

test('main with the development opt-in mounts the vault API on the loopback listener', async (t) => {
  const handle = await main(developmentEnv({ CLOUD_ALLOW_DEV_ADAPTERS: '1' }));
  t.after(() => handle.stop());

  // The vault router is mounted beside auth: without a session the vault
  // boundary answers 401, not the API-wide 404.
  const vault = await fetch(`${handle.base}/api/cloud/vault`);
  assert.equal(vault.status, 401);
  assert.deepEqual(await vault.json(), { detail: 'Authentication required', code: 'unauthorized' });

  const health = await fetch(`${handle.base}/api/cloud/health`);
  assert.equal(health.status, 200);
  await handle.stop();
  await assertPortClosed(handle.port);
});

test('startServer composes explicit non-memory adapters through createApp and serves health', async (t) => {
  for (const config of [developmentConfig, productionConfig]) {
    const handle = await startServer({ ...nonMemoryAdapters(), config });
    t.after(() => handle.stop());
    // Loopback only, with an ephemeral port by default.
    assert.equal(handle.server.address().address, '127.0.0.1');
    assert.ok(handle.port > 0, 'an ephemeral port is assigned by default');
    assert.equal(handle.base, `http://127.0.0.1:${handle.port}`);
    const response = await fetch(`${handle.base}/api/cloud/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
    await handle.stop();
    await assertPortClosed(handle.port);
    // stop() is idempotent.
    await handle.stop();
  }
});

test('main with the development opt-in binds loopback on an ephemeral port and answers health', async (t) => {
  const handle = await main(developmentEnv({ CLOUD_ALLOW_DEV_ADAPTERS: '1' }));
  t.after(() => handle.stop());
  assert.equal(handle.server.address().address, '127.0.0.1');
  assert.ok(handle.port > 0, 'an ephemeral port is assigned by default');
  assert.equal(handle.base, `http://127.0.0.1:${handle.port}`);

  const health = await fetch(`${handle.base}/api/cloud/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  // The mounted auth router answers through the same entry point: a POST
  // without an allowed Origin meets the existing Origin guard.
  const login = await fetch(`${handle.base}/api/cloud/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'nobody@example.com', password: 'not-a-real-password' }),
  });
  assert.equal(login.status, 403);
  assert.deepEqual(await login.json(), { detail: 'Origin is not allowed', code: 'origin' });

  await handle.stop();
  await assertPortClosed(handle.port);
});

test('CLOUD_PORT is an optional validated override; invalid values refuse before listen', async (t) => {
  for (const raw of ['abc', '12x', '-1', '65536', '1.5', ' 80', '0x50']) {
    await assert.rejects(
      () => main(developmentEnv({ CLOUD_ALLOW_DEV_ADAPTERS: '1', CLOUD_PORT: raw })),
      hasCode('invalid_cloud_port'),
      `expected CLOUD_PORT=${JSON.stringify(raw)} to be refused`,
    );
  }

  // An empty override means the ephemeral default, not a refusal.
  const ephemeral = await main(developmentEnv({ CLOUD_ALLOW_DEV_ADAPTERS: '1', CLOUD_PORT: '' }));
  t.after(() => ephemeral.stop());
  assert.ok(ephemeral.port > 0);
  await ephemeral.stop();
  await assertPortClosed(ephemeral.port);

  // A valid override binds exactly that port.
  const port = await freePort();
  const handle = await main(developmentEnv({ CLOUD_ALLOW_DEV_ADAPTERS: '1', CLOUD_PORT: String(port) }));
  t.after(() => handle.stop());
  assert.equal(handle.port, port);
  const response = await fetch(`${handle.base}/api/cloud/health`);
  assert.equal(response.status, 200);
  await handle.stop();
  await assertPortClosed(port);
});

test('CLI development path starts, answers health, and stops without leaving a listener', async (t) => {
  const child = spawnCli(cliEnv({ CLOUD_ALLOW_DEV_ADAPTERS: '1' }));
  t.after(() => {
    child.kill('SIGKILL');
  });
  const { base, port } = await waitForListening(child);

  const health = await fetch(`${base}/api/cloud/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  // The real CLI serves the mounted auth router, not a stub.
  const login = await fetch(`${base}/api/cloud/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'nobody@example.com', password: 'not-a-real-password' }),
  });
  assert.equal(login.status, 403);
  assert.deepEqual(await login.json(), { detail: 'Origin is not allowed', code: 'origin' });

  // SIGTERM shuts the server down gracefully and the port is released.
  child.kill('SIGTERM');
  const { code } = await waitForExit(child);
  assert.equal(code, 0);
  await assertPortClosed(port);
});

test('CLI without the opt-in exits non-zero, names the refusal code, and never listens', async (t) => {
  const child = spawnCli(cliEnv());
  t.after(() => {
    child.kill('SIGKILL');
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const { code } = await waitForExit(child);
  assert.equal(code, 1);
  assert.match(stderr, /dev_adapters_not_opted_in/);
  assert.doesNotMatch(stdout, /listening on/);
});

// --- M-1: CLI stderr never prints secret-bearing environment values ---

test('M-1: CLI stderr names the refusal code but never prints secret-bearing origins or NODE_ENV', async (t) => {
  const secret = 'super-secret-credential-value';
  for (const env of [
    cliEnv({ CLOUD_ALLOWED_ORIGINS: `https://user:${secret}@evil.example.com` }),
    cliEnv({ CLOUD_ALLOWED_ORIGINS: 'https://example.com/*' }),
    cliEnv({ NODE_ENV: secret }),
  ]) {
    const child = spawnCli(env);
    t.after(() => child.kill('SIGKILL'));
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const { code } = await waitForExit(child);
    assert.equal(code, 1);
    assert.match(stderr, /monos-cloud-api refused to start \[[a-z_]+\]/, 'a stable code is printed');
    assert.ok(!stderr.includes(secret), `stderr leaked a secret: ${stderr}`);
    assert.ok(!stderr.includes('user:'), `stderr leaked userinfo: ${stderr}`);
    assert.ok(!stderr.includes('@evil.example.com'), `stderr leaked the origin: ${stderr}`);
  }
});

// --- M-3: stop() is retryable after a failed close and idempotent when closed ---

test('M-3: stop() can be retried after a failed close and leaves no listener', async (t) => {
  const handle = await startServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => handle.stop());
  // Fault injection: the first close fails, a later close succeeds.
  const originalClose = handle.server.close.bind(handle.server);
  let closeCalls = 0;
  handle.server.close = (callback) => {
    closeCalls += 1;
    if (closeCalls === 1) {
      const err = new Error('injected close failure');
      err.code = 'EINJECTED';
      callback(err);
      return;
    }
    originalClose(callback);
  };

  await assert.rejects(() => handle.stop(), /injected close failure/, 'the first close fails');
  await handle.stop(); // a retry after a failed close succeeds
  await handle.stop(); // idempotent after success
  await assertPortClosed(handle.port);
  assert.ok(closeCalls >= 2, 'the close was actually retried');
});

test('M-3: stop() is idempotent when the server was already closed externally', async (t) => {
  const handle = await startServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => handle.stop());
  // Close the server externally, then stop() must treat it as idempotent success.
  await new Promise((resolve) => handle.server.close(resolve));
  handle.server.closeAllConnections();
  await handle.stop();
  await handle.stop();
  await assertPortClosed(handle.port);
});

// --- M-4: post-listen errors are persistently observed, never swallowed ---

test('M-4: multiple post-listen errors are all observed and none becomes an uncaught exception', async (t) => {
  const observed = [];
  const handle = await startServer({
    ...memoryAdapters(),
    config: developmentConfig,
    onServerError: (err) => observed.push(err),
  });
  t.after(() => handle.stop());
  // Emit several post-listen errors. With only a settled once('error') startup
  // listener, the first would be swallowed and the second would throw as an
  // uncaught exception; the persistent handler must observe every one.
  handle.server.emit('error', new Error('first /Users/secret/path'));
  handle.server.emit('error', new Error('second'));
  handle.server.emit('error', new Error('third'));
  assert.equal(observed.length, 3, 'every post-listen error reaches the observer');
  assert.equal(observed[0].message, 'first /Users/secret/path');
  // The server still answers; it did not crash.
  const health = await fetch(`${handle.base}/api/cloud/health`);
  assert.equal(health.status, 200);
  await handle.stop();
  await assertPortClosed(handle.port);
});

test('M-4: the test server applies the same persistent post-listen error discipline', async (t) => {
  const observed = [];
  const handle = await bootTestServer({
    ...memoryAdapters(),
    config: developmentConfig,
    onServerError: (err) => observed.push(err),
  });
  t.after(() => handle.stop());
  handle.server.emit('error', new Error('first'));
  handle.server.emit('error', new Error('second'));
  assert.equal(observed.length, 2, 'the test server observes every post-listen error');
  const health = await handle.call('GET', '/api/cloud/health');
  assert.equal(health.status, 200);
  await handle.stop();
});

test('M-3: the test server stop() is retryable after a failed close and idempotent when closed', async (t) => {
  const handle = await bootTestServer({ ...memoryAdapters(), config: developmentConfig });
  t.after(() => handle.stop());
  const originalClose = handle.server.close.bind(handle.server);
  let closeCalls = 0;
  handle.server.close = (callback) => {
    closeCalls += 1;
    if (closeCalls === 1) {
      const err = new Error('injected close failure');
      err.code = 'EINJECTED';
      callback(err);
      return;
    }
    originalClose(callback);
  };
  await assert.rejects(() => handle.stop(), /injected close failure/);
  await handle.stop();
  await handle.stop();
  const { port } = new URL(handle.base);
  await assertPortClosed(Number(port));
});
