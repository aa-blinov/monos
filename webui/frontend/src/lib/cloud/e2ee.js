import { writable } from 'svelte/store';

// Zero-knowledge client-side E2EE for Monos Cloud notes using pure Web Crypto:
//   - PBKDF2-SHA256 (310,000 iterations) -> AES-256-GCM 256-bit CryptoKey
//   - Envelope format: `monos-locked: true` + `monos-e2ee: v1` + armored base64 JSON
//   - Master key stays strictly in volatile JS memory and is wiped on logout / 401.

export const E2EE_BEGIN = '-----BEGIN MONOS E2EE NOTE-----';
export const E2EE_END = '-----END MONOS E2EE NOTE-----';
const PBKDF2_ITERATIONS = 310_000;
const MIN_PBKDF2_ITERATIONS = 10_000;
const MAX_PBKDF2_ITERATIONS = 2_000_000;
const FM_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

let activeMasterKey = null; // { passphrase: string, fingerprint: string }
let decryptedBlobUrls = new Set();

export const e2eeSession = writable({
  unlocked: false,
  autoEncrypt: false,
  fingerprint: '',
});

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRecoveryKey() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
  let raw = '';
  for (let i = 0; i < bytes.length; i += 1) {
    raw += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return (raw.match(/.{1,4}/g) || [raw]).join('-');
}

function normalizeSecret(secret) {
  return String(secret || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function wrapDataKey(masterKeyBytes, secret) {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const kek = await deriveE2eeKey(secret, salt, PBKDF2_ITERATIONS);
  const ct = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, kek, masterKeyBytes);
  return {
    v: 1,
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(ct),
  };
}

async function unwrapDataKey(wrapped, secret) {
  const iter = Number(wrapped?.iter || PBKDF2_ITERATIONS);
  const salt = base64ToBytes(wrapped.salt);
  const iv = base64ToBytes(wrapped.iv);
  const ct = base64ToBytes(wrapped.ct);
  const kek = await deriveE2eeKey(secret, salt, iter);
  try {
    return new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, kek, ct));
  } catch {
    const err = new Error('wrong_passphrase');
    err.code = 'wrong_passphrase';
    throw err;
  }
}

// The master secret never changes once notes are sealed with it: a new passphrase or a new
// recovery key only re-wraps it, so no note or attachment has to be rewritten.
export async function createE2eeKeyring(masterSecret, recoveryHint = '', passphrase = masterSecret) {
  if (!masterSecret || !passphrase) throw new Error('passphrase_required');
  const recoveryKey = generateRecoveryKey();
  const dataKeyBytes = new TextEncoder().encode(String(masterSecret));
  const wrappedByPassphrase = await wrapDataKey(dataKeyBytes, passphrase);
  const wrappedByRecovery = await wrapDataKey(dataKeyBytes, normalizeSecret(recoveryKey));
  return {
    recoveryKey,
    keyring: {
      version: 1,
      wrappedByPassphrase,
      wrappedByRecovery,
      recoveryHint: String(recoveryHint || '').slice(0, 120),
    },
  };
}

// The first use of encryption. The secret is random and never typed, so once the passphrase is changed
// the old one opens nothing. Notes sealed before keyrings existed have the passphrase itself as the secret.
export async function startE2eeKeyring(passphrase) {
  const secret = generateRecoveryKey();
  return { ...await createE2eeKeyring(secret, '', passphrase), secret };
}

export async function unlockE2eeWithKeyring(keyring, passphrase) {
  const dataKeyBytes = await unwrapDataKey(keyring.wrappedByPassphrase, passphrase);
  return new TextDecoder().decode(dataKeyBytes);
}

export async function recoverE2eeWithRecoveryKey(keyring, recoveryKey, newPassphrase) {
  if (!newPassphrase) throw new Error('passphrase_required');
  const dataKeyBytes = await unwrapDataKey(keyring.wrappedByRecovery, normalizeSecret(recoveryKey));
  const wrappedByPassphrase = await wrapDataKey(dataKeyBytes, newPassphrase);
  return {
    secret: new TextDecoder().decode(dataKeyBytes),
    keyring: {
      ...keyring,
      wrappedByPassphrase,
    },
  };
}

// A new recovery key for a keyring whose passphrase stays as it is. The passphrase is proven
// against the keyring first: the session holds only the master secret, which may be a different text.
export async function renewE2eeRecoveryKey(keyring, passphrase) {
  const secret = await unlockE2eeWithKeyring(keyring, passphrase);
  const created = await createE2eeKeyring(secret, keyring.recoveryHint || '', passphrase);
  return { ...created, secret };
}

// Changes the passphrase around the active master secret. The recovery key keeps working,
// because it wraps the same secret; without a keyring yet, one is created with a fresh recovery key.
export async function rotateE2eePassphrase(keyring, masterSecret, newPassphrase) {
  if (!masterSecret || !newPassphrase) throw new Error('passphrase_required');
  if (!keyring) return createE2eeKeyring(masterSecret, '', newPassphrase);
  const wrappedByPassphrase = await wrapDataKey(new TextEncoder().encode(String(masterSecret)), newPassphrase);
  return { recoveryKey: '', keyring: { ...keyring, wrappedByPassphrase } };
}

// What the person typed → the master secret. A failed keyring request is an error, never
// "there is no keyring": guessing there would seal new notes with the wrong key.
// With a ciphertext at hand the typed text may also be the secret itself; decryption proves it.
export async function resolveE2eeSecret({ adapter, passphrase, ciphertext = '' }) {
  let keyring = null;
  let failure = null;
  try {
    keyring = (await adapter.cloudGet('/api/cloud/e2ee/keyring'))?.keyring || null;
    if (!keyring && !ciphertext) return passphrase;
    if (keyring) {
      const secret = await unlockE2eeWithKeyring(keyring, passphrase);
      if (!ciphertext) return secret;
      await decryptE2eeNote(ciphertext, secret);
      return secret;
    }
  } catch (err) {
    failure = err;
  }
  if (!ciphertext) throw failure;
  await decryptE2eeNote(ciphertext, passphrase).catch((err) => { throw failure || err; });
  return passphrase;
}

export function isE2eeAttachmentPath(filePath) {
  return String(filePath || '').toLowerCase().endsWith('.e2ee');
}

export async function encryptE2eeAttachment(bytes, passphrase, { mime = 'application/octet-stream', name = 'file' } = {}) {
  if (!passphrase) throw new Error('passphrase_required');
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveE2eeKey(passphrase, salt, PBKDF2_ITERATIONS);
  const headerJson = new TextEncoder().encode(JSON.stringify({ v: 1, iter: PBKDF2_ITERATIONS, mime, name }));
  const payload = new Uint8Array(raw.length);
  payload.set(raw);
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload));
  const total = new Uint8Array(4 + headerJson.length + 16 + 12 + ct.length);
  const view = new DataView(total.buffer);
  view.setUint32(0, headerJson.length, false);
  let off = 4;
  total.set(headerJson, off); off += headerJson.length;
  total.set(salt, off); off += 16;
  total.set(iv, off); off += 12;
  total.set(ct, off);
  return total;
}

export async function decryptE2eeAttachment(buffer, passphrase) {
  if (!passphrase) throw new Error('passphrase_required');
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 32) throw new Error('lock_damaged');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(0, false);
  if (headerLen <= 0 || headerLen > 4096 || 4 + headerLen + 28 >= bytes.length) throw new Error('lock_damaged');
  let header;
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen)));
  } catch {
    throw new Error('lock_damaged');
  }
  const saltStart = 4 + headerLen;
  const ivStart = saltStart + 16;
  const ctStart = ivStart + 12;
  const key = await deriveE2eeKey(passphrase, bytes.subarray(saltStart, ivStart), Number(header.iter || PBKDF2_ITERATIONS));
  const plain = new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(ivStart, ctStart) }, key, bytes.subarray(ctStart)));
  return {
    bytes: plain,
    mime: header.mime || 'application/octet-stream',
    name: header.name || 'file',
  };
}

const INLINE_MIME_RE = /^(?:image\/(?!svg)|audio\/|video\/|application\/pdf$)/i;

// The name without the encryption suffix: what the file is, and what it is saved as.
export function plainAttachmentName(name) {
  return String(name || '').replace(/\.e2ee$/i, '');
}

/**
 * Addresses for encrypted attachments. `resolve(url)` answers the decrypted blob address, or '' while
 * there is none yet, and calls `onReady` once it is. The answers live as long as the key that made them:
 * locking revokes the blobs, so the map goes with them.
 */
export function createE2eeAttachmentResolver({ onReady = () => {}, fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  const urls = new Map();
  const pending = new Set();
  let fingerprint = '';
  const stop = e2eeSession.subscribe((state) => {
    if (state.fingerprint === fingerprint) return;
    fingerprint = state.fingerprint;
    urls.clear();
    pending.clear();
    onReady();
  });
  async function load(url, pass, startedWith) {
    try {
      const res = await fetchImpl(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('att_fetch_failed');
      const { bytes, mime } = await decryptE2eeAttachment(new Uint8Array(await res.arrayBuffer()), pass);
      if (startedWith !== fingerprint) return;
      // A blob address runs in the app's own origin, so a page or a script inside a note stays a download.
      const type = INLINE_MIME_RE.test(mime) ? mime : 'application/octet-stream';
      urls.set(url, registerDecryptedBlobUrl(globalThis.URL.createObjectURL(new Blob([bytes], { type }))));
      onReady();
    } catch {
      // Not this key, or no network: the next paint may try again.
    } finally {
      if (startedWith === fingerprint) pending.delete(url);
    }
  }
  return {
    resolve(url) {
      if (urls.has(url)) return urls.get(url);
      const pass = getActiveE2eePassphrase();
      if (pass && !pending.has(url)) {
        pending.add(url);
        void load(url, pass, fingerprint);
      }
      return '';
    },
    destroy: stop,
  };
}

export function registerDecryptedBlobUrl(url) {
  if (url) decryptedBlobUrls.add(url);
  return url;
}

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
  const fm = FM_RE.exec(raw);
  return Boolean(fm && /^monos-e2ee:\s*v1\s*$/m.test(fm[1]) && raw.includes(E2EE_BEGIN) && raw.includes(E2EE_END));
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
  if (!passphrase) {
    const err = new Error('passphrase_required');
    err.code = 'passphrase_required';
    throw err;
  }
  const raw = String(sealedText ?? '');
  const start = raw.indexOf(E2EE_BEGIN);
  const end = raw.indexOf(E2EE_END);
  if (start === -1 || end === -1 || end < start) {
    const err = new Error('lock_damaged');
    err.code = 'lock_damaged';
    throw err;
  }
  let salt;
  let iv;
  let ct;
  let iter;
  try {
    const inner = raw.slice(start + E2EE_BEGIN.length, end).replace(/\s+/g, '');
    const envelope = JSON.parse(new TextDecoder().decode(base64ToBytes(inner)));
    if (!envelope || envelope.v !== 1 || typeof envelope.salt !== 'string' || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') {
      throw new Error('bad_envelope');
    }
    iter = envelope.iter === undefined ? PBKDF2_ITERATIONS : Number(envelope.iter);
    if (!Number.isInteger(iter) || iter < MIN_PBKDF2_ITERATIONS || iter > MAX_PBKDF2_ITERATIONS) {
      throw new Error('bad_iter');
    }
    salt = base64ToBytes(envelope.salt);
    iv = base64ToBytes(envelope.iv);
    ct = base64ToBytes(envelope.ct);
    if (salt.length < 8 || iv.length !== 12 || ct.length === 0) {
      throw new Error('bad_lengths');
    }
  } catch {
    const err = new Error('lock_damaged');
    err.code = 'lock_damaged';
    throw err;
  }
  const key = await deriveE2eeKey(passphrase, salt, iter);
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
  for (const url of decryptedBlobUrls) {
    try { globalThis.URL?.revokeObjectURL?.(url); } catch { /* ignore */ }
  }
  decryptedBlobUrls = new Set();
  e2eeSession.set({ unlocked: false, autoEncrypt: false, fingerprint: '' });
}
