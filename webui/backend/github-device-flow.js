/**
 * Signing in to GitHub without a pasted key.
 *
 * The device flow asks GitHub for a short code, the person types it in a browser, and GitHub hands back a token.
 * No client secret exists in this flow, which is the only reason it can ship inside an app that anyone can open:
 * the client id travels in the address, and the code the person types is what proves the two ends belong together.
 *
 * The client id comes from an OAuth App registered on GitHub (Settings → Developer settings → OAuth Apps, with
 * "Enable Device Flow" ticked). That registration is the one step this code cannot do: it belongs to the account
 * owner. Every function here is pure or a single fetch, so the shapes are tested without a network.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(HERE, 'github-oauth.json');

/** What the app asks for: reading and writing the notes repository, and making one when there is none. */
export const DEVICE_SCOPE = 'repo';

/**
 * The id of the OAuth App this build belongs to.
 *
 * Read from the environment first (a development run, or a build that injects it), then from `github-oauth.json`
 * beside this file. An empty id is a build that has no sign-in button, not a broken one: the token field stays.
 */
export function clientId() {
  const fromEnv = String(process.env.MONOS_GITHUB_CLIENT_ID || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
    return typeof parsed?.client_id === 'string' ? parsed.client_id.trim() : '';
  } catch {
    return '';
  }
}

/** The body of `POST https://github.com/login/device/code`. */
export function deviceCodeBody(clientId, scope = DEVICE_SCOPE) {
  return new URLSearchParams({ client_id: clientId, scope }).toString();
}

/** The body of the token poll. `device_code` is the long one GitHub gave us; the person never sees it. */
export function deviceTokenBody(clientId, deviceCode) {
  return new URLSearchParams({
    client_id: clientId,
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  }).toString();
}

/**
 * The answer to the code request, as the page needs it.
 *
 * @param {any} data
 * @returns {{ ok: boolean, deviceCode?: string, userCode?: string, verificationUri?: string, interval?: number, expiresIn?: number, message?: string }}
 */
export function parseDeviceCode(data) {
  const deviceCode = typeof data?.device_code === 'string' ? data.device_code : '';
  const userCode = typeof data?.user_code === 'string' ? data.user_code : '';
  if (!deviceCode || !userCode) {
    return { ok: false, message: typeof data?.error_description === 'string' ? data.error_description : 'GitHub answered something unexpected' };
  }
  return {
    ok: true,
    deviceCode,
    userCode,
    verificationUri: typeof data?.verification_uri === 'string' ? data.verification_uri : 'https://github.com/login/device',
    // GitHub says how often the app may ask; asking faster is refused outright.
    interval: Number.isFinite(data?.interval) && data.interval > 0 ? Math.max(5, Number(data.interval)) : 5,
    expiresIn: Number.isFinite(data?.expires_in) && data.expires_in > 0 ? Number(data.expires_in) : 900,
  };
}

/**
 * One poll's outcome. `pending` is the normal answer until the person finishes in the browser, and it is not an
 * error: the page keeps the code on screen and tries again.
 *
 * @param {any} data
 * @returns {{ status: 'authorized'|'pending'|'slow_down'|'expired'|'denied'|'failed', token?: string, interval?: number, message?: string }}
 */
export function parseTokenAnswer(data) {
  if (typeof data?.access_token === 'string' && data.access_token) {
    return { status: 'authorized', token: data.access_token };
  }
  const error = typeof data?.error === 'string' ? data.error : '';
  if (error === 'authorization_pending') return { status: 'pending' };
  if (error === 'slow_down') {
    const wait = Number.isFinite(data?.interval) && data.interval > 0 ? Math.max(5, Number(data.interval)) : 10;
    return { status: 'slow_down', interval: wait };
  }
  if (error === 'expired_token') return { status: 'expired', message: 'The code expired. Ask for a new one.' };
  if (error === 'access_denied') return { status: 'denied', message: 'The sign-in was cancelled on GitHub.' };
  const described = typeof data?.error_description === 'string' && data.error_description ? data.error_description : '';
  return { status: 'failed', message: described || 'GitHub answered something unexpected' };
}
