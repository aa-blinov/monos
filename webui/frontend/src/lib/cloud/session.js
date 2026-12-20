import { writable } from 'svelte/store';
import { ApiError, get, post } from '../api/client.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../vault/runtime.js';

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

export function configureCloudSessionReload(reload) {
  reloadPage = typeof reload === 'function' ? reload : () => {};
  gateFired = false;
}

function setSession(status, user = null) {
  cloudSession.set({ status, user });
}

function clearSessionState() {
  setSession('anonymous', null);
  configureVaultRuntime(null);
}

// The injected Cloud session gate, wired as the runtime's onUnauthorized and
// fired on an account change. It clears the sensitive state and reloads the
// whole document, idempotently: a burst of 401s reloads once, and no runtime —
// Cloud or Local — survives the call.
export function cloudSessionGate() {
  if (gateFired) return;
  gateFired = true;
  clearSessionState();
  reloadPage();
}

// --- returnTo: the in-memory deep link -------------------------------------

const AUTH_PATHS = ['/login', '/invite', '/verify', '/recovery'];
const DEFAULT_RETURN = '/';
let returnTo = DEFAULT_RETURN;

// The auth surfaces are exact. /bootstrap counts only when the caller — the
// development entry — allows it; a production build never does.
export function isCloudAuthPath(path, { bootstrap = false } = {}) {
  const target = String(path ?? '');
  if (AUTH_PATHS.includes(target)) return true;
  return bootstrap && target === '/bootstrap';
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
// answer and only then installs the Cloud runtime.
async function establishSession(user) {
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
    vault = await get(VAULT, undefined, SAME_ORIGIN);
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
    throw err;
  }
  const vaultId = vault?.vault?.id ?? null;
  const capabilities = Array.isArray(vault?.capabilities) ? vault.capabilities : [];
  configureVaultRuntime(createCloudRuntime({ user, vaultId, capabilities, onUnauthorized: cloudSessionGate }));
  setSession('verified', user);
  return { status: 'verified', user, vaultId, capabilities };
}

// --- the session calls --------------------------------------------------------

// Boots the session from the cookie. A 401 proves anonymity; a network or
// server failure rethrows with the state left unresolved.
export async function bootstrapCloudSession() {
  setSession('loading', null);
  let answer;
  try {
    answer = await get(`${AUTH}/me`, undefined, SAME_ORIGIN);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      clearSessionState();
      return { status: 'anonymous' };
    }
    throw err;
  }
  return establishSession(answer?.user);
}

export async function login({ email, password } = {}) {
  const answer = await post(`${AUTH}/login`, { email, password }, SAME_ORIGIN);
  return establishSession(answer?.user);
}

// The development entry's owner bootstrap. The server creates the first owner
// verified; a closed bootstrap or a wrong token rethrows with its code.
export async function bootstrapOwner({ bootstrapToken, email, password } = {}) {
  const answer = await post(`${AUTH}/bootstrap`, { bootstrapToken, email, password }, SAME_ORIGIN);
  return establishSession(answer?.user);
}

export async function verifyEmail({ code } = {}) {
  const answer = await post(`${AUTH}/verify-email`, { code }, SAME_ORIGIN);
  return establishSession(answer?.user);
}

// Acceptance creates an unverified member and mails a verification code; it
// deliberately creates no session, so the state does not change here.
export async function acceptInvite({ code, password } = {}) {
  await post(`${AUTH}/accept-invite`, { code, password }, SAME_ORIGIN);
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

// Logout revokes the session and then reloads the whole document, so nothing
// in memory survives into the next session. The route clears the cookie on
// 401/403 as well, so those still clear and reload; a network failure rethrows
// before anything clears, because the revoke did not happen.
export async function logout() {
  try {
    await post(`${AUTH}/logout`, undefined, SAME_ORIGIN);
  } catch (err) {
    const alreadyGone = err instanceof ApiError && (err.status === 401 || err.status === 403);
    if (!alreadyGone) throw err;
  }
  clearSessionState();
  reloadPage();
}
