import { del, get, post } from '../api/client.js';

const AUTH = '/api/cloud/auth';
const SAME_ORIGIN = { credentials: 'same-origin' };

export function isWebAuthnSupported() {
  return typeof globalThis.window !== 'undefined'
    && typeof globalThis.PublicKeyCredential === 'function'
    && Boolean(globalThis.navigator?.credentials?.create)
    && Boolean(globalThis.navigator?.credentials?.get);
}

export function base64UrlToBytes(value) {
  const padded = String(value || '').replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(value || '').length / 4) * 4, '=');
  const bin = globalThis.atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64Url(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return globalThis.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function listPasskeys() {
  const res = await get(`${AUTH}/passkeys`, undefined, SAME_ORIGIN);
  return Array.isArray(res?.passkeys) ? res.passkeys : [];
}

// Adding or removing a key changes how the account is entered, so the server asks for the password again,
// and for the code when two-factor sign-in is on.
function identity({ password = '', code = '' } = {}) {
  return { password, ...(code ? { code } : {}) };
}

export async function deletePasskey(id, proof) {
  return del(`${AUTH}/passkeys/${encodeURIComponent(id)}`, { ...SAME_ORIGIN, body: identity(proof) });
}

export async function registerPasskey(name = 'Passkey', proof = {}) {
  if (!isWebAuthnSupported()) throw new Error('webauthn_unsupported');
  const { challengeToken, options } = await post(`${AUTH}/passkeys/register/options`, identity(proof), SAME_ORIGIN);
  const publicKey = {
    ...options,
    challenge: base64UrlToBytes(options.challenge),
    user: {
      ...options.user,
      id: base64UrlToBytes(options.user.id),
    },
    excludeCredentials: (options.excludeCredentials || []).map((c) => ({
      ...c,
      id: base64UrlToBytes(c.id),
    })),
  };
  const credential = await globalThis.navigator.credentials.create({ publicKey });
  if (!credential) throw new Error('passkey_cancelled');
  const transports = typeof credential.response?.getTransports === 'function'
    ? credential.response.getTransports()
    : [];
  const verified = await post(`${AUTH}/passkeys/register/verify`, {
    challengeToken,
    name: String(name || 'Passkey').trim() || 'Passkey',
    response: {
      clientDataJSON: bytesToBase64Url(credential.response.clientDataJSON),
      attestationObject: bytesToBase64Url(credential.response.attestationObject),
      transports,
    },
  }, SAME_ORIGIN);
  return verified?.passkey;
}

export async function requestPasskeyLoginAssertion() {
  if (!isWebAuthnSupported()) throw new Error('webauthn_unsupported');
  const { challengeToken, options } = await post(`${AUTH}/passkeys/login/options`, {}, SAME_ORIGIN);
  const publicKey = {
    ...options,
    challenge: base64UrlToBytes(options.challenge),
    allowCredentials: (options.allowCredentials || []).map((c) => ({
      ...c,
      id: base64UrlToBytes(c.id),
    })),
  };
  const assertion = await globalThis.navigator.credentials.get({ publicKey });
  if (!assertion) throw new Error('passkey_cancelled');
  return post(`${AUTH}/passkeys/login/verify`, {
    challengeToken,
    response: {
      id: assertion.id || bytesToBase64Url(assertion.rawId),
      clientDataJSON: bytesToBase64Url(assertion.response.clientDataJSON),
      authenticatorData: bytesToBase64Url(assertion.response.authenticatorData),
      signature: bytesToBase64Url(assertion.response.signature),
    },
  }, SAME_ORIGIN);
}
