import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import CloudRoot from './CloudRoot.svelte';
import NotFound from './NotFound.svelte';
import { locale, uiText } from '../lib/strings.js';
import {
  cloudSession,
  configureCloudSessionReload,
  consumeReturnTo,
} from '../lib/cloud/session.js';
import { configureVaultRuntime, getVaultRuntime } from '../lib/vault/runtime.js';

// The Cloud root gate: no App import and no vault or Local request before a
// verified session and the vault capability answer; an in-memory deep link
// restored after login; logout, 401 and account change reloading the document
// instead of leaving the previous account's state mounted. The breaks these
// tests catch: mounting App early, losing a deep link, swapping accounts in
// place, and a reload that never happens.

const ME = '/api/cloud/auth/me';
const VAULT = '/api/cloud/vault';
const NOTE_UUID = '123e4567-e89b-42d3-a456-426614174999';
const verifiedUser = { id: 'user-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1737000000000 };
const unverifiedUser = { id: 'user-2', email: 'member@example.com', role: 'member', verifiedAt: null };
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

// Routes unmatched by the table answer a generic empty 200, so a mounted App's
// own loads do not fail the test; the assertions below name the requests that
// matter. `events` records fetches and reloads in order.
function installFetch(routes, events = []) {
  const calls = [];
  const mock = vi.fn(async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: init.method || 'GET' });
    events.push(`fetch:${target}`);
    const route = routes[target];
    if (route === undefined) return jsonResponse(200, {});
    const response = typeof route === 'function' ? route(target, init) : route;
    if (response instanceof Error) throw response;
    return response;
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  return { calls, events };
}

function verifiedRoutes(events) {
  return installFetch(
    {
      [ME]: jsonResponse(200, { user: verifiedUser }),
      [VAULT]: jsonResponse(200, vaultAnswer),
    },
    events,
  );
}

let reloadSpy;
let loadAppSpy;

beforeEach(() => {
  locale.set('en');
  configureVaultRuntime(null);
  consumeReturnTo();
  cloudSession.set({ status: 'loading', user: null });
  reloadSpy = vi.fn(() => {});
  configureCloudSessionReload(reloadSpy);
  // The App stand-in: a real component the loader hands back, so "App mounted"
  // is a rendered node, not a mock assertion.
  loadAppSpy = vi.fn(async () => ({ default: NotFound }));
  window.history.pushState({}, '', '/');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function mount(props = {}) {
  return render(CloudRoot, { reload: reloadSpy, loadApp: loadAppSpy, ...props });
}

test('an anonymous boot shows the login view, imports no App, and requests nothing but /me', async () => {
  const { calls } = installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
  expect(loadAppSpy).not.toHaveBeenCalled();
  expect(calls.map((c) => c.url)).toEqual([ME]);
  expect(calls.some((c) => c.url.startsWith('/api/') && !c.url.startsWith('/api/cloud/'))).toBe(false);
  expect(() => getVaultRuntime()).toThrowError(/vault_runtime_missing|not configured/i);
  expect(get(cloudSession).status).toBe('anonymous');
});

test('a verified boot mounts App once, behind the session bar, with the Cloud runtime installed', async () => {
  verifiedRoutes();
  mount();
  await waitFor(() => expect(loadAppSpy).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });
  expect(screen.getByTestId('cloud-session-bar')).toBeTruthy();
  expect(screen.getByTestId('cloud-mode').textContent).toBe(uiText.cloud.mode);
  expect(screen.getByTestId('cloud-account-email').textContent).toBe(verifiedUser.email);
  const runtime = getVaultRuntime();
  expect(runtime.mode).toBe('cloud');
  expect(runtime.vaultId).toBe('vault-1');
  expect(get(cloudSession).status).toBe('verified');
});

test('a /notes/<uuid> deep link is kept in memory through the anonymous boot and restored after login', async () => {
  window.history.pushState({}, '', `/notes/${NOTE_UUID}`);
  const { calls } = installFetch({
    [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }),
    '/api/cloud/auth/login': jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
  expect(loadAppSpy).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe(`/notes/${NOTE_UUID}`, 'the address is untouched while anonymous');

  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.email), { target: { value: 'owner@example.com' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.password), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.login.submit }));

  await waitFor(() => expect(loadAppSpy).toHaveBeenCalledTimes(1));
  expect(window.location.pathname).toBe(`/notes/${NOTE_UUID}`, 'the deep link is restored before App mounts');
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });
  const loginCall = calls.find((c) => c.url === '/api/cloud/auth/login');
  expect(loginCall.init.credentials).toBe('same-origin');
  // Nothing session-related is persisted: no returnTo, no token, in either store.
  for (const key of ['returnTo', 'cloudSession', 'token', 'sessionToken', 'monos_cloud_session']) {
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(window.sessionStorage.getItem(key)).toBeNull();
  }
});

test('a 401 from the Cloud runtime clears the session and reloads once, never mounting Local', async () => {
  verifiedRoutes();
  mount();
  await waitFor(() => expect(loadAppSpy).toHaveBeenCalledTimes(1));
  const runtime = getVaultRuntime();
  runtime.onUnauthorized();
  runtime.onUnauthorized();
  expect(reloadSpy).toHaveBeenCalledTimes(1);
  expect(get(cloudSession).status).toBe('anonymous');
  expect(() => getVaultRuntime()).toThrowError(/vault_runtime_missing|not configured/i);
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
  expect(screen.queryByTestId('not-found')).toBeNull(); // the mounted App is gone
});

test('logout from the session bar revokes, then reloads', async () => {
  const events = [];
  reloadSpy = vi.fn(() => events.push('reload'));
  configureCloudSessionReload(reloadSpy);
  installFetch(
    {
      [ME]: jsonResponse(200, { user: verifiedUser }),
      [VAULT]: jsonResponse(200, vaultAnswer),
      '/api/cloud/auth/logout': emptyResponse(204),
    },
    events,
  );
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-session-bar')).toBeTruthy());
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.logout }));
  await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
  const revokeAt = events.indexOf('fetch:/api/cloud/auth/logout');
  const reloadAt = events.indexOf('reload');
  expect(revokeAt).toBeGreaterThanOrEqual(0);
  expect(reloadAt).toBeGreaterThan(revokeAt); // the revoke lands before the reload
  expect(get(cloudSession).status).toBe('anonymous');
  expect(() => getVaultRuntime()).toThrowError(/vault_runtime_missing|not configured/i);
});

test('a boot network failure shows a localized error with a retry and mounts nothing', async () => {
  installFetch({ [ME]: new Error('network down') });
  mount();
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(screen.getByRole('alert').textContent).toContain(uiText.cloud.errors.network);
  expect(loadAppSpy).not.toHaveBeenCalled();
  expect(get(cloudSession).status).toBe('loading', 'a network failure resolves nothing');
  expect(() => getVaultRuntime()).toThrowError(/vault_runtime_missing|not configured/i);

  // The retry re-runs the boot; a 401 now lands on the login view.
  installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.retry }));
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
});

test('an unverified session reaches only the auth surfaces: no vault request, no App, no invite', async () => {
  const { calls } = installFetch({ [ME]: jsonResponse(200, { user: unverifiedUser }) });
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-unverified')).toBeTruthy());
  expect(calls.map((c) => c.url)).toEqual([ME]);
  expect(loadAppSpy).not.toHaveBeenCalled();
  expect(screen.getByTestId('cloud-account-email').textContent).toBe(unverifiedUser.email);
  expect(screen.queryByRole('button', { name: uiText.cloud.invite })).toBeNull();
  expect(screen.getByRole('button', { name: uiText.cloud.logout })).toBeTruthy();
});

test('the development entry renders the bootstrap form at /bootstrap', async () => {
  window.history.pushState({}, '', '/bootstrap');
  installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-bootstrap-form')).toBeTruthy());
  expect(loadAppSpy).not.toHaveBeenCalled();
});

test('a production build never renders the bootstrap form: /bootstrap falls back to login', async () => {
  vi.stubEnv('PROD', true);
  window.history.pushState({}, '', '/bootstrap');
  installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
  expect(screen.queryByTestId('cloud-bootstrap-form')).toBeNull();
});
