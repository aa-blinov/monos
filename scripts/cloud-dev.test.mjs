import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCloudDevConfig } from './cloud-dev.mjs';

// The parent contract of the loopback Cloud dev stand (scripts/cloud-dev.mjs).
// Unit tests pin the exact environment names, defaults, port and origin
// validation, and the leak-free refusal messages. Integration tests spawn the
// real parent script and prove: validation before any listener, the startup
// order API → outbox → Vite, readiness of all three before the single
// MONOS_CLOUD_DEV_READY line, partial-startup cleanup, idempotent SIGINT/SIGTERM
// cleanup with port release, occupied-port refusal that never kills a
// pre-existing process, generated-token output discipline, and cleanup after an
// unexpected child exit.

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const scriptPath = path.join(repoRoot, 'scripts', 'cloud-dev.mjs');
const READY_PATTERN = /^MONOS_CLOUD_DEV_READY web=(\S+) api=(\S+) outbox=(\S+)$/m;
const TOKEN_PATTERN = /^MONOS_CLOUD_DEV_BOOTSTRAP_TOKEN=(\S+)$/gm;

// ---------------------------------------------------------------------------
// Unit contract: parseCloudDevConfig
// ---------------------------------------------------------------------------

test('defaults: exact environment names, ports, and the two canonical loopback origins in order', () => {
  assert.deepEqual(parseCloudDevConfig({}), {
    webPort: 5174,
    apiPort: 8001,
    outboxPort: 8002,
    allowedOrigins: ['http://localhost:5174', 'http://127.0.0.1:5174'],
    originsCsv: 'http://localhost:5174,http://127.0.0.1:5174',
    bootstrapToken: null,
  });
});

test('the exact environment names are honored and the origins follow the selected web port', () => {
  const config = parseCloudDevConfig({
    CLOUD_WEB_PORT: '6001',
    CLOUD_PORT: '7001',
    CLOUD_OUTBOX_PORT: '8101',
    CLOUD_ALLOWED_ORIGINS: 'http://127.0.0.1:6001,http://localhost:6001',
    CLOUD_BOOTSTRAP_TOKEN: 'supplied-token',
  });
  assert.equal(config.webPort, 6001);
  assert.equal(config.apiPort, 7001);
  assert.equal(config.outboxPort, 8101);
  // An override names the same two canonical origins; the parent normalizes
  // them to the canonical order regardless of the order supplied.
  assert.deepEqual(config.allowedOrigins, ['http://localhost:6001', 'http://127.0.0.1:6001']);
  assert.equal(config.originsCsv, 'http://localhost:6001,http://127.0.0.1:6001');
  assert.equal(config.bootstrapToken, 'supplied-token');
});

test('an empty origins or token variable behaves as unset for origins and is refused for the token', () => {
  const defaults = parseCloudDevConfig({ CLOUD_ALLOWED_ORIGINS: '' });
  assert.deepEqual(defaults.allowedOrigins, ['http://localhost:5174', 'http://127.0.0.1:5174']);
  const whitespace = parseCloudDevConfig({ CLOUD_ALLOWED_ORIGINS: '   ' });
  assert.deepEqual(whitespace.allowedOrigins, ['http://localhost:5174', 'http://127.0.0.1:5174']);
  assert.throws(() => parseCloudDevConfig({ CLOUD_BOOTSTRAP_TOKEN: '' }), /CLOUD_BOOTSTRAP_TOKEN/);
  assert.throws(() => parseCloudDevConfig({ CLOUD_BOOTSTRAP_TOKEN: '   ' }), /CLOUD_BOOTSTRAP_TOKEN/);
});

test('ports must be distinct integers from 1 through 65535, refused with fixed leak-free messages', () => {
  const invalid = ['abc', '0', '65536', '-1', '1.5', '80 ', ' 80', '0x50', '+80', '８０', '1e3', 'NaN'];
  for (const raw of invalid) {
    for (const name of ['CLOUD_WEB_PORT', 'CLOUD_PORT', 'CLOUD_OUTBOX_PORT']) {
      assert.throws(
        () => parseCloudDevConfig({ [name]: raw }),
        (err) => {
          assert.match(err.message, /integer between 1 and 65535/);
          assert.ok(!err.message.includes(raw), `the refusal echoed ${raw}`);
          return true;
        },
        `${name}=${raw} must be refused`,
      );
    }
  }
  // Unset or exactly empty means the default.
  assert.equal(parseCloudDevConfig({ CLOUD_PORT: '' }).apiPort, 8001);
  // Distinctness across all three.
  assert.throws(() => parseCloudDevConfig({ CLOUD_WEB_PORT: '5000', CLOUD_PORT: '5000' }), /distinct/);
  assert.throws(() => parseCloudDevConfig({ CLOUD_PORT: '5000', CLOUD_OUTBOX_PORT: '5000' }), /distinct/);
  assert.throws(
    () => parseCloudDevConfig({ CLOUD_WEB_PORT: '5000', CLOUD_PORT: '5000', CLOUD_OUTBOX_PORT: '5000' }),
    /distinct/,
  );
});

test('an origins override must name exactly the two canonical loopback origins for the web port', () => {
  const refused = [
    'http://localhost:5174/',
    'http://localhost:5174,http://127.0.0.1:5174/',
    'http://*:5174,http://127.0.0.1:5174',
    'https://localhost:5174,http://127.0.0.1:5174',
    'http://localhost:9999,http://127.0.0.1:9999',
    'http://localhost:5174',
    'http://localhost:5174,http://127.0.0.1:5174,http://localhost:5174',
    'http://user@localhost:5174,http://127.0.0.1:5174',
    'http://localhost:5174/x,http://127.0.0.1:5174',
    'http://localhost:5174?x=1,http://127.0.0.1:5174',
    'http://localhost:5174#f,http://127.0.0.1:5174',
    'http://127.0.0.1:5174,http://127.0.0.1:5174',
    'http://localhost:5174,',
    'localhost:5174,127.0.0.1:5174',
  ];
  for (const raw of refused) {
    assert.throws(
      () => parseCloudDevConfig({ CLOUD_ALLOWED_ORIGINS: raw }),
      (err) => {
        assert.match(err.message, /CLOUD_ALLOWED_ORIGINS/);
        assert.ok(!err.message.includes(raw), `the refusal echoed ${raw}`);
        return true;
      },
      `origins override ${raw} must be refused`,
    );
  }
  // The exact pair in the canonical order is accepted unchanged.
  const canonical = parseCloudDevConfig({
    CLOUD_ALLOWED_ORIGINS: 'http://localhost:5174,http://127.0.0.1:5174',
  });
  assert.equal(canonical.originsCsv, 'http://localhost:5174,http://127.0.0.1:5174');
});

// ---------------------------------------------------------------------------
// Integration contract: the real parent script
// ---------------------------------------------------------------------------

function parentEnv(overrides) {
  const env = { ...process.env, ...overrides };
  // The outer environment never decides the stand's contract for the child.
  for (const key of [
    'CLOUD_WEB_PORT',
    'CLOUD_PORT',
    'CLOUD_OUTBOX_PORT',
    'CLOUD_ALLOWED_ORIGINS',
    'CLOUD_BOOTSTRAP_TOKEN',
    'CLOUD_E2E_BOOTSTRAP_TOKEN',
    'NODE_ENV',
    'VITE_CLOUD_API_URL',
  ]) {
    if (!(key in overrides)) delete env[key];
  }
  return env;
}

function startParent(overrides) {
  const child = spawn(process.execPath, [scriptPath], {
    cwd: repoRoot,
    env: parentEnv(overrides),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  return { child, stdout: () => stdout, stderr: () => stderr };
}

function stopParent(parent) {
  if (parent.child.exitCode === null && parent.child.signalCode === null) {
    parent.child.kill('SIGKILL');
  }
}

function waitExit(child, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`process did not exit within ${timeoutMs}ms`)), timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function waitFor(read, { timeoutMs = 120000, intervalMs = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function tryConnect(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect(port, host);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(2000, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function portOpenAny(port) {
  return (await tryConnect(port, '127.0.0.1')) || (await tryConnect(port, '::1'));
}

async function assertPortClosed(port) {
  assert.equal(await tryConnect(port, '127.0.0.1'), false, `port ${port} (IPv4) must refuse connections`);
  assert.equal(await tryConnect(port, '::1'), false, `port ${port} (IPv6) must refuse connections`);
}

async function freePorts(count) {
  const probes = [];
  const ports = [];
  for (let i = 0; i < count; i += 1) {
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.listen(0, '127.0.0.1', resolve);
      probe.once('error', reject);
    });
    probes.push(probe);
    ports.push(probe.address().port);
  }
  await Promise.all(probes.map((probe) => new Promise((resolve) => probe.close(resolve))));
  return ports;
}

async function occupy(port, host) {
  const server = net.createServer();
  // Track connections so release() can destroy them: an occupier that accepts
  // TCP but never answers HTTP leaves the stand's readiness probe hanging, and
  // server.close() alone would wait on those sockets forever.
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.listen(port, host, resolve);
    server.once('error', reject);
  });
  return { server, sockets };
}

async function release(occupier) {
  for (const socket of occupier.sockets) socket.destroy();
  await new Promise((resolve) => occupier.server.close(resolve));
}

function standEnv(webPort, apiPort, outboxPort, extra = {}) {
  return {
    CLOUD_WEB_PORT: String(webPort),
    CLOUD_PORT: String(apiPort),
    CLOUD_OUTBOX_PORT: String(outboxPort),
    ...extra,
  };
}

test('refuses invalid configuration before any listener opens and never echoes the value', async () => {
  const cases = [
    { override: { CLOUD_PORT: 'abc' }, echoed: 'abc' },
    { override: { CLOUD_WEB_PORT: '0' }, echoed: null },
    { override: { CLOUD_OUTBOX_PORT: '65536' }, echoed: '65536' },
    { override: { CLOUD_WEB_PORT: '5000', CLOUD_PORT: '5000' }, echoed: null },
    { override: { CLOUD_ALLOWED_ORIGINS: 'http://*:5174,http://127.0.0.1:5174' }, echoed: 'http://*:5174' },
    {
      override: { CLOUD_ALLOWED_ORIGINS: 'http://localhost:5174/,http://127.0.0.1:5174' },
      echoed: 'http://localhost:5174/',
    },
    { override: { CLOUD_BOOTSTRAP_TOKEN: '   ' }, echoed: null },
  ];
  for (const { override, echoed } of cases) {
    const [webPort, apiPort, outboxPort] = await freePorts(3);
    const parent = startParent({ ...standEnv(webPort, apiPort, outboxPort), ...override });
    try {
      const { code } = await waitExit(parent.child, 20000);
      assert.notEqual(code, 0, `expected a nonzero exit for ${JSON.stringify(override)}`);
      const output = parent.stdout() + parent.stderr();
      assert.ok(!output.includes('MONOS_CLOUD_DEV_READY'), `no READY line for ${JSON.stringify(override)}`);
      if (echoed) {
        assert.ok(!output.includes(echoed), `the refusal echoed ${echoed}: ${output.slice(0, 200)}`);
      }
      await assertPortClosed(webPort);
      await assertPortClosed(apiPort);
      await assertPortClosed(outboxPort);
    } finally {
      stopParent(parent);
    }
  }
});

test('an occupied port fails the new stand, releases what already opened, and never kills the pre-existing process', async () => {
  // API port occupied: nothing else ever opens.
  {
    const [webPort, apiPort, outboxPort] = await freePorts(3);
    const occupier = await occupy(apiPort, '127.0.0.1');
    const parent = startParent(standEnv(webPort, apiPort, outboxPort, { CLOUD_BOOTSTRAP_TOKEN: 't' }));
    try {
      const { code } = await waitExit(parent.child, 20000);
      assert.notEqual(code, 0);
      assert.equal(await portOpenAny(apiPort), true, 'the pre-existing API-port process is untouched');
      await assertPortClosed(webPort);
      await assertPortClosed(outboxPort);
    } finally {
      stopParent(parent);
      await release(occupier);
    }
  }
  // Outbox port occupied: the API opened first (startup order API → outbox)
  // and is released again by the partial-startup cleanup.
  {
    const [webPort, apiPort, outboxPort] = await freePorts(3);
    const occupier = await occupy(outboxPort, '127.0.0.1');
    const parent = startParent(standEnv(webPort, apiPort, outboxPort, { CLOUD_BOOTSTRAP_TOKEN: 't' }));
    try {
      const { code } = await waitExit(parent.child, 20000);
      assert.notEqual(code, 0);
      assert.equal(await portOpenAny(outboxPort), true, 'the pre-existing outbox-port process is untouched');
      await assertPortClosed(apiPort);
      await assertPortClosed(webPort);
    } finally {
      stopParent(parent);
      await release(occupier);
    }
  }
  // Web port occupied on both loopback families: Vite (strictPort) fails last,
  // and the API and outbox that opened before it are released.
  {
    const [webPort, apiPort, outboxPort] = await freePorts(3);
    const occupier4 = await occupy(webPort, '127.0.0.1');
    const occupier6 = await occupy(webPort, '::1');
    const parent = startParent(standEnv(webPort, apiPort, outboxPort, { CLOUD_BOOTSTRAP_TOKEN: 't' }));
    try {
      const { code } = await waitExit(parent.child, 60000);
      assert.notEqual(code, 0);
      assert.equal(await portOpenAny(webPort), true, 'the pre-existing web-port process is untouched');
      await assertPortClosed(apiPort);
      await assertPortClosed(outboxPort);
    } finally {
      stopParent(parent);
      await release(occupier4);
      await release(occupier6);
    }
  }
});

test('starts the full stand, prints one READY line with the three URLs after all three answer, and cleans up idempotently on SIGINT', async () => {
  const [webPort, apiPort, outboxPort] = await freePorts(3);
  const token = 'supplied-test-token';
  const parent = startParent(standEnv(webPort, apiPort, outboxPort, { CLOUD_BOOTSTRAP_TOKEN: token }));
  try {
    const line = await waitFor(() => parent.stdout().match(READY_PATTERN)?.[0], { label: 'MONOS_CLOUD_DEV_READY' });
    assert.equal(
      line,
      `MONOS_CLOUD_DEV_READY web=http://localhost:${webPort} api=http://127.0.0.1:${apiPort} outbox=http://127.0.0.1:${outboxPort}`,
    );
    assert.equal(parent.stdout().match(/^MONOS_CLOUD_DEV_READY /gm)?.length, 1, 'exactly one READY line');
    assert.ok(!parent.stdout().includes(token), 'a supplied token is never printed');
    assert.ok(!parent.stderr().includes(token));

    // Readiness of all three: each answers after the READY line.
    const apiHealth = await (await fetch(`http://127.0.0.1:${apiPort}/api/cloud/health`)).text();
    assert.deepEqual(JSON.parse(apiHealth), { status: 'ok' });
    const outboxHealth = await (await fetch(`http://127.0.0.1:${outboxPort}/health`)).text();
    assert.deepEqual(JSON.parse(outboxHealth), { status: 'ok' });
    const messages = await (await fetch(`http://127.0.0.1:${outboxPort}/messages`)).text();
    assert.deepEqual(JSON.parse(messages), { messages: [] });
    const web = await fetch(`http://localhost:${webPort}/cloud.html`);
    assert.equal(web.status, 200);
    const html = await web.text();
    assert.match(html, /cloud-main\.js/, 'the web stand serves the Cloud entry');

    // The supplied token appears in no HTTP response.
    for (const text of [apiHealth, outboxHealth, messages, html]) {
      assert.ok(!text.includes(token), 'the supplied token never appears in an HTTP response');
    }

    // SIGINT twice: the cleanup is idempotent and the exit is clean.
    parent.child.kill('SIGINT');
    parent.child.kill('SIGINT');
    const { code } = await waitExit(parent.child, 60000);
    assert.equal(code, 0);
    await assertPortClosed(webPort);
    await assertPortClosed(apiPort);
    await assertPortClosed(outboxPort);
  } finally {
    stopParent(parent);
  }
});

test('prints a generated bootstrap token exactly once in the setup output, nowhere else, and cleans up on SIGTERM', async () => {
  const [webPort, apiPort, outboxPort] = await freePorts(3);
  const parent = startParent(standEnv(webPort, apiPort, outboxPort));
  try {
    await waitFor(() => parent.stdout().match(READY_PATTERN)?.[0], { label: 'MONOS_CLOUD_DEV_READY' });
    const matches = [...parent.stdout().matchAll(TOKEN_PATTERN)];
    assert.equal(matches.length, 1, 'exactly one generated-token line in the setup output');
    const token = matches[0][1];
    assert.ok(token.length >= 32, 'the generated token is cryptographically random material');
    assert.equal(parent.stdout().split(token).length - 1, 1, 'the token appears exactly once in the output');
    assert.ok(!parent.stderr().includes(token));

    // The token appears in no HTTP response.
    const notFound = await (await fetch(`http://127.0.0.1:${apiPort}/api/cloud/nope`)).text();
    const web = await (await fetch(`http://localhost:${webPort}/cloud.html`)).text();
    const messages = await (await fetch(`http://127.0.0.1:${outboxPort}/messages`)).text();
    for (const text of [notFound, web, messages]) {
      assert.ok(!text.includes(token), 'the generated token never appears in an HTTP response');
    }

    // The printed token is the live one: it bootstraps the owner over HTTP with
    // the exact canonical web origin.
    const bootstrap = await fetch(`http://127.0.0.1:${apiPort}/api/cloud/auth/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://localhost:${webPort}` },
      body: JSON.stringify({ bootstrapToken: token, email: 'owner@example.test', password: 'owner-password-123' }),
    });
    const bootstrapText = await bootstrap.text();
    assert.equal(bootstrap.status, 201, bootstrapText);
    assert.ok(!bootstrapText.includes(token), 'the bootstrap answer never echoes the token');

    parent.child.kill('SIGTERM');
    const { code } = await waitExit(parent.child, 60000);
    assert.equal(code, 0);
    await assertPortClosed(webPort);
    await assertPortClosed(apiPort);
    await assertPortClosed(outboxPort);
  } finally {
    stopParent(parent);
  }
});

test('cleans up the remaining listeners and exits nonzero when the Vite child exits unexpectedly', async () => {
  const [webPort, apiPort, outboxPort] = await freePorts(3);
  const parent = startParent(standEnv(webPort, apiPort, outboxPort, { CLOUD_BOOTSTRAP_TOKEN: 't' }));
  try {
    await waitFor(() => parent.stdout().match(READY_PATTERN)?.[0], { label: 'MONOS_CLOUD_DEV_READY' });
    // The parent spawned Vite directly with Node, so it owns exactly one child.
    const childPids = execFileSync('pgrep', ['-P', String(parent.child.pid)], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter(Boolean);
    assert.equal(childPids.length, 1, 'the parent owns exactly one child process (Vite)');
    process.kill(Number(childPids[0]), 'SIGKILL');
    const { code } = await waitExit(parent.child, 60000);
    assert.notEqual(code, 0, 'an unexpected child exit exits nonzero');
    await assertPortClosed(webPort);
    await assertPortClosed(apiPort);
    await assertPortClosed(outboxPort);
  } finally {
    stopParent(parent);
  }
});
