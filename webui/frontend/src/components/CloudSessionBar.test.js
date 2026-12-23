import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { beforeEach, expect, test, vi } from 'vitest';
import CloudSessionBar from './CloudSessionBar.svelte';
import { locale, uiText } from '../lib/strings.js';
import { cloudSession, configureCloudSessionReload, consumeReturnTo } from '../lib/cloud/session.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../lib/vault/runtime.js';

// The Cloud account bar: the visible Cloud mode, the account email, the
// owner-only Invite action, and Logout. It carries no Local path, Git, or
// terminal action. The breaks these tests catch: an invite action visible to a
// non-owner, a logout that reloads before revoking, and a Local-flavored
// action leaking into the Cloud chrome.

const owner = { id: 'user-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1737000000000 };
const member = { id: 'user-2', email: 'member@example.com', role: 'member', verifiedAt: 1737000000000 };
const capabilities = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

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

function installFetch(routes, events = []) {
  const calls = [];
  const mock = vi.fn(async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: init.method || 'GET' });
    events.push(`fetch:${target}`);
    const route = routes[target];
    if (route === undefined) throw new Error(`unexpected request: ${target}`);
    const response = typeof route === 'function' ? route(target, init) : route;
    if (response instanceof Error) throw response;
    return response;
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  return { calls, events };
}

let reloadSpy;

beforeEach(() => {
  locale.set('en');
  configureVaultRuntime(null);
  consumeReturnTo();
  cloudSession.set({ status: 'verified', user: owner });
  reloadSpy = vi.fn(() => {});
  configureCloudSessionReload(reloadSpy);
});

test('the bar shows the Cloud mode, the account email, and Logout', () => {
  installFetch({});
  render(CloudSessionBar, { user: owner, verified: true });
  expect(screen.getByTestId('cloud-session-bar')).toBeTruthy();
  expect(screen.getByTestId('cloud-mode').textContent.trim()).toBe(uiText.cloud.mode);
  expect(screen.getByTestId('cloud-account-email').textContent).toBe(owner.email);
  expect(screen.getByRole('button', { name: uiText.cloud.logout })).toBeTruthy();
});

test('only a verified owner sees the Invite action', () => {
  installFetch({});
  const { unmount } = render(CloudSessionBar, { user: owner, verified: true });
  expect(screen.getByRole('button', { name: uiText.cloud.invite })).toBeTruthy();
  unmount();
  render(CloudSessionBar, { user: member, verified: true });
  expect(screen.queryByRole('button', { name: uiText.cloud.invite })).toBeNull();
});

test('an unverified owner sees no Invite action', () => {
  installFetch({});
  render(CloudSessionBar, { user: owner, verified: false });
  expect(screen.queryByRole('button', { name: uiText.cloud.invite })).toBeNull();
  expect(screen.getByRole('button', { name: uiText.cloud.logout })).toBeTruthy();
});

test('the bar carries no Local path, Git, or terminal action', () => {
  installFetch({});
  render(CloudSessionBar, { user: owner, verified: true });
  const names = screen.getAllByRole('button').map((b) => b.textContent.trim());
  expect(names.sort()).toEqual([uiText.cloud.invite, uiText.cloud.logout].sort());
  expect(screen.queryByTestId(/git|terminal|local/i)).toBeNull();
});

test('the owner invite form posts to the invitations route and shows the sent notice', async () => {
  const { calls } = installFetch({ '/api/cloud/auth/invitations': emptyResponse(204) });
  render(CloudSessionBar, { user: owner, verified: true });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.invite }));
  await fireEvent.input(screen.getByLabelText(uiText.cloud.inviteEmailLabel), { target: { value: 'friend@example.com' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.inviteSend }));
  await waitFor(() => expect(screen.getByRole('status').textContent.trim()).toBe(uiText.cloud.inviteSent));
  const call = calls.find((c) => c.url === '/api/cloud/auth/invitations');
  expect(call.method).toBe('POST');
  expect(call.init.credentials).toBe('same-origin');
  expect(JSON.parse(call.init.body)).toEqual({ email: 'friend@example.com' });
});

test('a refused invite renders the localized error', async () => {
  installFetch({
    '/api/cloud/auth/invitations': jsonResponse(403, { detail: 'Owner role required', code: 'owner_required' }),
  });
  render(CloudSessionBar, { user: owner, verified: true });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.invite }));
  await fireEvent.input(screen.getByLabelText(uiText.cloud.inviteEmailLabel), { target: { value: 'friend@example.com' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.inviteSend }));
  await waitFor(() => expect(screen.getByRole('alert').textContent.trim()).toBe(uiText.cloud.errors.owner_required));
});

test('logout revokes, clears the session and runtime, then reloads', async () => {
  const events = [];
  reloadSpy = vi.fn(() => events.push('reload'));
  configureCloudSessionReload(reloadSpy);
  installFetch({ '/api/cloud/auth/logout': emptyResponse(204) }, events);
  configureVaultRuntime(createCloudRuntime({ user: owner, vaultId: 'vault-1', capabilities }));
  render(CloudSessionBar, { user: owner, verified: true });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.logout }));
  await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
  const revokeAt = events.indexOf('fetch:/api/cloud/auth/logout');
  expect(revokeAt).toBeGreaterThanOrEqual(0);
  expect(events.indexOf('reload')).toBeGreaterThan(revokeAt);
  expect(get(cloudSession)).toEqual({ status: 'anonymous', user: null });
  expect(() => getVaultRuntime()).toThrowError(/vault_runtime_missing|not configured/i);
});

test('a logout network failure renders the error, keeps the session, and never reloads', async () => {
  installFetch({ '/api/cloud/auth/logout': new Error('network down') });
  configureVaultRuntime(createCloudRuntime({ user: owner, vaultId: 'vault-1', capabilities }));
  render(CloudSessionBar, { user: owner, verified: true });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.logout }));
  await waitFor(() => expect(screen.getByRole('alert').textContent.trim()).toBe(uiText.cloud.errors.network));
  expect(reloadSpy).not.toHaveBeenCalled();
  expect(get(cloudSession).status).toBe('verified');
  expect(getVaultRuntime().mode).toBe('cloud');
});
