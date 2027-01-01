import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import CloudAuthView from './CloudAuthView.svelte';
import { locale, translations, uiText } from '../lib/strings.js';
import { get } from 'svelte/store';
import { themeMode } from '../stores.js';
import { ApiError } from '../lib/api/client.js';
import { cloudSession, configureCloudSessionReload, consumeReturnTo } from '../lib/cloud/session.js';
import { configureVaultRuntime } from '../lib/vault/runtime.js';

// The Cloud auth surfaces: login, invite acceptance, email verification and
// request, recovery request and confirm, the development-only bootstrap form,
// and the unverified-account view. Every request is same-origin JSON; server
// codes render as localized lines; the bootstrap form exists only outside
// production. The breaks these tests catch: a form that posts to the wrong
// route, an error that renders as a raw code, a bootstrap form that survives
// into a production build, and a success that never reaches the root gate.

const VAULT = '/api/cloud/vault';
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

function installFetch(routes) {
  const calls = [];
  const mock = vi.fn(async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: init.method || 'GET' });
    const route = routes[target];
    if (route === undefined) throw new Error(`unexpected request: ${target}`);
    const response = typeof route === 'function' ? route(target, init) : route;
    if (response instanceof Error) throw response;
    return response;
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  return calls;
}

beforeEach(() => {
  locale.set('en');
  configureVaultRuntime(null);
  configureCloudSessionReload(() => {});
  consumeReturnTo();
  cloudSession.set({ status: 'loading', user: null });
});

afterEach(() => {
  delete window.monosDesktop;
  vi.unstubAllEnvs();
});

function mount(props = {}) {
  const events = { verified: [], navigate: [], retry: [] };
  const result = render(CloudAuthView, {
    props: { path: '/login', ...props },
    events: {
      verified: (e) => events.verified.push(e.detail),
      navigate: (e) => events.navigate.push(e.detail),
      retry: () => events.retry.push(true),
    },
  });
  return { ...result, events };
}

test('the login view labels its fields and actions in the interface language', () => {
  installFetch({});
  mount({ path: '/login' });
  expect(screen.getByTestId('cloud-login-form')).toBeTruthy();
  expect(screen.getByTestId('cloud-login-invite-hint').textContent.trim()).toBe(uiText.cloud.login.inviteOnlyHint);
  expect(screen.getByLabelText(uiText.cloud.login.email)).toBeTruthy();
  expect(screen.getByLabelText(uiText.cloud.login.password)).toBeTruthy();
  expect(screen.getByRole('button', { name: uiText.cloud.login.submit })).toBeTruthy();
});

test('any other anonymous path shows the login view', () => {
  installFetch({});
  mount({ path: '/notes/123e4567-e89b-42d3-a456-426614174999' });
  expect(screen.getByTestId('cloud-login-form')).toBeTruthy();
});

test('login posts same-origin JSON and dispatches verified with the vault answer', async () => {
  const calls = installFetch({
    '/api/cloud/auth/login': jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const { events } = mount({ path: '/login' });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.email), { target: { value: 'owner@example.com' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.password), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.login.submit }));
  await waitFor(() => expect(events.verified).toHaveLength(1));
  expect(events.verified[0].status).toBe('verified');
  expect(events.verified[0].vaultId).toBe('vault-1');
  const loginCall = calls.find((c) => c.url === '/api/cloud/auth/login');
  expect(loginCall.method).toBe('POST');
  expect(loginCall.init.credentials).toBe('same-origin');
  expect(JSON.parse(loginCall.init.body)).toEqual({ email: 'owner@example.com', password: 'secret' });
});

test('a 401 login renders the localized invalid-credentials line and dispatches nothing', async () => {
  installFetch({
    '/api/cloud/auth/login': jsonResponse(401, { detail: 'Invalid email or password', code: 'invalid_credentials' }),
  });
  const { events } = mount({ path: '/login' });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.email), { target: { value: 'owner@example.com' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.password), { target: { value: 'wrong' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.login.submit }));
  await waitFor(() => expect(screen.getByRole('alert').textContent.trim()).toBe(uiText.cloud.errors.invalid_credentials));
  expect(events.verified).toHaveLength(0);
});

test('a rate-limited login renders the mapped localized line, not the raw code', async () => {
  installFetch({
    '/api/cloud/auth/login': jsonResponse(429, { detail: 'Too many requests', code: 'too_many_requests' }),
  });
  mount({ path: '/login' });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.email), { target: { value: 'owner@example.com' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.password), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.login.submit }));
  await waitFor(() => expect(screen.getByRole('alert').textContent.trim()).toBe(uiText.cloud.errors.too_many_requests));
  expect(screen.getByRole('alert').textContent).not.toContain('too_many_requests');
});

test('the invite view accepts a code and password and dispatches verified in one step', async () => {
  const calls = installFetch({
    '/api/cloud/auth/accept-invite': jsonResponse(201, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const { events } = mount({ path: '/invite' });
  expect(screen.getByTestId('cloud-invite-form')).toBeTruthy();
  await fireEvent.input(screen.getByLabelText(uiText.cloud.inviteView.code), { target: { value: 'invite-code' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.inviteView.password), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.inviteView.submit }));
  await waitFor(() => expect(events.verified).toHaveLength(1));
  expect(events.verified[0].status).toBe('verified');
  const call = calls.find((c) => c.url === '/api/cloud/auth/accept-invite');
  expect(call.method).toBe('POST');
  expect(call.init.credentials).toBe('same-origin');
  expect(JSON.parse(call.init.body)).toEqual({ code: 'invite-code', password: 'secret' });
});

test('the invite view pre-fills ?code= from URL and strips it from the address bar', () => {
  window.history.pushState({}, '', '/invite?code=INV-PREFILL-42');
  installFetch({});
  mount({ path: '/invite' });
  const codeInput = document.getElementById('cloud-invite-code');
  expect(codeInput.value).toBe('INV-PREFILL-42');
  expect(window.location.search).toBe('');
});

test('the verify view verifies a code into a verified dispatch and requests a new code generically', async () => {
  const calls = installFetch({
    '/api/cloud/auth/verify-email': jsonResponse(200, { user: verifiedUser }),
    '/api/cloud/auth/verification/request': emptyResponse(204),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const { events } = mount({ path: '/verify' });
  expect(screen.getByTestId('cloud-verify-form')).toBeTruthy();
  await fireEvent.input(screen.getByLabelText(uiText.cloud.verifyView.code), { target: { value: 'verification-code' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.verifyView.submit }));
  await waitFor(() => expect(events.verified).toHaveLength(1));
  expect(events.verified[0].status).toBe('verified');

  await fireEvent.input(screen.getByLabelText(uiText.cloud.verifyView.requestEmail), { target: { value: 'member@example.com' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.verifyView.requestSubmit }));
  await waitFor(() => expect(screen.getByRole('status').textContent.trim()).toBe(uiText.cloud.verifyView.requestSent));
  const requestCall = calls.find((c) => c.url === '/api/cloud/auth/verification/request');
  expect(JSON.parse(requestCall.init.body)).toEqual({ email: 'member@example.com' });
});

test('the recovery view requests a code generically and confirms a new password', async () => {
  const calls = installFetch({
    '/api/cloud/auth/recovery/request': emptyResponse(204),
    '/api/cloud/auth/recovery/confirm': emptyResponse(204),
  });
  mount({ path: '/recovery' });
  expect(screen.getByTestId('cloud-recovery-form')).toBeTruthy();
  await fireEvent.input(screen.getByLabelText(uiText.cloud.recoveryView.email), { target: { value: 'owner@example.com' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.recoveryView.requestSubmit }));
  await waitFor(() => expect(screen.getByRole('status').textContent.trim()).toBe(uiText.cloud.recoveryView.requestSent));

  await fireEvent.input(screen.getByLabelText(uiText.cloud.recoveryView.code), { target: { value: 'recovery-code' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.recoveryView.password), { target: { value: 'new-secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.recoveryView.confirmSubmit }));
  await waitFor(() => expect(screen.getByRole('status').textContent.trim()).toBe(uiText.cloud.recoveryView.confirmed));
  const confirmCall = calls.find((c) => c.url === '/api/cloud/auth/recovery/confirm');
  expect(JSON.parse(confirmCall.init.body)).toEqual({ code: 'recovery-code', password: 'new-secret' });
});

test('the development bootstrap form creates the owner and dispatches verified', async () => {
  const calls = installFetch({
    '/api/cloud/auth/bootstrap': jsonResponse(201, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const { events } = mount({ path: '/bootstrap' });
  expect(screen.getByTestId('cloud-bootstrap-form')).toBeTruthy();
  await fireEvent.input(screen.getByLabelText(uiText.cloud.bootstrapView.token), { target: { value: 'token' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.bootstrapView.email), { target: { value: 'owner@example.com' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.bootstrapView.password), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.bootstrapView.submit }));
  await waitFor(() => expect(events.verified).toHaveLength(1));
  const call = calls.find((c) => c.url === '/api/cloud/auth/bootstrap');
  expect(JSON.parse(call.init.body)).toEqual({ bootstrapToken: 'token', email: 'owner@example.com', password: 'secret' });
});

test('a closed bootstrap renders the localized refusal', async () => {
  installFetch({
    '/api/cloud/auth/bootstrap': jsonResponse(403, { detail: 'Bootstrap is closed', code: 'bootstrap_closed' }),
  });
  mount({ path: '/bootstrap' });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.bootstrapView.token), { target: { value: 'token' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.bootstrapView.email), { target: { value: 'owner@example.com' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.bootstrapView.password), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.bootstrapView.submit }));
  await waitFor(() => expect(screen.getByRole('alert').textContent.trim()).toBe(uiText.cloud.errors.bootstrap_closed));
});

test('production mode removes the bootstrap form and its route', async () => {
  vi.stubEnv('PROD', true);
  installFetch({});
  mount({ path: '/bootstrap' });
  expect(screen.queryByTestId('cloud-bootstrap-form')).toBeNull();
  expect(screen.getByTestId('cloud-login-form')).toBeTruthy();
});

test('an unverified account sees only the verify surface and can request a new code', async () => {
  const calls = installFetch({ '/api/cloud/auth/verification/request': emptyResponse(204) });
  mount({ path: '/', unverifiedUser });
  expect(screen.getByTestId('cloud-unverified')).toBeTruthy();
  expect(screen.getByTestId('cloud-unverified').textContent).toContain(unverifiedUser.email);
  expect(screen.queryByTestId('cloud-login-form')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.unverified.requestSubmit }));
  await waitFor(() => expect(screen.getByRole('status').textContent.trim()).toBe(uiText.cloud.unverified.requestSent));
  const call = calls.find((c) => c.url === '/api/cloud/auth/verification/request');
  expect(JSON.parse(call.init.body)).toEqual({ email: unverifiedUser.email });
});

test('auth links dispatch navigate instead of reloading the document', async () => {
  installFetch({});
  const { events } = mount({ path: '/login' });
  await fireEvent.click(screen.getByRole('link', { name: uiText.cloud.login.acceptInvite }));
  expect(events.navigate).toEqual(['/invite']);
  await fireEvent.click(screen.getByRole('link', { name: uiText.cloud.login.recovery }));
  expect(events.navigate).toEqual(['/invite', '/recovery']);
});

test('a boot error renders as a localized alert with a retry action', async () => {
  installFetch({});
  const { events } = mount({ path: '/login', initialError: new ApiError(0, null, 'Network error') });
  await waitFor(() => expect(screen.getByRole('alert').textContent.trim()).toBe(uiText.cloud.errors.network));
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.retry }));
  expect(events.retry).toHaveLength(1);
});

test('desktop Cloud mode renders server footer with change-server validation', async () => {
  const switchToCloud = vi.fn(async () => ({ ok: false }));
  window.monosDesktop = {
    mode: 'cloud',
    getConfig: vi.fn(async () => ({ cloudUrl: 'https://monos.blinov.monster' })),
    switchToCloud,
  };
  installFetch({});
  mount({ path: '/login' });

  const footer = screen.getByTestId('cloud-desktop-footer');
  expect(footer.textContent).toContain(uiText.cloud.desktop.connectedTo(window.location.host));

  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.desktop.changeServer }));
  const input = screen.getByLabelText(uiText.cloud.desktop.serverLabel);
  await waitFor(() => expect(input.value).toBe('https://monos.blinov.monster'));

  await fireEvent.input(input, { target: { value: 'http://bad.example' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.desktop.connect }));
  await waitFor(() => expect(switchToCloud).toHaveBeenCalledWith('http://bad.example'));
  await waitFor(() => expect(footer.textContent).toContain(uiText.cloud.desktop.invalidUrl));
  expect(screen.queryByTestId('cloud-auth-switch-local')).toBeNull();
});

test('the Russian locale renders the same surfaces in Russian', () => {
  locale.set('ru');
  installFetch({});
  mount({ path: '/login' });
  expect(screen.getByRole('button', { name: translations.ru.cloud.login.submit })).toBeTruthy();
  expect(screen.getByLabelText(translations.ru.cloud.login.email)).toBeTruthy();
});

test('password field includes an accessible show/hide toggle', async () => {
  installFetch({});
  mount({ path: '/login' });
  const input = document.getElementById('cloud-login-password');
  expect(input.getAttribute('type')).toBe('password');
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.showPassword }));
  expect(input.getAttribute('type')).toBe('text');
});

test('unified auth header groups language and theme controls and keeps login actions in the bottom group', async () => {
  themeMode.set('light');
  installFetch({});
  mount({ path: '/login' });
  const controls = screen.getByTestId('cloud-auth-controls');
  const brandMark = screen.getByTestId('cloud-auth-brand-mark');
  expect(brandMark.getAttribute('src')).toBe('/brand-mark.png?v=4');
  const ruBtn = screen.getByRole('button', { name: 'RU' });
  const themeBtn = screen.getByTestId('cloud-auth-theme-toggle');
  expect(controls.contains(ruBtn)).toBe(true);
  expect(controls.contains(themeBtn)).toBe(true);
  await fireEvent.click(ruBtn);
  expect(get(locale)).toBe('ru');
  await fireEvent.click(themeBtn);
  expect(get(themeMode)).toBe('dark');
  expect(brandMark.getAttribute('src')).toBe('/brand-mark-dark.png?v=4');

  const form = screen.getByTestId('cloud-login-form');
  const passwordInput = form.querySelector('#cloud-login-password');
  const actions = screen.getByTestId('cloud-login-actions');
  const submitBtn = actions.querySelector('button[type="submit"]');
  const recoveryLink = form.querySelector('a[href="/recovery"]');
  const inviteLink = actions.querySelector('a[href="/invite"]');
  const verifyLink = actions.querySelector('a[href="/verify"]');
  expect(submitBtn).toBeTruthy();
  expect(recoveryLink).toBeTruthy();
  expect(inviteLink).toBeTruthy();
  expect(verifyLink).toBeTruthy();
  expect(passwordInput.compareDocumentPosition(recoveryLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(recoveryLink.compareDocumentPosition(submitBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(inviteLink.compareDocumentPosition(submitBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(verifyLink.compareDocumentPosition(submitBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
