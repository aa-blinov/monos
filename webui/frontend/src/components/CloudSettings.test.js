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
  delete window.monosDesktop;
  configureVaultRuntime(null);
  cloudSession.set({ status: 'anonymous', user: null });
});

function mcpJson(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('renders Appearance, Data, MCP, and Account with zero Local /api/* requests', async () => {
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    calls.push({ url: u, method });
    if (u === '/api/cloud/mcp' && method === 'GET') {
      return mcpJson({ enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null });
    }
    return new Response(null, { status: 204 });
  });

  render(CloudSettings);
  expect(screen.getByTestId('cloud-settings-appearance')).toBeTruthy();
  expect(screen.getByTestId('cloud-settings-data')).toBeTruthy();
  expect(screen.getByTestId('cloud-settings-mcp')).toBeTruthy();
  expect(screen.getByTestId('cloud-settings-account')).toBeTruthy();
  expect(screen.getByTestId('cloud-account-email').textContent).toBe('owner@example.com');
  expect(screen.queryByTestId('cloud-invite-form')).toBeNull();

  await fireEvent.click(screen.getByTestId('cloud-disclosure-users'));
  expect(screen.getByTestId('cloud-invite-form')).toBeTruthy();

  await fireEvent.click(screen.getByTestId('cloud-pref-theme-fjord'));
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
    const u = String(url);
    const method = init.method || 'GET';
    calls.push({ url: u, method });
    if (u === '/api/cloud/mcp' && method === 'GET') {
      return mcpJson({ enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null });
    }
    return new Response(null, { status: 204 });
  });

  render(CloudSettings);
  expect(screen.queryByTestId('cloud-disclosure-users')).toBeNull();
  expect(screen.queryByTestId('cloud-invite-form')).toBeNull();
  await fireEvent.click(screen.getByTestId('cloud-settings-logout'));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(calls.some((c) => c.url === '/api/cloud/auth/logout' && c.method === 'POST')).toBe(true);
});

test('ZIP import previews before confirming and never calls Local /api/*', async () => {
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    calls.push({ url: u, method });
    if (u === '/api/cloud/mcp' && method === 'GET') {
      return mcpJson({ enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null });
    }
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

  const importedEvents = [];
  render(CloudSettings, {
    events: { notesImported: (e) => importedEvents.push(e.detail) },
  });

  const file = new File([new Uint8Array([80, 75, 3, 4])], 'vault.zip', { type: 'application/zip' });
  const input = screen.getByTestId('cloud-import-zip-input');
  await fireEvent.change(input, { target: { files: [file] } });

  const backupCalls = () => calls.filter((c) => c.url.startsWith('/api/cloud/backup/')).map((c) => c.url);
  await waitFor(() => expect(screen.getByTestId('cloud-import-preview')).toBeTruthy());
  expect(screen.getByTestId('cloud-import-preview').textContent).toContain('2');
  expect(backupCalls()).toEqual(['/api/cloud/backup/import/preview']);

  await fireEvent.click(screen.getByTestId('cloud-import-confirm'));
  await waitFor(() => expect(screen.getByTestId('cloud-data-status').textContent).toContain('2'));
  expect(backupCalls()).toEqual([
    '/api/cloud/backup/import/preview',
    '/api/cloud/backup/import',
  ]);
  expect(importedEvents.length).toBe(1);
});

test('MCP settings enable shows one-time token, reload masks it, renew rotates, and disable turns it off', async () => {
  let state = { enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null };
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : null });
    if (u === '/api/cloud/mcp' && method === 'GET') {
      return mcpJson(state);
    }
    if (u === '/api/cloud/mcp' && method === 'PUT') {
      const parsed = JSON.parse(init.body);
      if (parsed.enabled && !state.hasToken) {
        state = { enabled: true, hasToken: true, tokenPrefix: 'mcp_first123', url: 'https://monos.example/mcp', updatedAt: 100 };
        return mcpJson({ ...state, token: 'mcp_first123_secret_one' });
      }
      state = { ...state, enabled: Boolean(parsed.enabled), updatedAt: 200 };
      return mcpJson(state);
    }
    if (u === '/api/cloud/mcp/token' && method === 'POST') {
      state = { enabled: true, hasToken: true, tokenPrefix: 'mcp_second45', url: 'https://monos.example/mcp', updatedAt: 300 };
      return mcpJson({ ...state, token: 'mcp_second45_secret_two' });
    }
    return new Response('{}', { status: 404 });
  });

  const first = render(CloudSettings);
  const checkbox = await screen.findByLabelText(uiText.cloud.mcp.toggle);
  await fireEvent.click(checkbox);

  const tokenField = await screen.findByTestId('cloud-mcp-token-value');
  expect(tokenField.value).toBe('mcp_first123_secret_one');
  await fireEvent.click(screen.getByTestId('cloud-disclosure-mcp-snippet'));
  expect(screen.getByTestId('cloud-mcp-connection').textContent).toContain('mcp_first123_secret_one');

  // Remount simulates reload: raw token is gone, only masked prefix remains.
  first.unmount();
  render(CloudSettings);
  const maskedField = await screen.findByTestId('cloud-mcp-token-masked');
  expect(maskedField.value).toContain('mcp_first123');
  expect(screen.queryByTestId('cloud-mcp-token-value')).toBeNull();

  // Rotate via ConfirmModal.
  await fireEvent.click(screen.getByTestId('cloud-mcp-renew'));
  const confirmBtn = await screen.findByRole('button', { name: uiText.cloud.mcp.renewAction });
  await fireEvent.click(confirmBtn);
  const rotatedField = await screen.findByTestId('cloud-mcp-token-value');
  expect(rotatedField.value).toBe('mcp_second45_secret_two');

  // Disable toggle.
  await fireEvent.click(screen.getByLabelText(uiText.cloud.mcp.toggle));
  await waitFor(() => expect(calls.some((c) => c.url === '/api/cloud/mcp' && c.method === 'PUT' && c.body?.enabled === false)).toBe(true));
});

test('renders Desktop switcher card when running in desktop Cloud mode', async () => {
  const switchToCloud = vi.fn(async () => ({ ok: false }));
  window.monosDesktop = {
    mode: 'cloud',
    getConfig: vi.fn(async () => ({ cloudUrl: 'https://monos.blinov.monster' })),
    switchToCloud,
  };
  globalThis.fetch = vi.fn(async (url) => {
    if (String(url) === '/api/cloud/mcp') {
      return mcpJson({ enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null });
    }
    return new Response(null, { status: 204 });
  });

  render(CloudSettings);
  expect(screen.getByTestId('cloud-desktop-section')).toBeTruthy();
  const urlInput = screen.getByLabelText(uiText.cloud.desktop.serverLabel);
  await waitFor(() => expect(urlInput.value).toBe('https://monos.blinov.monster'));

  await fireEvent.input(urlInput, { target: { value: 'http://insecure.example' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.desktop.connect }));
  await waitFor(() => expect(switchToCloud).toHaveBeenCalledWith('http://insecure.example'));
  await waitFor(() => expect(screen.getByTestId('cloud-desktop-section').textContent).toContain(uiText.cloud.desktop.invalidUrl));
  expect(screen.queryByTestId('cloud-desktop-switch-local')).toBeNull();
});

test('scroll-spy marks the section filling the viewport as active on scroll', async () => {
  globalThis.fetch = vi.fn(async (url) => {
    if (String(url) === '/api/cloud/mcp') {
      return mcpJson({ enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null });
    }
    return new Response(null, { status: 204 });
  });
  const originalRaf = window.requestAnimationFrame;
  window.requestAnimationFrame = (cb) => { cb(); return 1; };
  try {
    render(CloudSettings);
    const scroller = screen.getByTestId('cloud-settings');
    scroller.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600, left: 0, right: 390, width: 390 });
    const rects = {
      'cloud-settings-appearance': { top: -800, bottom: -100 },
      'cloud-settings-data': { top: -100, bottom: 100 },
      'cloud-settings-mcp': { top: 100, bottom: 580 },
      'cloud-settings-account': { top: 580, bottom: 900 },
    };
    for (const [id, r] of Object.entries(rects)) {
      document.getElementById(id).getBoundingClientRect = () => ({ ...r, height: r.bottom - r.top, left: 0, right: 390, width: 390 });
    }
    await fireEvent.scroll(scroller);
    await waitFor(() => {
      const active = screen.getByTestId('settings-nav').querySelector('[aria-current="true"]');
      expect(active?.getAttribute('data-nav-id')).toBe('cloud-settings-mcp');
    });
  } finally {
    window.requestAnimationFrame = originalRaf;
  }
});

test('vault health disclosure lazily loads /api/cloud/notes/maintenance and navigates on click', async () => {
  const calls = [];
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url);
    calls.push(u);
    if (u === '/api/cloud/mcp') {
      return mcpJson({ enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null });
    }
    if (u === '/api/cloud/notes/maintenance') {
      return mcpJson({
        broken: [{ id: 'n1', path: 'notes/Hub.md', name: 'Hub', target: 'Ghost' }],
        orphans: [{ id: 'n2', path: 'notes/Lonely.md', name: 'Lonely', category: 'Inbox' }],
        orphanCount: 1,
        stale: [{ id: 'n2', path: 'notes/Lonely.md', name: 'Lonely', updatedAt: 1700000000000 }],
        staleCount: 1,
        staleDays: 180,
      });
    }
    return new Response(null, { status: 204 });
  });

  const navEvents = [];
  render(CloudSettings, {
    events: { navigate: (e) => navEvents.push(e.detail) },
  });

  expect(calls.includes('/api/cloud/notes/maintenance')).toBe(false);
  await fireEvent.click(screen.getByTestId('cloud-disclosure-health'));
  await waitFor(() => {
    expect(screen.getByTestId('cloud-vault-health').textContent).toContain('[[Ghost]]');
    expect(screen.getByTestId('cloud-vault-health').textContent).toContain('Lonely');
  });

  await fireEvent.click(screen.getByText('Hub'));
  expect(navEvents).toEqual([{ id: 'n1', path: 'notes/Hub.md', name: 'Hub', isDir: false }]);
});

test('MCP settings lists/revokes connected OAuth apps and creates scoped named tokens', async () => {
  let grants = [{
    grantId: 'g-1',
    clientId: 'mco_cli_1',
    clientName: 'Claude Code',
    scope: 'mcp:read mcp:write',
    createdAt: 1700000000000,
    lastUsedAt: null,
    expiresAt: 1900000000000,
  }];
  let tokens = [];
  const calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method, body });
    if (u === '/api/cloud/mcp') return mcpJson({ enabled: false, hasToken: false, tokenPrefix: null, url: 'https://monos.example/mcp', updatedAt: null });
    if (u === '/api/cloud/mcp/oauth/grants' && method === 'GET') return mcpJson({ grants });
    if (u === '/api/cloud/mcp/oauth/grants/g-1' && method === 'DELETE') {
      grants = [];
      return mcpJson({ revoked: true });
    }
    if (u === '/api/cloud/mcp/tokens' && method === 'GET') return mcpJson({ tokens });
    if (u === '/api/cloud/mcp/tokens' && method === 'POST') {
      const rec = { id: 't-1', name: body.name, tokenPrefix: 'mcp_ro123456', scopes: body.scopes.join(' '), createdAt: 1700000000000, lastUsedAt: null };
      tokens = [rec];
      return mcpJson({ token: 'mcp_ro123456_secret', record: rec, url: 'https://monos.example/mcp' }, 201);
    }
    if (u === '/api/cloud/mcp/audit') return mcpJson({ items: [] });
    return new Response(null, { status: 204 });
  });

  render(CloudSettings);
  const connection = await screen.findByTestId('cloud-mcp-connection');
  expect(connection.querySelector('input')?.value).toBe('https://monos.example/mcp');
  await fireEvent.click(screen.getByTestId('cloud-disclosure-mcp-snippet'));
  expect(connection.textContent).toContain('claude mcp add --transport http monos https://monos.example/mcp');
  expect(connection.textContent).toContain('codex mcp add monos --url https://monos.example/mcp');

  await fireEvent.click(await screen.findByTestId('cloud-disclosure-mcp-oauth'));
  await waitFor(() => expect(screen.getByTestId('cloud-mcp-oauth-grants').textContent).toContain('Claude Code'));
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.mcp.oauthRevoke }));
  await waitFor(() => expect(calls.some((c) => c.url === '/api/cloud/mcp/oauth/grants/g-1' && c.method === 'DELETE')).toBe(true));
  await waitFor(() => expect(screen.getByTestId('cloud-mcp-oauth-grants').textContent).toContain(uiText.cloud.mcp.oauthEmpty));

  await fireEvent.click(screen.getByTestId('cloud-disclosure-mcp-tokens'));
  await fireEvent.input(screen.getByTestId('cloud-mcp-token-name'), { target: { value: 'CI Reader' } });
  await fireEvent.change(document.getElementById('cloud-mcp-token-scope'), { target: { value: 'read' } });
  await fireEvent.click(screen.getByTestId('cloud-mcp-token-create'));
  await waitFor(() => {
    const postCall = calls.find((c) => c.url === '/api/cloud/mcp/tokens' && c.method === 'POST');
    expect(postCall?.body).toEqual({ name: 'CI Reader', scopes: ['mcp:read'] });
  });
  const secretBox = await screen.findByTestId('cloud-mcp-named-secret');
  expect(secretBox.querySelector('input')?.value).toBe('mcp_ro123456_secret');
  expect(connection.textContent).toContain('mcp_ro123456_secret');
});

test('the Android app has its own section with its version and the update in one button', async () => {
  globalThis.fetch = vi.fn(async () => new Response(null, { status: 204 }));
  const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile MonosAndroid/1.31.0');
  const url = 'https://github.com/aa-blinov/monos/releases/download/android-v1.31.1/monos-android-v1.31.1.apk';
  window.MonosAndroid = { checkForUpdates: vi.fn(), downloadUpdate: vi.fn() };
  try {
    const text = uiText.cloud.androidApp;
    render(CloudSettings);
    expect(screen.getByTestId('cloud-app-version').textContent).toBe('Monos for Android 1.31.0');
    await fireEvent.click(screen.getByRole('button', { name: text.check }));
    expect(window.MonosAndroid.checkForUpdates).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(window.__monosOnUpdateCheckResult).toBeTypeOf('function'));
    window.__monosOnUpdateCheckResult({ available: true, version: '1.31.1', downloadUrl: url, currentVersion: '1.31.0' });
    await fireEvent.click(await screen.findByRole('button', { name: text.update }));
    expect(window.MonosAndroid.downloadUpdate).toHaveBeenCalledWith(url);
    expect(screen.getByTestId('cloud-app-update-status').textContent).toBe('Update 1.31.1 is available');
  } finally {
    delete window.MonosAndroid;
    agent.mockRestore();
  }
});

test('the browser has no app section', () => {
  globalThis.fetch = vi.fn(async () => new Response(null, { status: 204 }));
  render(CloudSettings);
  expect(screen.queryByTestId('cloud-settings-app')).toBeNull();
});
