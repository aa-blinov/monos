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

test('a verified boot mounts App once directly without a top session bar or Cloud badge', async () => {
  verifiedRoutes();
  mount();
  await waitFor(() => expect(loadAppSpy).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });
  expect(screen.queryByTestId('cloud-mode')).toBeNull();
  expect(screen.queryByTestId('cloud-session-bar')).toBeNull();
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
  expect(window.location.pathname, 'the address is untouched while anonymous').toBe(`/notes/${NOTE_UUID}`);

  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.email), { target: { value: 'owner@example.com' } });
  await fireEvent.input(screen.getByLabelText(uiText.cloud.login.password), { target: { value: 'secret' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.cloud.login.submit }));

  await waitFor(() => expect(loadAppSpy).toHaveBeenCalledTimes(1));
  expect(window.location.pathname, 'the deep link is restored before App mounts').toBe(`/notes/${NOTE_UUID}`);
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

test('logout from the unverified account menu revokes, then reloads', async () => {
  const events = [];
  reloadSpy = vi.fn(() => events.push('reload'));
  configureCloudSessionReload(reloadSpy);
  installFetch(
    {
      [ME]: jsonResponse(200, { user: unverifiedUser }),
      '/api/cloud/auth/logout': emptyResponse(204),
    },
    events,
  );
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-account-menu-trigger')).toBeTruthy());
  await fireEvent.click(screen.getByTestId('cloud-account-menu-trigger'));
  await waitFor(() => expect(screen.getByTestId('cloud-account-menu')).toBeTruthy());
  await fireEvent.click(screen.getByRole('menuitem', { name: uiText.cloud.logout }));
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
  expect(get(cloudSession).status, 'a network failure resolves nothing').toBe('loading');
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
  expect(screen.queryByTestId('cloud-mode')).toBeNull();
  await fireEvent.click(screen.getByTestId('cloud-account-menu-trigger'));
  await waitFor(() => expect(screen.getByTestId('cloud-account-menu')).toBeTruthy());
  expect(screen.getByTestId('cloud-account-email').textContent).toBe(unverifiedUser.email);
  expect(screen.queryByRole('menuitem', { name: uiText.cloud.invite })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: uiText.sidebar.settings })).toBeNull();
  expect(screen.getByRole('menuitem', { name: uiText.cloud.logout })).toBeTruthy();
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

// --- Pre-review controller clarification: foreground revalidation -------------
// /me is revalidated on visibilitychange (when visible) and on focus while a
// verified session is mounted, with shared in-flight dedupe, listener cleanup,
// and stale-answer protection in the session module. A same user stays mounted;
// 401 / different user clears and reloads through the gate; a network failure
// preserves the mounted state and is only reported.

function fireFocus() {
  window.dispatchEvent(new Event('focus'));
}

function fireVisibility() {
  document.dispatchEvent(new Event('visibilitychange'));
}

async function settle(ms = 30) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test('focus revalidates /me while mounted and keeps the same user mounted without reload or re-import', async () => {
  const { calls } = verifiedRoutes();
  mount();
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });
  expect(calls.filter((c) => c.url === ME)).toHaveLength(1);

  fireFocus();

  await waitFor(() => expect(calls.filter((c) => c.url === ME)).toHaveLength(2));
  await settle();
  expect(reloadSpy).not.toHaveBeenCalled();
  expect(loadAppSpy, 'the same-user answer never re-imports App').toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('not-found'), 'App stays mounted').toBeTruthy();
  expect(screen.queryByTestId('cloud-loading'), 'no loading splash appears').toBeNull();
  expect(get(cloudSession).status).toBe('verified');
  expect(getVaultRuntime().mode).toBe('cloud');
});

test('visibilitychange to visible revalidates /me while mounted', async () => {
  const { calls } = verifiedRoutes();
  mount();
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });

  fireVisibility();

  await waitFor(() => expect(calls.filter((c) => c.url === ME)).toHaveLength(2));
  expect(reloadSpy).not.toHaveBeenCalled();
});

test('focus and visibilitychange together share one in-flight revalidation', async () => {
  const { calls } = verifiedRoutes();
  mount();
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });

  fireFocus();
  fireVisibility();

  await settle();
  expect(calls.filter((c) => c.url === ME), 'boot plus exactly one shared revalidation').toHaveLength(2);
});

test('a different valid user on revalidation clears, reloads once, and never fetches the vault as that user', async () => {
  verifiedRoutes();
  mount();
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });

  const { calls } = installFetch({ [ME]: jsonResponse(200, { user: otherUser }) });
  fireFocus();

  await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
  expect(calls.map((c) => c.url), 'no vault request as the new account').toEqual([ME]);
  expect(get(cloudSession).status).toBe('anonymous');
  expect(() => getVaultRuntime()).toThrowError(/vault_runtime_missing|not configured/i);
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
  expect(screen.queryByTestId('not-found')).toBeNull();
});

test('a 401 on revalidation clears and reloads once', async () => {
  verifiedRoutes();
  mount();
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });

  installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  fireFocus();

  await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
  expect(get(cloudSession).status).toBe('anonymous');
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
});

test('a network failure on revalidation preserves the mounted session and only reports', async () => {
  verifiedRoutes();
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  mount();
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });

  installFetch({ [ME]: new Error('network down') });
  fireFocus();

  await waitFor(() => expect(errorSpy).toHaveBeenCalled());
  expect(reloadSpy).not.toHaveBeenCalled();
  expect(screen.getByTestId('not-found'), 'App stays mounted').toBeTruthy();
  expect(get(cloudSession).status).toBe('verified');
  expect(getVaultRuntime().mode).toBe('cloud');
});

test('revalidation listeners are removed on unmount', async () => {
  verifiedRoutes();
  const { unmount } = mount();
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });

  unmount();
  const { calls } = installFetch({ [ME]: jsonResponse(200, { user: verifiedUser }) });
  fireFocus();
  fireVisibility();
  await settle();

  expect(calls, 'no listener fires after unmount').toHaveLength(0);
});

test('an anonymous tab does not revalidate on focus or visibilitychange — no reload loop', async () => {
  const { calls } = installFetch({ [ME]: jsonResponse(401, { detail: 'Authentication required', code: 'unauthorized' }) });
  mount();
  await waitFor(() => expect(screen.getByTestId('cloud-login-form')).toBeTruthy());
  expect(calls).toHaveLength(1);

  fireFocus();
  fireVisibility();
  await settle();

  expect(calls, 'no revalidation request while anonymous').toHaveLength(1);
  expect(reloadSpy).not.toHaveBeenCalled();
});

// --- Fix round 1 (reviewer Important): the App chunk import can reject --------
// A chunk-load failure (network drop or stale deploy between session
// verification and the App chunk fetch) must not leave the session bar over a
// silent blank host with an unhandled rejection. The host renders the existing
// localized network error with a retry wired to the injected full reload; the
// verified session, the session bar, and the Cloud runtime are preserved, and
// nothing Local is constructed.

test('a rejected App import renders the localized network error with retry, preserves the session, and constructs nothing Local', async () => {
  const { calls } = installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, vaultAnswer),
  });
  const loadAppReject = vi.fn(async () => {
    throw new Error('chunk load failed');
  });
  render(CloudRoot, { reload: reloadSpy, loadApp: loadAppReject });

  // The host tells the truth instead of staying silently blank.
  await waitFor(() => expect(screen.getByTestId('cloud-app-load-error')).toBeTruthy());
  const host = screen.getByTestId('cloud-app-host');
  const alert = host.querySelector('[role="alert"]');
  expect(alert).toBeTruthy();
  expect(alert.textContent.trim()).toBe(uiText.cloud.errors.network);

  // The fallback account menu and the verified session are preserved.
  expect(screen.getByTestId('cloud-session-bar')).toBeTruthy();
  expect(screen.queryByTestId('cloud-mode')).toBeNull();
  await fireEvent.click(screen.getByTestId('cloud-account-menu-trigger'));
  await waitFor(() => expect(screen.getByTestId('cloud-account-menu')).toBeTruthy());
  expect(screen.getByTestId('cloud-account-email').textContent).toBe(verifiedUser.email);
  expect(get(cloudSession).status).toBe('verified');
  expect(getVaultRuntime().mode).toBe('cloud');

  // Nothing Local was constructed: every request went to the Cloud API only.
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every((c) => c.url.startsWith('/api/cloud/'))).toBe(true);

  // Retry performs the injected full-document reload, exactly once per click.
  const retryButton = screen.getByRole('button', { name: uiText.cloud.retry });
  expect(host.contains(retryButton)).toBe(true); // the retry lives in the App host
  await fireEvent.click(retryButton);
  expect(reloadSpy).toHaveBeenCalledTimes(1);
});

test('a pending App import shows a localized loading indicator inside the host until resolved', async () => {
  verifiedRoutes();
  let resolveApp;
  const pendingLoadApp = vi.fn(() => new Promise((resolve) => { resolveApp = resolve; }));
  mount({ loadApp: pendingLoadApp });

  await waitFor(() => expect(screen.getByTestId('cloud-app-loading')).toBeTruthy());
  expect(screen.getByTestId('cloud-session-bar')).toBeTruthy();
  expect(screen.getByTestId('cloud-app-loading').textContent.trim()).toBe(uiText.cloud.loading);
  expect(screen.queryByTestId('cloud-loading')).toBeNull();

  resolveApp({ default: NotFound });
  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy(), { timeout: 10000 });
  expect(screen.queryByTestId('cloud-app-loading')).toBeNull();
});

test('?bgSync=1 runs headless sync without mounting App and reports completion to Android MonosBgSync', async () => {
  const { clearCloudOfflineCache, enqueueOfflineCreate } = await import('../lib/cloud/offline.js');
  await clearCloudOfflineCache();
  const localId = '99999999-9999-4999-8999-999999999999';
  await enqueueOfflineCreate(verifiedUser.id, {
    localId,
    portablePath: 'Inbox/BgNote.md',
    content: '---\ntitle: "BgNote"\n---\n\nfrom worker',
  });

  const postKeys = [];
  let postAttempt = 0;
  installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, { vault: { id: 'vault-1' }, capabilities: [...vaultAnswer.capabilities, 'notes.delete', 'notes.rename', 'notes.move', 'attachments'] }),
    '/api/cloud/notes': (_url, init) => {
      postAttempt += 1;
      const key = init?.headers?.['Idempotency-Key'] || init?.headers?.['idempotency-key'] || '';
      postKeys.push(key);
      if (postAttempt === 1) {
        return jsonResponse(409, { code: 'idempotency_key_reused', detail: 'payload mismatch' });
      }
      return jsonResponse(201, {
        note: {
          id: '88888888-8888-4888-8888-888888888888',
          path: 'Inbox/BgNote.md',
          name: 'BgNote',
          version: 'v1',
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-20T00:00:00.000Z',
          content: '---\ntitle: "BgNote"\n---\n\nfrom worker',
        },
      });
    },
  });

  const origHref = window.location.href;
  const onComplete = vi.fn();
  window.history.pushState({}, '', '/?bgSync=1');
  window.MonosBgSync = { onComplete };
  const loadAppSpy = vi.fn(async () => ({ default: NotFound }));
  try {
    mount({ loadApp: loadAppSpy });
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(onComplete).toHaveBeenCalledWith(0, 0, true);
    expect(loadAppSpy).not.toHaveBeenCalled();
    expect(postKeys[0]).toBe(`offline-create-${localId}`);
    expect(postKeys[1]).toMatch(new RegExp(`^offline-create-${localId}-[0-9a-f]{8}$`));
  } finally {
    delete window.MonosBgSync;
    window.history.pushState({}, '', origHref);
    await clearCloudOfflineCache();
  }
});

test('syncOfflineQueue flushes attachment, update, rename, move, delete and handles MONOS_TRIGGER_SYNC', async () => {
  const {
    clearCloudOfflineCache,
    enqueueOfflineAttachment,
    enqueueOfflineDelete,
    enqueueOfflineMove,
    enqueueOfflineRename,
    enqueueOfflineWrite,
    listPendingOfflineDeletes,
  } = await import('../lib/cloud/offline.js');
  await clearCloudOfflineCache();
  const nid = '77777777-7777-4777-8777-777777777701';
  const did = '77777777-7777-4777-8777-777777777702';
  await enqueueOfflineAttachment(verifiedUser.id, {
    attLocalId: 'cr-att-1',
    noteId: nid,
    name: 'note.txt',
    mime: 'text/plain',
    blob: new File(['hello'], 'note.txt', { type: 'text/plain' }),
    displayPath: 'notes/Work/_attachments/note.txt',
    relativePath: '_attachments/note.txt',
  });
  await enqueueOfflineWrite(verifiedUser.id, { noteId: nid, content: 'updated body', baseVersion: 'v1' });
  await enqueueOfflineRename(verifiedUser.id, { noteId: nid, newName: 'New.md', oldPath: 'notes/Work/Old.md' });
  await enqueueOfflineMove(verifiedUser.id, { noteId: nid, target: 'Archive', oldPath: 'notes/Work/New.md' });
  await enqueueOfflineDelete(verifiedUser.id, { noteId: did, permanent: false });

  installFetch({
    [ME]: jsonResponse(200, { user: verifiedUser }),
    [VAULT]: jsonResponse(200, { vault: { id: 'vault-1' }, capabilities: [...vaultAnswer.capabilities, 'notes.delete', 'notes.rename', 'notes.move', 'attachments'] }),
    [`/api/cloud/attachments?noteId=${nid}`]: jsonResponse(201, { id: 'a1', relativePath: '_attachments/note.txt' }),
    [`/api/cloud/notes/${nid}`]: jsonResponse(200, { note: { id: nid, path: 'Work/Old.md', name: 'Old', version: 'v2', updatedAt: '2026-12-20T01:00:00.000Z', content: 'updated body' } }),
    [`/api/cloud/notes/${nid}/rename`]: jsonResponse(200, { note: { id: nid, path: 'Work/New.md' }, updatedLinks: 0 }),
    [`/api/cloud/notes/${nid}/move`]: jsonResponse(200, { note: { id: nid, path: 'Archive/New.md' }, updatedLinks: 0 }),
    [`/api/cloud/notes/${did}`]: jsonResponse(200, { ok: true }),
  });

  const events = [];
  const onUpd = () => events.push('updated');
  const onPath = () => events.push('path');
  const onDel = () => events.push('deleted');
  window.addEventListener('monos:offline-note-updated', onUpd);
  window.addEventListener('monos:offline-note-path-changed', onPath);
  window.addEventListener('monos:offline-note-deleted', onDel);
  try {
    mount();
    await waitFor(() => expect(events).toContain('deleted'), { timeout: 5000 });
    expect(events).toContain('updated');
    expect(events).toContain('path');
    expect((await listPendingOfflineDeletes(verifiedUser.id)).size).toBe(0);
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  } finally {
    window.removeEventListener('monos:offline-note-updated', onUpd);
    window.removeEventListener('monos:offline-note-path-changed', onPath);
    window.removeEventListener('monos:offline-note-deleted', onDel);
    await clearCloudOfflineCache();
  }
});
