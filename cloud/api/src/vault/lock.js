import crypto from 'node:crypto';
import { CloudError } from '../errors.js';

// Exact byte-compatible port of webui/backend/note-lock.js without importing
// process-global Local config. Sealed notes stay portable between Local and Cloud.
const ALGORITHM = 'aes-256-gcm';
const KDF = { N: 2 ** 15, r: 8, p: 1 };
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const MAX_KDF = { r: 16, p: 4, work: 2 ** 19 };
const BEGIN = '-----BEGIN MONOS LOCKED NOTE-----';
const END = '-----END MONOS LOCKED NOTE-----';
const E2EE_BEGIN = '-----BEGIN MONOS E2EE NOTE-----';
const E2EE_END = '-----END MONOS E2EE NOTE-----';

function frontmatterOf(text) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const first = match && match[1].split(/\r?\n/).find((line) => line.trim() !== '');
  const yaml = match && (first === undefined || /^#/.test(first) || /^[^\s:][^:]*:(\s|$)/.test(first) || /^-(\s|$)/.test(first));
  return yaml ? match[1] : null;
}

export function isClientE2eeNote(text) {
  const raw = String(text ?? '');
  const frontmatter = frontmatterOf(raw);
  return Boolean(frontmatter && /^monos-e2ee:\s*v1\s*$/m.test(frontmatter) && raw.includes(E2EE_BEGIN) && raw.includes(E2EE_END));
}

export function isLockedNote(text) {
  const raw = String(text ?? '');
  if (isClientE2eeNote(raw)) return true;
  const frontmatter = frontmatterOf(raw);
  return Boolean(frontmatter && /^monos-locked:\s*true\s*$/m.test(frontmatter) && raw.includes(BEGIN) && raw.includes(END));
}

function deriveKey(passphrase, salt, params) {
  try {
    return crypto.scryptSync(String(passphrase ?? ''), salt, 32, {
      N: params.N,
      r: params.r,
      p: params.p,
      maxmem: SCRYPT_MAXMEM,
    });
  } catch {
    throw new CloudError(400, 'lock_damaged', 'The locked note is damaged');
  }
}

function sealed(plaintext, session) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, session.key, iv);
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const envelope = {
    v: 1,
    kdf: 'scrypt',
    N: session.params.N,
    r: session.params.r,
    p: session.params.p,
    salt: session.salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
  const lines = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64').match(/.{1,76}/g) || [''];
  return `---\nmonos-locked: true\n---\n\n${BEGIN}\n${lines.join('\n')}\n${END}\n`;
}

function parseEnvelope(text) {
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    throw new CloudError(400, 'lock_damaged', 'The locked note is damaged');
  }
  let envelope;
  try {
    envelope = JSON.parse(Buffer.from(text.slice(start + BEGIN.length, end).replace(/\s+/g, ''), 'base64').toString('utf8'));
  } catch {
    throw new CloudError(400, 'lock_damaged', 'The locked note is damaged');
  }
  const validParams = envelope && Number.isInteger(envelope.N) && envelope.N >= 2 && envelope.N <= 2 ** 20
    && (envelope.N & (envelope.N - 1)) === 0
    && Number.isInteger(envelope.r) && envelope.r >= 1 && envelope.r <= MAX_KDF.r
    && Number.isInteger(envelope.p) && envelope.p >= 1 && envelope.p <= MAX_KDF.p
    && envelope.N * envelope.r * envelope.p <= MAX_KDF.work;
  if (!envelope || envelope.v !== 1 || envelope.kdf !== 'scrypt' || !validParams) {
    throw new CloudError(400, 'lock_format', 'Unsupported lock format');
  }
  const hasStrings = typeof envelope.salt === 'string' && envelope.salt.length > 0
    && typeof envelope.iv === 'string' && envelope.iv.length > 0
    && typeof envelope.tag === 'string' && envelope.tag.length > 0
    && typeof envelope.data === 'string' && envelope.data.length > 0;
  if (!hasStrings) {
    throw new CloudError(400, 'lock_damaged', 'The locked note is damaged');
  }
  const ivLen = Buffer.from(envelope.iv, 'base64').length;
  const tagLen = Buffer.from(envelope.tag, 'base64').length;
  if (ivLen !== 12 || tagLen !== 16) {
    throw new CloudError(400, 'lock_damaged', 'The locked note is damaged');
  }
  return envelope;
}

function decrypt(envelope, key) {
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new CloudError(403, 'wrong_passphrase', 'The passphrase is wrong');
  }
}

export function lockContent(plaintext, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new CloudError(400, 'invalid_passphrase', 'Enter a passphrase');
  }
  const salt = crypto.randomBytes(16);
  const session = { salt, params: { ...KDF }, key: deriveKey(passphrase, salt, KDF) };
  return { text: sealed(plaintext, session), session };
}

export function unlockContent(lockedText, passphrase) {
  const envelope = parseEnvelope(String(lockedText));
  const salt = Buffer.from(envelope.salt, 'base64');
  const params = { N: envelope.N, r: envelope.r, p: envelope.p };
  const key = deriveKey(passphrase, salt, params);
  return { plaintext: decrypt(envelope, key), session: { salt, params, key } };
}

export function readWithSession(lockedText, session) {
  return decrypt(parseEnvelope(String(lockedText)), session.key);
}

export function sealWithSession(plaintext, session) {
  return sealed(plaintext, session);
}
