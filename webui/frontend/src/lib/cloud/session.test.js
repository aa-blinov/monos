import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get } from 'svelte/store';
import {
  acceptInvite,
  bootstrapCloudSession,
  bootstrapOwner,
  captureReturnTo,
  cloudErrorCode,
  cloudErrorText,
  cloudSession,
  cloudSessionGate,
  confirmRecovery,
  configureCloudSessionReload,
  consumeReturnTo,
  invite,
  isCloudAuthPath,
  login,
  logout,
  requestRecovery,
  requestVerification,
  verifyEmail,
} from './session.js';
import { ApiError } from '../api/client.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../vault/runtime.js';
import * as sessionApi from './session.js';

// The Cloud session module over the identity routes at /api/cloud/auth and the
// vault answer at /api/cloud/vault. Every request is same-origin JSON with
// explicit credentials; no token is ever persisted. The breaks these tests
// catch: a boot that mounts anything before a verified session, a vault or
// Local request before verification, a 401 or account change that leaves the
// previous account's runtime installed, a logout that reloads before revoking,
// and a server `code` that renders as a raw word instead of a localized line.

const ME = '/api/cloud/auth/me';
const VAULT = '/api/cloud/vault';
const UUID = '123e4567-e89b-42d3-a456-426614174000';
const NOTE_UUID = '123e4567-e89b-42d3-a456-426614174999';

const verifiedUser = { id: 'user-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1737000000000 };
const unverifiedUser = { id: 'user-2', email: 'member@example.com', role: 'member', verifiedAt: null };
const otherUser = { id: 'user-3', email: 'other@example.com', role: 'member', verifiedAt: 1737000000000 };
const vaultAnswer = { vault: { id: 'vault-1' }, capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] };

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function emptyResponse(status = 204) {
  return { ok: status >= 200 && status < 300, status, json: async () => null, text: async () => '' };
}

// A fetch double that records every call and answers from a route table.
// `routes` maps a URL to a response object or a function (url, init) => response;
// a function may throw to simulate a network failure. Unmatched URLs throw, so a
// request the session must never make fails the test loudly instead of passing silently.
function installFetch(routes, events = null) {
  const calls = [];
  const record = (entry) => {
    calls.push(entry);
    if (events) events.push(entry);
  };
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    record({ url: target, init, method: init.method || 'GET' });
    const route = routes[target];
    if (route === undefined) throw new Error(`unexpected request: ${target}`);
    const response = typeof route === 'function' ? route(target, init) : route;
    if (response instanceof Error) throw response;
    return response;
  };
  return calls;
}

function resetSession() {
  configureVaultRuntime(null);
  configureCloudSessionReload(() => {});
  consumeReturnTo();
  cloudSession.set({ status: 'loading', user: null });
}

beforeEach(() => resetSession());

test('GET /me answering 401 boots to anonymous with no vault and no Local request', async () => {
  const calls = installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  const result = await bootstrapCloudSession();
  assert.equal(result.status, 'anonymous');
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.deepEqual(calls.map((c) => c.url), [ME], 'only the session read happens; no vault, no Local /api request');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('a verified /me boots through the vault answer and installs the Cloud runtime', async () => {
  const calls = installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const result = await bootstrapCloudSession();
  assert.equal(result.status, 'verified');
  assert.equal(result.vaultId, 'vault-1');
  assert.deepEqual(result.capabilities, vaultAnswer.capabilities);
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.deepEqual(calls.map((c) => c.url), [ME, VAULT]);
  for (const call of calls) assert.equal(call.init.credentials, 'same-origin');
  const runtime = getVaultRuntime();
  assert.equal(runtime.mode, 'cloud');
  assert.equal(runtime.vaultId, 'vault-1');
  assert.deepEqual(runtime.user, verifiedUser);
  assert.deepEqual(runtime.capabilities, ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'cloud.session']);
  assert.equal(typeof runtime.onUnauthorized, 'function');
});

test('an unverified /me boots to the auth-only state with no vault request and no runtime', async () => {
  const calls = installFetch({ [ME]: jsonResponse(200, { user: unverifiedUser }) });
  const result = await bootstrapCloudSession();
  assert.equal(result.status, 'unverified');
  assert.deepEqual(get(cloudSession), { status: 'unverified', user: unverifiedUser });
  assert.deepEqual(calls.map((c) => c.url), [ME], 'an unverified account never reaches the vault routes');
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('a network failure on /me rethrows, leaves the session unresolved, and requests nothing else', async () => {
  const calls = installFetch({ [ME]: new Error('network down') });
  await assert.rejects(bootstrapCloudSession(), (err) => err instanceof ApiError && err.status === 0);
  assert.deepEqual(get(cloudSession), { status: 'loading', user: null }, 'a network failure is not a 401 and proves nothing');
  assert.deepEqual(calls.map((c) => c.url), [ME]);
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('a 401 from the vault answer after a verified /me falls back to anonymous', async () => {
  const calls = installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }),
  });
  const result = await bootstrapCloudSession();
  assert.equal(result.status, 'anonymous');
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.deepEqual(calls.map((c) => c.url), [ME, VAULT]);
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('a network failure on the vault answer rethrows and installs no runtime', async () => {
  installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: new Error('network down'),
  });
  await assert.rejects(bootstrapCloudSession(), (err) => err instanceof ApiError && err.status === 0);
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('login posts same-origin JSON and establishes the verified session', async () => {
  const calls = installFetch({
    '/api/cloud/auth/login': jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const result = await login({ email: 'owner@example.com', password: 'secret' });
  assert.equal(result.status, 'verified');
  const loginCall = calls.find((c) => c.url === '/api/cloud/auth/login');
  assert.equal(loginCall.method, 'POST');
  assert.equal(loginCall.init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(loginCall.init.body), { email: 'owner@example.com', password: 'secret' });
  assert.equal(getVaultRuntime().mode, 'cloud');
});

test('login refuses invalid credentials with the server code and changes no state', async () => {
  cloudSession.set({ status: 'anonymous', user: null });
  installFetch({
    '/api/cloud/auth/login': jsonResponse(401, { detail: 'Invalid email or password', code: 'invalid_credentials' }),
  });
  await assert.rejects(
    login({ email: 'owner@example.com', password: 'wrong' }),
    (err) => err instanceof ApiError && err.status === 401 && err.body?.code === 'invalid_credentials',
  );
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('login of an unverified account surfaces email_not_verified and creates no runtime', async () => {
  installFetch({
    '/api/cloud/auth/login': jsonResponse(403, { detail: 'Email address is not verified', code: 'email_not_verified' }),
  });
  await assert.rejects(
    login({ email: 'member@example.com', password: 'secret' }),
    (err) => err instanceof ApiError && err.status === 403 && err.body?.code === 'email_not_verified',
  );
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('logout revokes, then clears the session, then reloads — in that order', async () => {
  const order = [];
  const calls = installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
    '/api/cloud/auth/logout': () => {
      order.push('revoke');
      return emptyResponse(204);
    },
  });
  configureCloudSessionReload(() => order.push('reload'));
  await bootstrapCloudSession();
  assert.equal(getVaultRuntime().mode, 'cloud');
  await logout();
  assert.deepEqual(order, ['revoke', 'reload'], 'the revoke lands before the reload');
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
  const logoutCall = calls.find((c) => c.url === '/api/cloud/auth/logout');
  assert.equal(logoutCall.method, 'POST');
  assert.equal(logoutCall.init.credentials, 'same-origin');
});

test('logout on an already-revoked session (401) still clears and reloads', async () => {
  const events = [];
  installFetch({
    '/api/cloud/auth/logout': jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }),
  });
  configureCloudSessionReload(() => events.push('reload'));
  cloudSession.set({ status: 'verified', user: verifiedUser });
  await logout();
  assert.deepEqual(events, ['reload']);
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
});

test('logout on a network failure rethrows, keeps the session, and never reloads', async () => {
  const events = [];
  installFetch({ '/api/cloud/auth/logout': new Error('network down') });
  configureCloudSessionReload(() => events.push('reload'));
  configureVaultRuntime(createCloudRuntime({ user: verifiedUser, vaultId: 'vault-1', capabilities: vaultAnswer.capabilities }));
  cloudSession.set({ status: 'verified', user: verifiedUser });
  await assert.rejects(logout(), (err) => err instanceof ApiError && err.status === 0);
  assert.deepEqual(events, [], 'no reload when the revoke did not happen');
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.equal(getVaultRuntime().mode, 'cloud');
});

test('accept-invite creates a verified session; verification/recovery requests and confirm are 204 calls', async () => {
  cloudSession.set({ status: 'anonymous', user: null });
  const calls = installFetch({
    '/api/cloud/auth/accept-invite': jsonResponse(201, { user: verifiedUser }),
    '/api/cloud/vault': jsonResponse(200, vaultAnswer),
    '/api/cloud/auth/verification/request': emptyResponse(204),
    '/api/cloud/auth/recovery/request': emptyResponse(204),
    '/api/cloud/auth/recovery/confirm': emptyResponse(204),
  });
  const accepted = await acceptInvite({ code: 'invite-code', password: 'secret' });
  assert.equal(accepted.status, 'verified');
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.equal(getVaultRuntime().mode, 'cloud');

  await requestVerification({ email: 'member@example.com' });
  await requestRecovery({ email: 'member@example.com' });
  await confirmRecovery({ code: 'recovery-code', password: 'new-secret' });
  assert.deepEqual(
    calls.map((c) => [c.method, c.url]),
    [
      ['POST', '/api/cloud/auth/accept-invite'],
      ['GET', '/api/cloud/vault'],
      ['POST', '/api/cloud/auth/verification/request'],
      ['POST', '/api/cloud/auth/recovery/request'],
      ['POST', '/api/cloud/auth/recovery/confirm'],
    ],
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), { code: 'invite-code', password: 'secret' });
  assert.deepEqual(JSON.parse(calls[2].init.body), { email: 'member@example.com' });
  assert.deepEqual(JSON.parse(calls[4].init.body), { code: 'recovery-code', password: 'new-secret' });
  for (const call of calls) assert.equal(call.init.credentials, 'same-origin');
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser }, 'verification/recovery 204 calls keep the accepted session intact');
  assert.equal(getVaultRuntime().mode, 'cloud');
});

test('invite posts to the owner route and surfaces owner_required', async () => {
  const calls = installFetch({ '/api/cloud/auth/invitations': emptyResponse(204) });
  await invite({ email: 'friend@example.com' });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, '/api/cloud/auth/invitations');
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: 'friend@example.com' });

  installFetch({
    '/api/cloud/auth/invitations': jsonResponse(403, { detail: 'Owner role required', code: 'owner_required' }),
  });
  await assert.rejects(invite({ email: 'friend@example.com' }), (err) => err.body?.code === 'owner_required');
});

test('bootstrapOwner succeeds into a verified session and refuses a closed bootstrap with its code', async () => {
  const calls = installFetch({
    '/api/cloud/auth/bootstrap': jsonResponse(201, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const result = await bootstrapOwner({ bootstrapToken: 'token', email: 'owner@example.com', password: 'secret' });
  assert.equal(result.status, 'verified');
  assert.deepEqual(JSON.parse(calls[0].init.body), { bootstrapToken: 'token', email: 'owner@example.com', password: 'secret' });
  assert.equal(getVaultRuntime().mode, 'cloud');

  resetSession();
  installFetch({
    '/api/cloud/auth/bootstrap': jsonResponse(403, { detail: 'Bootstrap is closed', code: 'bootstrap_closed' }),
  });
  await assert.rejects(
    bootstrapOwner({ bootstrapToken: 'token', email: 'owner@example.com', password: 'secret' }),
    (err) => err.status === 403 && err.body?.code === 'bootstrap_closed',
  );
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('verifyEmail establishes the verified session from the verification answer', async () => {
  const calls = installFetch({
    '/api/cloud/auth/verify-email': jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const result = await verifyEmail({ code: 'verification-code' });
  assert.equal(result.status, 'verified');
  assert.deepEqual(JSON.parse(calls[0].init.body), { code: 'verification-code' });
  assert.equal(getVaultRuntime().mode, 'cloud');
});

test('verifyEmail refuses an invalid code with the server code and no session', async () => {
  installFetch({
    '/api/cloud/auth/verify-email': jsonResponse(400, { detail: 'Code is invalid, expired, or already used', code: 'invalid_code' }),
  });
  await assert.rejects(verifyEmail({ code: 'bad' }), (err) => err.status === 400 && err.body?.code === 'invalid_code');
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('server codes map to localized error text, with network and unknown fallbacks', () => {
  const text = {
    cloud: {
      errors: {
        invalid_credentials: 'Invalid email or password',
        too_many_requests: 'Too many attempts',
        network: 'Cannot reach the server',
        unknown: 'Something went wrong',
      },
    },
  };
  assert.equal(cloudErrorCode(new ApiError(401, { detail: 'x', code: 'invalid_credentials' }, 'HTTP 401')), 'invalid_credentials');
  assert.equal(cloudErrorCode(new ApiError(429, { detail: 'x', code: 'too_many_requests' }, 'HTTP 429')), 'too_many_requests');
  assert.equal(cloudErrorCode(new ApiError(0, null, 'Network error')), 'network');
  assert.equal(cloudErrorCode(new ApiError(500, { detail: 'x' }, 'HTTP 500')), 'unknown');
  assert.equal(cloudErrorCode(new TypeError('boom')), 'unknown');
  assert.equal(cloudErrorText(new ApiError(401, { code: 'invalid_credentials' }, 'x'), text), 'Invalid email or password');
  assert.equal(cloudErrorText(new ApiError(0, null, 'x'), text), 'Cannot reach the server');
  assert.equal(cloudErrorText(new ApiError(500, { code: 'note_changed' }, 'x'), text), 'Something went wrong');
  assert.equal(cloudErrorText(new TypeError('boom'), text), 'Something went wrong');
});

test('auth paths are exact; /bootstrap counts only when the development entry allows it', () => {
  for (const path of ['/login', '/invite', '/verify', '/recovery']) {
    assert.equal(isCloudAuthPath(path), true, path);
    assert.equal(isCloudAuthPath(path, { bootstrap: true }), true, path);
  }
  assert.equal(isCloudAuthPath('/bootstrap'), false);
  assert.equal(isCloudAuthPath('/bootstrap', { bootstrap: true }), true);
  assert.equal(isCloudAuthPath(`/notes/${NOTE_UUID}`), false);
  assert.equal(isCloudAuthPath('/'), false);
  assert.equal(isCloudAuthPath('/login/extra'), false);
});

test('returnTo keeps a deep link in memory only, and consuming it resets to the dashboard', () => {
  assert.equal(consumeReturnTo(), '/', 'the default return is the dashboard');
  captureReturnTo(`/notes/${NOTE_UUID}`);
  // An auth path never overwrites a captured deep link.
  captureReturnTo('/login', { bootstrap: false });
  assert.equal(consumeReturnTo(), `/notes/${NOTE_UUID}`);
  assert.equal(consumeReturnTo(), '/', 'consuming resets so a later login cannot reuse a stale link');
  captureReturnTo('/recovery');
  assert.equal(consumeReturnTo(), '/', 'booting on an auth path returns to the dashboard');
});

test('a /notes/<uuid> deep link survives the anonymous boot and is restored after login', async () => {
  captureReturnTo(`/notes/${NOTE_UUID}`);
  installFetch({
    [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }),
    '/api/cloud/auth/login': jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const boot = await bootstrapCloudSession();
  assert.equal(boot.status, 'anonymous');
  const loginResult = await login({ email: 'owner@example.com', password: 'secret' });
  assert.equal(loginResult.status, 'verified');
  assert.equal(consumeReturnTo(), `/notes/${NOTE_UUID}`, 'the deep link comes back from memory, never from storage');
});

test('the injected gate clears the session and reloads exactly once across a 401 burst', async () => {
  const events = [];
  installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  configureCloudSessionReload(() => events.push('reload'));
  await bootstrapCloudSession();
  const runtime = getVaultRuntime();
  assert.equal(typeof runtime.onUnauthorized, 'function');
  runtime.onUnauthorized();
  runtime.onUnauthorized();
  runtime.onUnauthorized();
  assert.deepEqual(events, ['reload'], 'a burst of 401s reloads once');
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing', 'no runtime survives, Local included');
});

test('an account change during boot fires the gate instead of swapping the runtime in place', async () => {
  const events = [];
  installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  configureCloudSessionReload(() => events.push('reload'));
  await bootstrapCloudSession();
  assert.equal(getVaultRuntime().user.id, 'user-1');

  // A different account answers the next session read (another tab signed in).
  installFetch({
    [ME]: jsonResponse(200, { user: otherUser }),
    [VAULT]: jsonResponse(200, { vault: { id: 'vault-9' }, capabilities: vaultAnswer.capabilities }),
  });
  const result = await bootstrapCloudSession();
  assert.equal(result.status, 'reloading');
  assert.deepEqual(events, ['reload']);
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('cloudSessionGate is inert before any reload is configured and idempotent after', () => {
  cloudSessionGate();
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  const events = [];
  configureCloudSessionReload(() => events.push('reload'));
  cloudSessionGate();
  cloudSessionGate();
  assert.deepEqual(events, ['reload']);
});

// --- Build-level guards -------------------------------------------------------
// The production Cloud HTML must never render /bootstrap. The form itself is
// gated on import.meta.env.PROD inside the components (read at render time, so
// the vitest component tests exercise both states for real, and Vite statically
// eliminates the branch in a production build — verified against the real
// dist-cloud output at the build gate). What can be asserted here under
// node --test is the wiring: the HTML input, the mode-aware config, and the
// gate references. These are wiring guards, not behavior tests; the behavior
// lives in the component tests.

const frontendRoot = new URL('../../../', import.meta.url);

test('build: cloud.html mounts the Cloud entry and carries no bootstrap reference', () => {
  const html = readFileSync(new URL('cloud.html', frontendRoot), 'utf8');
  assert.match(html, /\/src\/cloud-main\.js/, 'the Cloud HTML loads the Cloud entry');
  assert.doesNotMatch(html, /bootstrap/i, 'the production Cloud HTML never references /bootstrap');
  assert.doesNotMatch(html, /\/manifest\.webmanifest|serviceWorker|sw\.js/, 'no Local PWA claim in the Cloud HTML');
  assert.match(html, /viewport-fit=cover/, 'iPhone safe-area viewport enabled');
  assert.match(html, /interactive-widget=resizes-content/, 'Android keyboard resize enabled');
  assert.match(html, /rel="icon" href="\/favicon\.ico" sizes="any"/);
  assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /rel="manifest" href="\/cloud\.webmanifest"/);
});

test('build: the Vite config resolves to cloud.html -> dist-cloud as the single mode', async () => {
  const module = await import('../../../vite.config.js');
  const resolve = module.default;
  assert.equal(typeof resolve, 'function', 'the config is a function');

  const cloudBuild = resolve({ mode: 'cloud', command: 'build' });
  assert.equal(cloudBuild.build.outDir, 'dist-cloud');
  assert.match(String(cloudBuild.build.rollupOptions?.input), /cloud\.html$/);

  const defaultBuild = resolve({ mode: 'production', command: 'build' });
  assert.equal(defaultBuild.build.outDir, 'dist-cloud');
  assert.match(String(defaultBuild.build.rollupOptions?.input), /cloud\.html$/);

  const cloudDev = resolve({ mode: 'cloud', command: 'serve' });
  assert.deepEqual(Object.keys(cloudDev.server.proxy), ['/api/cloud'], 'cloud dev proxies only the Cloud API');
  assert.equal(cloudDev.server.proxy['/api/cloud'].changeOrigin, true);
  assert.equal(cloudDev.server.proxy['/api/cloud'].rewrite, undefined, 'no path rewrite on /api/cloud');
  assert.ok(cloudDev.plugins.some((p) => p.name === 'monos-cloud-history-fallback'), 'cloud dev rewrites history routes to cloud.html');
});

test('build: the bootstrap gate reads import.meta.env.PROD in the components and the entry registers no service worker', () => {
  const root = readFileSync(new URL('src/components/CloudRoot.svelte', frontendRoot), 'utf8');
  const auth = readFileSync(new URL('src/components/CloudAuthView.svelte', frontendRoot), 'utf8');
  assert.match(root, /import\.meta\.env\.PROD/, 'CloudRoot derives the bootstrap allowance from import.meta.env.PROD');
  assert.match(auth, /import\.meta\.env\.PROD/, 'CloudAuthView gates the bootstrap form on import.meta.env.PROD');
  const entry = readFileSync(new URL('src/cloud-main.js', frontendRoot), 'utf8');
  assert.doesNotMatch(entry, /serviceWorker|sw\.js/, 'the Cloud entry never registers or reuses /sw.js');
  assert.doesNotMatch(entry, /createLocalRuntime/, 'the Cloud entry never installs a Local runtime');
});

test('build: the embedded layout prop is declared by App and passed by CloudRoot', () => {
  // Wiring guard, same honesty note as above: the prop passing is also exercised
  // at runtime by the CloudRoot component tests (the App stand-in receives it),
  // and the Local default layout is proven unchanged by the existing App suite.
  const app = readFileSync(new URL('src/App.svelte', frontendRoot), 'utf8');
  assert.match(app, /export let embedded = false/, 'App declares the embedded prop with the Local default');
  const root = readFileSync(new URL('src/components/CloudRoot.svelte', frontendRoot), 'utf8');
  assert.match(root, /embedded=\{true\}/, 'CloudRoot mounts the loaded App embedded');
});

// --- Pre-review controller clarification: foreground revalidation -------------
// Revalidate /me on visibilitychange/focus with shared in-flight dedupe and
// stale-response protection, so an older boot/revalidation answer cannot mount
// or swap an account after a newer one. A same verified user stays mounted (no
// loading state, no reload, no runtime clear); 401 / no user / unverified /
// different user id clears and reloads through the gate without any vault
// request; network/server failure preserves the session and rethrows. Listener
// cleanup is covered in CloudRoot.test.js. These tests call the module through
// the namespace import so the RED run fails behaviorally (missing export),
// not at import time.

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function bootVerifiedUser(user = verifiedUser) {
  installFetch({
    [ME]: jsonResponse(200, { user }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const result = await bootstrapCloudSession();
  assert.equal(result.status, 'verified');
  return result;
}

test('revalidation: a same verified user stays mounted — no loading state, no reload, no runtime clear, no vault request', async () => {
  await bootVerifiedUser();
  const runtimeBefore = getVaultRuntime();
  const statuses = [];
  const unsubscribe = cloudSession.subscribe((s) => statuses.push(s.status));
  const calls = installFetch({ [ME]: jsonResponse(200, { user: verifiedUser }) });
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  const result = await sessionApi.revalidateCloudSession();

  assert.equal(result.status, 'verified');
  assert.deepEqual(result.user, verifiedUser);
  assert.deepEqual(calls.map((c) => c.url), [ME], 'revalidation reads /me only, never the vault');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.deepEqual(reloads, [], 'a same-user answer never reloads');
  assert.equal(getVaultRuntime(), runtimeBefore, 'the mounted runtime object is untouched');
  assert.equal(getVaultRuntime().mode, 'cloud');
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.ok(!statuses.includes('loading'), `revalidation must not enter a loading state: ${statuses.join(',')}`);
  unsubscribe();
});

test('revalidation: a different valid user id fires the gate, clears, and never fetches the vault as that user', async () => {
  await bootVerifiedUser();
  const calls = installFetch({ [ME]: jsonResponse(200, { user: otherUser }) });
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  const result = await sessionApi.revalidateCloudSession();

  assert.equal(result.status, 'reloading');
  assert.deepEqual(calls.map((c) => c.url), [ME], 'no vault request is issued as the new account');
  assert.deepEqual(reloads, ['reload']);
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('revalidation: a 401 fires the gate and clears the mounted session', async () => {
  await bootVerifiedUser();
  installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  const result = await sessionApi.revalidateCloudSession();

  assert.equal(result.status, 'reloading');
  assert.deepEqual(reloads, ['reload']);
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('revalidation: a missing user or an unverified answer fires the gate instead of establishing in place', async () => {
  await bootVerifiedUser();
  let reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));
  installFetch({ [ME]: jsonResponse(200, {}) });
  let result = await sessionApi.revalidateCloudSession();
  assert.equal(result.status, 'reloading', 'a 200 without a user is treated as logged out');
  assert.deepEqual(reloads, ['reload']);

  await bootVerifiedUser();
  reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));
  installFetch({ [ME]: jsonResponse(200, { user: unverifiedUser }) });
  result = await sessionApi.revalidateCloudSession();
  assert.equal(result.status, 'reloading', 'an unverified answer clears and reloads rather than swapping in place');
  assert.deepEqual(reloads, ['reload']);
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('revalidation: a network failure preserves the session and runtime, rethrows, and never fires the gate', async () => {
  await bootVerifiedUser();
  const runtimeBefore = getVaultRuntime();
  installFetch({ [ME]: new Error('network down') });
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  await assert.rejects(sessionApi.revalidateCloudSession(), (err) => err instanceof ApiError && err.status === 0);

  assert.deepEqual(reloads, [], 'a network failure never fires the account-change gate');
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.equal(getVaultRuntime(), runtimeBefore);
});

test('revalidation: a server failure (500) also preserves everything and rethrows', async () => {
  await bootVerifiedUser();
  installFetch({ [ME]: jsonResponse(500, { detail: 'Internal', code: 'internal' }) });
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  await assert.rejects(sessionApi.revalidateCloudSession(), (err) => err instanceof ApiError && err.status === 500);

  assert.deepEqual(reloads, []);
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.equal(getVaultRuntime().mode, 'cloud');
});

test('revalidation: concurrent calls share one in-flight request, and a later call starts a fresh one', async () => {
  await bootVerifiedUser();
  const me = deferred();
  const calls = installFetch({ [ME]: me.promise });

  const first = sessionApi.revalidateCloudSession();
  const second = sessionApi.revalidateCloudSession();
  assert.equal(calls.filter((c) => c.url === ME).length, 1, 'concurrent revalidations share one /me request');
  me.resolve(jsonResponse(200, { user: verifiedUser }));
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, 'verified');
  assert.equal(r2.status, 'verified');

  installFetch({ [ME]: jsonResponse(200, { user: verifiedUser }) });
  const third = await sessionApi.revalidateCloudSession();
  assert.equal(third.status, 'verified', 'after settling, a new event starts a fresh revalidation');
});

test('revalidation: an older boot answer cannot mount or swap an account after a newer revalidation answer', async () => {
  await bootVerifiedUser();
  const bootMe = deferred();
  const revalMe = deferred();
  // One mutable route table so every request shares a single call log.
  const routes = { [ME]: bootMe.promise, [VAULT]: jsonResponse(200, vaultAnswer) };
  const calls = installFetch(routes);
  // A re-boot starts (older epoch), then a foreground revalidation starts (newer).
  const bootPromise = bootstrapCloudSession();
  routes[ME] = revalMe.promise;
  const revalPromise = sessionApi.revalidateCloudSession();

  // The newer revalidation answers first with the same mounted user.
  revalMe.resolve(jsonResponse(200, { user: verifiedUser }));
  const revalResult = await revalPromise;
  assert.equal(revalResult.status, 'verified');

  // The older boot answer arrives afterwards with a different account: it must be
  // discarded as stale — no mount, no swap, no gate, no vault request.
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));
  bootMe.resolve(jsonResponse(200, { user: otherUser }));
  const bootResult = await bootPromise;

  assert.equal(bootResult.status, 'stale');
  assert.deepEqual(reloads, [], 'a stale boot answer never fires the gate');
  assert.equal(getVaultRuntime().user.id, verifiedUser.id, 'the mounted account is unchanged');
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.deepEqual(
    calls.map((c) => c.url),
    [ME, ME],
    'exactly the two /me reads happened; the stale boot issued no vault request',
  );
});

test('revalidation: a gate firing mid-flight makes the in-flight answer stale', async () => {
  await bootVerifiedUser();
  const me = deferred();
  installFetch({ [ME]: me.promise });
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  const pending = sessionApi.revalidateCloudSession();
  // The adapter's 401 gate fires while the revalidation is in flight.
  cloudSessionGate();
  me.resolve(jsonResponse(200, { user: verifiedUser }));
  const result = await pending;

  assert.equal(result.status, 'stale', 'the answer that lands after the gate is discarded');
  assert.deepEqual(reloads, ['reload'], 'the gate reloaded exactly once');
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
  assert.throws(() => getVaultRuntime(), (err) => err.code === 'vault_runtime_missing');
});

test('revalidation: logout invalidates an in-flight revalidation answer', async () => {
  await bootVerifiedUser();
  const me = deferred();
  installFetch({ [ME]: me.promise, '/api/cloud/auth/logout': emptyResponse(204) });
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  const pending = sessionApi.revalidateCloudSession();
  const logoutPromise = logout();
  me.resolve(jsonResponse(200, { user: verifiedUser }));
  const [result] = await Promise.all([pending, logoutPromise]);

  assert.equal(result.status, 'stale');
  assert.deepEqual(reloads, ['reload'], 'only the logout reload fires');
  assert.deepEqual(get(cloudSession), { status: 'anonymous', user: null });
});

test('revalidation: with no mounted Cloud runtime it is an idle no-op — no request, no state change, no reload', async () => {
  const calls = installFetch({});
  const reloads = [];
  configureCloudSessionReload(() => reloads.push('reload'));

  const result = await sessionApi.revalidateCloudSession();

  assert.equal(result.status, 'idle');
  assert.deepEqual(calls, [], 'no /me request is issued when nothing is mounted');
  assert.deepEqual(reloads, []);
  assert.deepEqual(get(cloudSession), { status: 'loading', user: null });
});

// --- Task 7: the deterministic Cloud proxy target and artifact boundary ------
// The dev stand pins the Cloud API to http://127.0.0.1:8001 (Task 4's temporary
// 8100 is gone), and the Cloud build output is not a PWA: the two Local PWA
// files Vite copies from public/ are removed from the Cloud output only, while
// every other public file and the entire Local build stay byte-for-byte.

test('build: the Cloud dev proxy targets the deterministic loopback API', async () => {
  const module = await import('../../../vite.config.js');
  const resolve = module.default;
  const saved = process.env.VITE_CLOUD_API_URL;
  delete process.env.VITE_CLOUD_API_URL;
  try {
    const cloudDev = resolve({ mode: 'cloud', command: 'serve' });
    assert.equal(cloudDev.server.proxy['/api/cloud'].target, 'http://127.0.0.1:8001');
    const defaultDev = resolve({ mode: 'development', command: 'serve' });
    assert.equal(defaultDev.server.proxy['/api/cloud'].target, 'http://127.0.0.1:8001');
  } finally {
    if (saved === undefined) delete process.env.VITE_CLOUD_API_URL;
    else process.env.VITE_CLOUD_API_URL = saved;
  }
  process.env.VITE_CLOUD_API_URL = 'http://127.0.0.1:9999';
  try {
    const cloudDev = resolve({ mode: 'cloud', command: 'serve' });
    assert.equal(cloudDev.server.proxy['/api/cloud'].target, 'http://127.0.0.1:9999');
    const defaultDev = resolve({ mode: 'development', command: 'serve' });
    assert.equal(defaultDev.server.proxy['/api/cloud'].target, 'http://127.0.0.1:9999');
  } finally {
    delete process.env.VITE_CLOUD_API_URL;
  }
});

test('build: the Cloud artifact cleanup removes only sw.js and manifest.webmanifest from a Cloud output directory', async () => {
  const module = await import('../../../vite.config.js');
  assert.equal(typeof module.removeCloudPwaArtifacts, 'function', 'the cleanup is exported for direct exercise');
  const publicDir = fileURLToPath(new URL('../../../public', import.meta.url));
  const outDir = mkdtempSync(join(tmpdir(), 'monos-cloud-artifacts-'));
  try {
    // Simulate Vite's verbatim public/ copy into the Cloud output directory.
    cpSync(publicDir, outDir, { recursive: true });
    module.removeCloudPwaArtifacts(outDir);
    module.writeCloudWebManifest(outDir);
    module.writeCloudServiceWorker(outDir);
    assert.equal(existsSync(join(outDir, 'sw.js')), false, 'sw.js is removed from the Cloud output');
    assert.equal(existsSync(join(outDir, 'manifest.webmanifest')), false, 'manifest.webmanifest is removed');
    assert.equal(existsSync(join(outDir, 'cloud-sw.js')), true, 'cloud-sw.js is emitted for Cloud offline shell caching');
    const swText = readFileSync(join(outDir, 'cloud-sw.js'), 'utf8');
    assert.match(swText, /CLEAR_CACHE/);
    assert.match(swText, /\/api\//);
    const cloudManifest = JSON.parse(readFileSync(join(outDir, 'cloud.webmanifest'), 'utf8'));
    assert.equal(cloudManifest.display, 'standalone');
    assert.equal(cloudManifest.start_url, '/');
    for (const icon of cloudManifest.icons) {
      assert.equal(existsSync(join(publicDir, icon.src.slice(1))), true, `${icon.src} exists in public`);
    }
    // Every other public root file survives byte-for-byte.
    for (const name of ['apple-touch-icon.png', 'brand-mark.png', 'brand-mark-dark.png', 'favicon.ico', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'icon.svg']) {
      assert.deepEqual(readFileSync(join(outDir, name)), readFileSync(join(publicDir, name)), `${name} survives byte-for-byte`);
    }
    // The shared fonts survive byte-for-byte.
    const publicFonts = readdirSync(join(publicDir, 'fonts')).sort();
    assert.deepEqual(readdirSync(join(outDir, 'fonts')).sort(), publicFonts);
    for (const name of publicFonts) {
      assert.deepEqual(readFileSync(join(outDir, 'fonts', name)), readFileSync(join(publicDir, 'fonts', name)), `fonts/${name} survives byte-for-byte`);
    }
    // The cleanup is idempotent and legacy Local PWA files stay absent from public/.
    module.removeCloudPwaArtifacts(outDir);
    assert.equal(existsSync(join(publicDir, 'sw.js')), false);
    assert.equal(existsSync(join(publicDir, 'manifest.webmanifest')), false);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('build: the artifact boundary is wired into the single Cloud Vite config', async () => {
  const module = await import('../../../vite.config.js');
  const resolve = module.default;
  for (const [mode, command] of [
    ['cloud', 'build'],
    ['production', 'build'],
    ['development', 'serve'],
  ]) {
    const config = resolve({ mode, command });
    assert.ok(
      config.plugins.some((plugin) => plugin.name === 'monos-cloud-artifact-boundary'),
      `the ${mode}/${command} config carries the Cloud artifact boundary plugin`,
    );
  }
});

test('captureReturnTo preserves query parameters across auth paths', () => {
  captureReturnTo('/?copyShare=tok123&kind=folder');
  assert.equal(isCloudAuthPath('/login?next=1'), true);
  captureReturnTo('/login?next=1');
  assert.equal(consumeReturnTo(), '/?copyShare=tok123&kind=folder');
  assert.equal(consumeReturnTo(), '/');
});

test('login bumps session epoch so a late failing boot /me cannot clear the new session', async () => {
  const bootMe = deferred();
  installFetch({
    [ME]: bootMe.promise,
    '/api/cloud/auth/login': jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const bootPromise = bootstrapCloudSession();
  const loginResult = await login({ email: 'owner@example.com', password: 'secret' });
  assert.equal(loginResult.status, 'verified');
  bootMe.resolve(jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }));
  await bootPromise;
  assert.deepEqual(get(cloudSession), { status: 'verified', user: verifiedUser });
  assert.equal(getVaultRuntime().mode, 'cloud');
});

test('cloud.html loads /theme-init.js and preloads Manrope and Golos Text fonts', () => {
  const cloudHtmlPath = fileURLToPath(new URL('../../../cloud.html', import.meta.url));
  const html = readFileSync(cloudHtmlPath, 'utf8');
  assert.match(html, /<script\s+src="\/theme-init\.js"/);
  assert.match(html, /\/fonts\/manrope-latin\.woff2/);
  assert.match(html, /\/fonts\/manrope-cyrillic\.woff2/);
  assert.match(html, /\/fonts\/golos-text-latin\.woff2/);
  assert.match(html, /\/fonts\/golos-text-cyrillic\.woff2/);
});

test('cloud-sw.js precaches Manrope, Golos Text, brand marks, and guards non-navigate cache against text/html', async () => {
  const module = await import('../../../vite.config.js');
  const swText = module.buildCloudServiceWorker();
  assert.match(swText, /\/theme-init\.js/);
  assert.match(swText, /\/fonts\/manrope-cyrillic\.woff2/);
  assert.match(swText, /\/fonts\/golos-text-cyrillic\.woff2/);
  assert.match(swText, /\/brand-mark\.png\?v=4/);
  assert.match(swText, /\/brand-mark-dark\.png\?v=4/);
  assert.match(swText, /text\/html/);
});

test('logout empties the Android home screen widget', async () => {
  installFetch({ '/api/cloud/auth/logout': () => emptyResponse(204) });
  configureCloudSessionReload(() => {});
  const sent = [];
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const win = before ? globalThis.window : {};
  const bridge = win.MonosAndroid;
  win.MonosAndroid = { updateWidgetData: (json) => sent.push(json) };
  if (!before) globalThis.window = win;
  try {
    cloudSession.set({ status: 'verified', user: verifiedUser });
    await logout();
  } finally {
    if (before) win.MonosAndroid = bridge;
    else delete globalThis.window;
  }
  assert.ok(sent.length > 0);
  assert.deepEqual(JSON.parse(sent.at(-1)), { items: [] });
});
