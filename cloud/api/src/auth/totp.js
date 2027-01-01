import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

export function base32Encode(buffer) {
  const bytes = Buffer.from(buffer);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(input) {
  const clean = String(input ?? '').toUpperCase().replace(/[\s=-]+/g, '');
  if (!clean) return Buffer.alloc(0);
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret() {
  return base32Encode(randomBytes(20));
}

export function computeTotp(secret, epochMs = Date.now(), stepSeconds = TOTP_STEP_SECONDS, digits = TOTP_DIGITS) {
  const key = base32Decode(secret);
  if (key.length === 0) throw new Error('Empty TOTP secret');
  const counter = BigInt(Math.floor(epochMs / 1000 / stepSeconds));
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(counter, 0);
  const digest = createHmac('sha1', key).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

// The time step the code belongs to, or null. The step is what makes a code one-time: a caller that
// remembers it can refuse the same code a second time inside its window.
export function matchTotpStep(secret, code, epochMs = Date.now(), window = 1) {
  const clean = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean) || typeof secret !== 'string' || !secret.trim()) return null;
  const supplied = Buffer.from(clean, 'utf8');
  let matched = null;
  for (let delta = -window; delta <= window; delta += 1) {
    const candidate = Buffer.from(computeTotp(secret, epochMs + delta * TOTP_STEP_SECONDS * 1000), 'utf8');
    if (candidate.length === supplied.length && timingSafeEqual(candidate, supplied)) {
      matched = Math.floor(epochMs / 1000 / TOTP_STEP_SECONDS) + delta;
    }
  }
  return matched;
}

export function verifyTotp(secret, code, epochMs = Date.now(), window = 1) {
  return matchTotpStep(secret, code, epochMs, window) !== null;
}

export function buildOtpAuthUri({ secret, email, issuer = 'Monos' }) {
  const safeIssuer = encodeURIComponent(String(issuer || 'Monos'));
  const safeLabel = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${safeLabel}?secret=${encodeURIComponent(secret)}&issuer=${safeIssuer}&algorithm=SHA1&digits=6&period=30`;
}

export function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j += 1) {
      raw += RECOVERY_ALPHABET[bytes[j] % RECOVERY_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
