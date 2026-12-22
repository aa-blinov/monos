import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import CloudSettings from './CloudSettings.svelte';
import { cloudSession, configureCloudSessionReload } from '../lib/cloud/session.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';
import { CLOUD_PARITY_CAPABILITIES } from '../lib/vault/contract.js';
import { uiText } from '../lib/strings.js';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'owner-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1000 },
    vaultId: 'vault-1',
    capabilities: CLOUD_PARITY_CAPABILITIES,
    onUnauthorized: vi.fn(),
  }));
  cloudSession.set({
    status: 'verified',
    user: { id: 'owner-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1000 },
  });
  configureCloudSessionReload(vi.fn());
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  configureVaultRuntime(null);
  cloudSession.set({ status: 'anonymous', user: null });
});

test('renders Appearance, Data, and Account with zero Local /api/* requests', async () => {
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    return new Response(null, { status: 204 });
  });

  render(CloudSettings);
  expect(screen.getByTestId('cloud-settings-appearance')).toBeTruthy();
  expect(screen.getByTestId('cloud-settings-data')).toBeTruthy();
  expect(screen.getByTestId('cloud-settings-account')).toBeTruthy();
  expect(screen.getByTestId('cloud-account-email').textContent).toBe('owner@example.com');
  expect(screen.getByTestId('cloud-invite-form')).toBeTruthy();

  await fireEvent.change(screen.getByTestId('cloud-pref-theme'), { target: { value: 'nord' } });
  await waitFor(() => expect(calls.some((c) => c.url === '/api/cloud/preferences' && c.method === 'PUT')).toBe(true));

  await fireEvent.input(screen.getByTestId('cloud-invite-email'), { target: { value: 'member@example.com' } });
  await fireEvent.submit(screen.getByTestId('cloud-invite-form'));
  await waitFor(() => expect(screen.getByTestId('cloud-invite-status').textContent).toContain(uiText.cloud.inviteSent));

  expect(calls.every((call) => call.url.startsWith('/api/cloud/'))).toBe(true);
  expect(calls.some((call) => call.url === '/api/cloud/auth/invitations' && call.method === 'POST')).toBe(true);
});

test('member account hides invite form and logout calls /api/cloud/auth/logout', async () => {
  const reload = vi.fn();
  configureCloudSessionReload(reload);
  cloudSession.set({
    status: 'verified',
    user: { id: 'member-1', email: 'member@example.com', role: 'member', verifiedAt: 1000 },
  });
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    return new Response(null, { status: 204 });
  });

  render(CloudSettings);
  expect(screen.queryByTestId('cloud-invite-form')).toBeNull();
  await fireEvent.click(screen.getByTestId('cloud-settings-logout'));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(calls[0]).toEqual({ url: '/api/cloud/auth/logout', method: 'POST' });
});

test('ZIP import previews before confirming and never calls Local /api/*', async () => {
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET' });
    if (u === '/api/cloud/backup/import/preview') {
      return new Response(JSON.stringify({ notesCount: 2, attachmentsCount: 1, collisions: ['A.md'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u === '/api/cloud/backup/import') {
      return new Response(JSON.stringify({ imported: 2 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  });

  const { component } = render(CloudSettings);
  const importedEvents = [];
  component.$on('notesImported', (e) => importedEvents.push(e.detail));

  const file = new File([new Uint8Array([80, 75, 3, 4])], 'vault.zip', { type: 'application/zip' });
  const input = screen.getByTestId('cloud-import-zip-input');
  await fireEvent.change(input, { target: { files: [file] } });

  await waitFor(() => expect(screen.getByTestId('cloud-import-preview')).toBeTruthy());
  expect(screen.getByTestId('cloud-import-preview').textContent).toContain('2');
  expect(calls.map((c) => c.url)).toEqual(['/api/cloud/backup/import/preview']);

  await fireEvent.click(screen.getByTestId('cloud-import-confirm'));
  await waitFor(() => expect(screen.getByTestId('cloud-data-status').textContent).toContain('2'));
  expect(calls.map((c) => c.url)).toEqual(['/api/cloud/backup/import/preview', '/api/cloud/backup/import']);
  expect(importedEvents.length).toBe(1);
});
