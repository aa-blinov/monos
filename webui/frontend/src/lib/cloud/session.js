import { writable } from 'svelte/store';
import { ApiError, del, get, post } from '../api/client.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../vault/runtime.js';
import { clearCloudOfflineCache, clearCloudSessionCache, hasIndexedDb, loadOfflineSession, saveOfflineSession, setCloudOffline } from './offline.js';
import { lockE2eeSession } from './e2ee.js';
import { clearE2eeSearchIndex } from './e2ee-search.js';
import { clearTabs } from '../open-tabs.js';
import { clearViewCache } from './view-cache.js';
import { clearCloudBootstrap } from './bootstrap.js';
import { clearPendingPreferences } from '../stores/persisted.js';

// The Cloud web session over the identity routes at /api/cloud/auth and the
// vault answer at /api/cloud/vault. Every request is same-origin JSON with
// explicit credentials; the session cookie is HttpOnly and never touches this
// module, so no token is ever read, written, or persisted here. Session state
// and returnTo live in memory only: a full document reload (logout, a 401, an
// account change) is what guarantees no previous account's notes survive.
//
// The module never mounts anything and never falls back to Local. A network
// failure is not a 401: it rethrows, leaves the session unresolved, and the
// caller shows the error. Only a verified session plus the vault capability
// answer installs the Cloud runtime.

const AUTH = '/api/cloud/auth';
const VAULT = '/api/cloud/vault';
const SAME_ORIGIN = { credentials: 'same-origin' };

// The non-persisted session state. 'loading' means the boot has not resolved
// (in flight, or failed with a network error that proves nothing); 'anonymous'
// means no session exists (proven by a 401); 'unverified' means a session
// exists but the account may reach only the auth surfaces; 'verified' means
// the vault answer arrived and the Cloud runtime is installed.
export const cloudSession = writable({ status: 'loading', user: null });

// The full-document reload is injected by the entry (window.location.reload)
// and by tests (a spy). The module never reloads on its own.
let reloadPage = () => {};
let gateFired = false;

// Race protection for background answers. Every boot and revalidation stamps
// the epoch at start; an answer that lands after a newer stamp is stale and is
// discarded, so an older boot/revalidation answer can never mount or swap an
// account after a newer one. The gate and logout bump the epoch too, which
// invalidates any answer still in flight when they fire.
let epoch = 0;
let revalidationFlight = null;

function nextEpoch() {
  epoch += 1;
  return epoch;
}

export function configureCloudSessionReload(reload) {
  reloadPage = typeof reload === 'function' ? reload : () => {};
  gateFired = false;
}

function setSession(status, user = null) {
  cloudSession.set({ status, user });
}

function clearMemorySessionState() {
  setSession('anonymous', null);
  configureVaultRuntime(null);
  lockE2eeSession();
  clearE2eeSearchIndex();
  clearTabs();
  clearViewCache();
  clearCloudBootstrap();
  clearPendingPreferences();
  // The Android home screen shows note titles: they leave with the session.
  try { globalThis.window?.MonosAndroid?.updateWidgetData?.('{"items":[]}'); } catch { /* ignore */ }
}

// Only an explicit logout may drop unsent work; an expired session keeps the queue for its owner.
async function clearSessionState(clearStorage = clearCloudSessionCache) {
  clearMemorySessionState();
  await Promise.race([
    clearStorage(),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);
}

// The injected Cloud session gate, wired as the runtime's onUnauthorized and
// fired on an account change. It clears the sensitive state and reloads the
// whole document, idempotently: a burst of 401s reloads once, and no runtime —
// Cloud or Local — survives the call. The epoch bump invalidates any boot or
// revalidation answer still in flight, so none can re-establish state after
// the clear.
export function cloudSessionGate() {
  if (gateFired) return;
  gateFired = true;
  epoch += 1;
  clearMemorySessionState();
  if (typeof globalThis.indexedDB === 'undefined' && typeof globalThis.caches === 'undefined') {
    void clearCloudSessionCache();
    reloadPage();
    return;
  }
  void Promise.race([
    clearCloudSessionCache(),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]).finally(() => reloadPage());
}

// --- returnTo: the in-memory deep link -------------------------------------

const AUTH_PATHS = ['/login', '/invite', '/verify', '/recovery'];
const DEFAULT_RETURN = '/';
let returnTo = DEFAULT_RETURN;

// The auth surfaces are exact. /bootstrap counts only when the caller — the
// development entry — allows it; a production build never does.
export function isCloudAuthPath(path, { bootstrap = false } = {}) {
  const pathname = String(path ?? '').split(/[?#]/)[0];
  if (AUTH_PATHS.includes(pathname)) return true;
  return bootstrap && pathname === '/bootstrap';
}

// Captures a deep link worth returning to. Auth paths never overwrite a link
// already captured, so navigating between the auth surfaces loses nothing.
export function captureReturnTo(path, options = {}) {
  const target = String(path ?? '');
  if (target && !isCloudAuthPath(target, options)) returnTo = target;
}

// Reads the captured link and resets it, so a later login cannot reuse a stale
// one. The caller restores it with history.replaceState before App mounts.
export function consumeReturnTo() {
  const target = returnTo;
  returnTo = DEFAULT_RETURN;
  return target;
}

// --- error mapping -----------------------------------------------------------

// The server answers every failure with { detail, code }. The code — never the
// detail — selects the localized line; anything unmapped falls back to the
// generic one, and a network failure (status 0) has its own.
export function cloudErrorCode(err) {
  if (err instanceof ApiError) {
    if (err.status === 0) return 'network';
    const code = err.body?.code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return 'unknown';
}

export function cloudErrorText(err, text) {
  const errors = text?.cloud?.errors ?? {};
  return errors[cloudErrorCode(err)] ?? errors.unknown ?? '';
}

// --- session establishment ---------------------------------------------------

function installedCloudUserId() {
  try {
    const runtime = getVaultRuntime();
    return runtime.mode === 'cloud' ? runtime.user?.id ?? null : null;
  } catch {
    return null;
  }
}

// Turns a user answer into session state. A different account than the one
// whose runtime is mounted fires the gate instead of swapping in place, so no
// in-memory notes cross accounts. An unverified account stops at the auth
// surfaces without a vault request. A verified account fetches the vault
// answer and only then installs the Cloud runtime. When called with an epoch
// stamp (boot), an answer that has gone stale meanwhile is discarded before
// anything mounts or swaps.
async function tryOfflineSessionFallback(myEpoch, allowCachedFallback) {
  const canUseFallback = Boolean(
    allowCachedFallback
    || (typeof navigator !== 'undefined' && navigator.onLine === false)
    || hasIndexedDb(),
  );
  if (!canUseFallback) return null;
  const cached = await loadOfflineSession();
  if (!cached?.user || myEpoch !== epoch) return null;
  configureVaultRuntime(createCloudRuntime({
    user: cached.user,
    vaultId: cached.vaultId,
    capabilities: cached.capabilities,
    onUnauthorized: cloudSessionGate,
  }));
  setCloudOffline(true);
  setSession('verified', cached.user);
  return { status: 'verified', user: cached.user, vaultId: cached.vaultId, capabilities: cached.capabilities, offline: true };
}

async function establishSession(user, myEpoch = null, { allowCachedFallback = false, timeoutMs = undefined } = {}) {
  if (myEpoch !== null && myEpoch !== epoch) return { status: 'stale' };
  if (!user || typeof user.id !== 'string') {
    clearSessionState();
    return { status: 'anonymous' };
  }
  const activeId = installedCloudUserId();
  if (activeId && activeId !== user.id) {
    cloudSessionGate();
    return { status: 'reloading', user };
  }
  // The server requires an integer verifiedAt (I-4); anything else fails closed
  // to the auth-only state rather than reaching the vault routes.
  if (!Number.isInteger(user.verifiedAt)) {
    setSession('unverified', user);
    return { status: 'unverified', user };
  }
  let vault;
  try {
    vault = await get(VAULT, undefined, timeoutMs ? { ...SAME_ORIGIN, timeoutMs } : SAME_ORIGIN);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      // The session died between the user answer and the vault answer.
      clearSessionState();
      return { status: 'anonymous' };
    }
    if (err instanceof ApiError && err.status === 403 && err.body?.code === 'email_not_verified') {
      setSession('unverified', user);
      return { status: 'unverified', user };
    }
    if (err instanceof ApiError && err.status === 0) {
      const offline = await tryOfflineSessionFallback(myEpoch, allowCachedFallback);
      if (offline) return offline;
    }
    throw err;
  }
  if (myEpoch !== null && myEpoch !== epoch) return { status: 'stale' };
  const vaultId = vault?.vault?.id ?? null;
  const capabilities = Array.isArray(vault?.capabilities) ? vault.capabilities : [];
  configureVaultRuntime(createCloudRuntime({ user, vaultId, capabilities, onUnauthorized: cloudSessionGate }));
  setCloudOffline(false);
  void saveOfflineSession({ user, vaultId, capabilities });
  setSession('verified', user);
  return { status: 'verified', user, vaultId, capabilities };
}

// --- the session calls --------------------------------------------------------

// Boots the session from the cookie. A 401 proves anonymity; a network or
// server failure rethrows with the state left unresolved. The epoch stamp makes
// a boot answer that has been superseded by a newer boot or revalidation
// discard itself instead of mounting or swapping an account.
export async function bootstrapCloudSession({ allowCachedFallback = false } = {}) {
  const myEpoch = nextEpoch();
  setSession('loading', null);
  const savedBeforeBoot = (hasIndexedDb() || allowCachedFallback || (typeof navigator !== 'undefined' && navigator.onLine === false))
    ? await loadOfflineSession()
    : null;
  const bootTimeoutMs = savedBeforeBoot ? 6000 : undefined;
  let answer;
  try {
    answer = await get(`${AUTH}/me`, undefined, bootTimeoutMs ? { ...SAME_ORIGIN, timeoutMs: bootTimeoutMs } : SAME_ORIGIN);
  } catch (err) {
    if (myEpoch !== epoch) return { status: 'stale' };
    if (err instanceof ApiError && err.status === 401) {
      clearSessionState();
      return { status: 'anonymous' };
    }
    if (err instanceof ApiError && err.status === 0) {
      const offline = await tryOfflineSessionFallback(myEpoch, allowCachedFallback);
      if (offline) return offline;
    }
    throw err;
  }
  if (myEpoch !== epoch) return { status: 'stale' };
  return establishSession(answer?.user, myEpoch, { allowCachedFallback, timeoutMs: bootTimeoutMs });
}

export async function login({ email, password } = {}) {
  const myEpoch = nextEpoch();
  const answer = await post(`${AUTH}/login`, { email, password }, SAME_ORIGIN);
  if (answer?.mfaRequired && answer?.challengeToken) {
    return {
      status: 'mfa_required',
      mfaRequired: true,
      challengeToken: answer.challengeToken,
      methods: Array.isArray(answer.methods) ? answer.methods : ['totp', 'recovery'],
    };
  }
  return establishSession(answer?.user, myEpoch);
}

export async function completePasskeyLogin(answer) {
  const myEpoch = nextEpoch();
  return establishSession(answer?.user, myEpoch);
}

export async function verifyMfaLogin({ challengeToken, code } = {}) {
  const myEpoch = nextEpoch();
  const answer = await post(`${AUTH}/mfa/verify`, { challengeToken, code }, SAME_ORIGIN);
  return establishSession(answer?.user, myEpoch);
}

export async function getMfaStatus() {
  return get(`${AUTH}/mfa/status`, undefined, SAME_ORIGIN);
}

export async function setupTotp({ password } = {}) {
  return post(`${AUTH}/mfa/totp/setup`, { password }, SAME_ORIGIN);
}

export async function enableTotp({ setupToken, code }) {
  return post(`${AUTH}/mfa/totp/enable`, { setupToken, code }, SAME_ORIGIN);
}

export async function disableTotp({ password, code }) {
  return post(`${AUTH}/mfa/totp/disable`, { password, code }, SAME_ORIGIN);
}

export async function regenerateRecoveryCodes({ password, code }) {
  return post(`${AUTH}/mfa/recovery-codes/regenerate`, { password, code }, SAME_ORIGIN);
}

// The development entry's owner bootstrap. The server creates the first owner
// verified; a closed bootstrap or a wrong token rethrows with its code.
export async function bootstrapOwner({ bootstrapToken, email, password } = {}) {
  const myEpoch = nextEpoch();
  const answer = await post(`${AUTH}/bootstrap`, { bootstrapToken, email, password }, SAME_ORIGIN);
  return establishSession(answer?.user, myEpoch);
}

export async function verifyEmail({ code } = {}) {
  const myEpoch = nextEpoch();
  const answer = await post(`${AUTH}/verify-email`, { code }, SAME_ORIGIN);
  return establishSession(answer?.user, myEpoch);
}

// Acceptance consumes the invite, creates a verified member and session cookie,
// and installs the Cloud runtime in one step.
export async function acceptInvite({ code, password } = {}) {
  const myEpoch = nextEpoch();
  const answer = await post(`${AUTH}/accept-invite`, { code, password }, SAME_ORIGIN);
  return establishSession(answer?.user, myEpoch);
}

// Both request routes answer 204 for every input, known account or not.
export async function requestVerification({ email } = {}) {
  await post(`${AUTH}/verification/request`, { email }, SAME_ORIGIN);
}

export async function requestRecovery({ email } = {}) {
  await post(`${AUTH}/recovery/request`, { email }, SAME_ORIGIN);
}

// Confirmation revokes every session of the account server-side and creates
// none; the caller walks the person back to login.
export async function confirmRecovery({ code, password } = {}) {
  await post(`${AUTH}/recovery/confirm`, { code, password }, SAME_ORIGIN);
}

export async function invite({ email } = {}) {
  await post(`${AUTH}/invitations`, { email }, SAME_ORIGIN);
}

export async function changePassword({ currentPassword, newPassword, revokeOtherSessions = true } = {}) {
  return post(`${AUTH}/change-password`, { currentPassword, newPassword, revokeOtherSessions }, SAME_ORIGIN);
}

export async function listSessions() {
  return get(`${AUTH}/sessions`, undefined, SAME_ORIGIN);
}

export async function revokeSession(sessionId) {
  return del(`${AUTH}/sessions/${encodeURIComponent(sessionId)}`, SAME_ORIGIN);
}

export async function revokeOtherSessions() {
  return post(`${AUTH}/sessions/revoke-others`, {}, SAME_ORIGIN);
}

export async function listAdminUsers() {
  return get(`${AUTH}/admin/users`, undefined, SAME_ORIGIN);
}

export async function revokeInvitation(id) {
  return del(`${AUTH}/invitations/${encodeURIComponent(id)}`, SAME_ORIGIN);
}

export async function disableUser(userId) {
  return post(`${AUTH}/admin/users/${encodeURIComponent(userId)}/disable`, {}, SAME_ORIGIN);
}

export async function enableUser(userId) {
  return post(`${AUTH}/admin/users/${encodeURIComponent(userId)}/enable`, {}, SAME_ORIGIN);
}

// Logout revokes the session and then reloads the whole document, so nothing
// in memory survives into the next session. The route clears the cookie on
// 401/403 as well, so those still clear and reload; a network failure rethrows
// before anything clears, because the revoke did not happen. The epoch bump at
// the start invalidates any revalidation answer still in flight, so none can
// re-establish state after the clear.
export async function logout() {
  epoch += 1;
  try {
    await post(`${AUTH}/logout`, undefined, SAME_ORIGIN);
  } catch (err) {
    const alreadyGone = err instanceof ApiError && (err.status === 401 || err.status === 403);
    if (!alreadyGone) throw err;
  }
  await clearSessionState(clearCloudOfflineCache);
  reloadPage();
}

// Foreground revalidation (pre-review ruling): re-read /me when the document
// returns to the foreground, so a session that changed in another tab cannot
// keep showing the previous account's mounted data. Called by CloudRoot on
// visibilitychange (when visible) and on focus, only while a verified session
// is mounted.
//
// - Concurrent calls share one in-flight request (dedupe); after it settles a
//   new event starts a fresh revalidation.
// - Every answer is epoch-stamped: one that lands after a newer boot,
//   revalidation, gate, or logout is stale and is discarded with no side
//   effects, so an older answer can never mount or swap an account after a
//   newer one.
// - A same verified user stays mounted: only the store's user is refreshed —
//   no loading state, no reload, no runtime clear, no vault request.
// - A 401, a missing/malformed user, an unverified answer, or a different user
//   id than the mounted runtime clears session and runtime and fires the
//   injected full-document reload through the gate. The new account is never
//   established in place and no vault request is ever issued for it.
// - A network or server failure rethrows with the session, runtime, and
//   mounted state fully preserved; the gate is never fired and Local is never
//   mounted. The caller reports the error through the existing error path.
// - With no mounted Cloud runtime there is nothing to revalidate: an idle
//   no-op with no request, so an anonymous tab can never reload-loop.
export function revalidateCloudSession() {
  if (revalidationFlight) return revalidationFlight;
  if (!installedCloudUserId()) return Promise.resolve({ status: 'idle' });
  const myEpoch = nextEpoch();
  const flight = (async () => {
    let answer;
    try {
      answer = await get(`${AUTH}/me`, undefined, SAME_ORIGIN);
    } catch (err) {
      if (myEpoch !== epoch) return { status: 'stale' };
      if (err instanceof ApiError && err.status === 401) {
        cloudSessionGate();
        return { status: 'reloading' };
      }
      throw err;
    }
    if (myEpoch !== epoch) return { status: 'stale' };
    const user = answer?.user;
    const mountedId = installedCloudUserId();
    if (!user || typeof user.id !== 'string' || !Number.isInteger(user.verifiedAt) || !mountedId || mountedId !== user.id) {
      cloudSessionGate();
      return { status: 'reloading' };
    }
    setSession('verified', user);
    return { status: 'verified', user };
  })();
  revalidationFlight = flight;
  const release = () => {
    if (revalidationFlight === flight) revalidationFlight = null;
  };
  flight.then(release, release);
  return flight;
}
