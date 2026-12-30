import { writable } from 'svelte/store';

// Zero-knowledge client-side E2EE for Monos Cloud notes using pure Web Crypto:
//   - PBKDF2-SHA256 (310,000 iterations) -> AES-256-GCM 256-bit CryptoKey
//   - Envelope format: `monos-locked: true` + `monos-e2ee: v1` + armored base64 JSON
//   - Master key stays strictly in volatile JS memory and is wiped on logout / 401.

export const E2EE_BEGIN = '-----BEGIN MONOS E2EE NOTE-----';
export const E2EE_END = '-----END MONOS E2EE NOTE-----';
const PBKDF2_ITERATIONS = 310_000;

let activeMasterKey = null; // { passphrase: string, fingerprint: string }

export const e2eeSession = writable({
  unlocked: false,
  autoEncrypt: false,
  fingerprint: '',
});

function bytesToBase64(bytes) {
  let bin = '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) bin += String.fromCharCode(view[i]);
  return globalThis.btoa(bin);
}

function base64ToBytes(b64) {
  const bin = globalThis.atob(String(b64 || '').replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function isClientE2eeNote(text) {
  const raw = String(text ?? '');
  return /^---[\s\S]*?monos-e2ee:\s*v1[\s\S]*?---/m.test(raw)
    && raw.includes(E2EE_BEGIN)
    && raw.includes(E2EE_END);
}

export async function deriveE2eeKey(passphrase, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const enc = new TextEncoder();
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(String(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptE2eeNote(plaintext, passphrase) {
  if (!passphrase) throw new Error('passphrase_required');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveE2eeKey(passphrase, salt, PBKDF2_ITERATIONS);
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(String(plaintext ?? '')),
  );
  const envelope = {
    v: 1,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(ct),
  };
  const b64 = bytesToBase64(new TextEncoder().encode(JSON.stringify(envelope)));
  const wrapped = (b64.match(/.{1,76}/g) || ['']).join('\n');
  return `---\nmonos-locked: true\nmonos-e2ee: v1\n---\n\n${E2EE_BEGIN}\n${wrapped}\n${E2EE_END}\n`;
}

export async function decryptE2eeNote(sealedText, passphrase) {
  const raw = String(sealedText ?? '');
  const start = raw.indexOf(E2EE_BEGIN);
  const end = raw.indexOf(E2EE_END);
  if (start === -1 || end === -1 || end < start) {
    const err = new Error('lock_damaged');
    err.code = 'lock_damaged';
    throw err;
  }
  let envelope;
  try {
    const inner = raw.slice(start + E2EE_BEGIN.length, end).replace(/\s+/g, '');
    envelope = JSON.parse(new TextDecoder().decode(base64ToBytes(inner)));
  } catch {
    const err = new Error('lock_damaged');
    err.code = 'lock_damaged';
    throw err;
  }
  if (!envelope || envelope.v !== 1 || !envelope.salt || !envelope.iv || !envelope.ct) {
    const err = new Error('lock_damaged');
    err.code = 'lock_damaged';
    throw err;
  }
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ct = base64ToBytes(envelope.ct);
  const key = await deriveE2eeKey(passphrase, salt, Number(envelope.iter) || PBKDF2_ITERATIONS);
  try {
    const plain = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return new TextDecoder().decode(plain);
  } catch {
    const err = new Error('wrong_passphrase');
    err.code = 'wrong_passphrase';
    throw err;
  }
}

async function fingerprintOf(passphrase) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(passphrase)));
  return [...new Uint8Array(digest)].slice(0, 4).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function unlockE2eeSession(passphrase, { autoEncrypt = false } = {}) {
  const clean = String(passphrase || '');
  if (!clean) throw new Error('passphrase_required');
  const fingerprint = await fingerprintOf(clean);
  activeMasterKey = { passphrase: clean, fingerprint };
  e2eeSession.set({ unlocked: true, autoEncrypt: Boolean(autoEncrypt), fingerprint });
  return { unlocked: true, fingerprint };
}

export function setE2eeAutoEncrypt(enabled) {
  e2eeSession.update((state) => ({ ...state, autoEncrypt: Boolean(enabled) && Boolean(activeMasterKey) }));
}

export function getActiveE2eePassphrase() {
  return activeMasterKey?.passphrase || null;
}

export function lockE2eeSession() {
  activeMasterKey = null;
  e2eeSession.set({ unlocked: false, autoEncrypt: false, fingerprint: '' });
}
