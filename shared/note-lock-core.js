import crypto from 'node:crypto';

export const LOCK_ALGORITHM = 'aes-256-gcm';
export const LOCK_KDF = { N: 2 ** 15, r: 8, p: 1 };
export const LOCK_SCRYPT_MAXMEM = 64 * 1024 * 1024;
export const LOCK_MAX_KDF = { r: 16, p: 4, work: 2 ** 19 };
export const LOCK_BEGIN = '-----BEGIN MONOS LOCKED NOTE-----';
export const LOCK_END = '-----END MONOS LOCKED NOTE-----';
export const E2EE_BEGIN = '-----BEGIN MONOS E2EE NOTE-----';
export const E2EE_END = '-----END MONOS E2EE NOTE-----';

const DAMAGED_MSG = 'The locked note is damaged';

export function frontmatterOf(text) {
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

export function isLockedNoteCore(text, { includeE2ee = false } = {}) {
  const raw = String(text ?? '');
  if (includeE2ee && isClientE2eeNote(raw)) return true;
  const frontmatter = frontmatterOf(raw);
  return Boolean(frontmatter && /^monos-locked:\s*true\s*$/m.test(frontmatter) && raw.includes(LOCK_BEGIN) && raw.includes(LOCK_END));
}

function defaultMakeError(status, code, detail) {
  const err = new Error(detail);
  err.status = status;
  err.code = code;
  return err;
}

export function createLockCodec({ makeError = defaultMakeError } = {}) {
  function deriveKey(passphrase, salt, params) {
    try {
      return crypto.scryptSync(String(passphrase ?? ''), salt, 32, {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: LOCK_SCRYPT_MAXMEM,
      });
    } catch {
      throw makeError(400, 'lock_damaged', DAMAGED_MSG);
    }
  }

  function sealed(plaintext, session) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(LOCK_ALGORITHM, session.key, iv);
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
    return `---\nmonos-locked: true\n---\n\n${LOCK_BEGIN}\n${lines.join('\n')}\n${LOCK_END}\n`;
  }

  function parseEnvelope(text) {
    const start = text.indexOf(LOCK_BEGIN);
    const end = text.indexOf(LOCK_END);
    if (start === -1 || end === -1 || end < start) {
      throw makeError(400, 'lock_damaged', DAMAGED_MSG);
    }
    let envelope;
    try {
      envelope = JSON.parse(Buffer.from(text.slice(start + LOCK_BEGIN.length, end).replace(/\s+/g, ''), 'base64').toString('utf8'));
    } catch {
      throw makeError(400, 'lock_damaged', DAMAGED_MSG);
    }
    const validParams = envelope && Number.isInteger(envelope.N) && envelope.N >= 2 && envelope.N <= 2 ** 20
      && (envelope.N & (envelope.N - 1)) === 0
      && Number.isInteger(envelope.r) && envelope.r >= 1 && envelope.r <= LOCK_MAX_KDF.r
      && Number.isInteger(envelope.p) && envelope.p >= 1 && envelope.p <= LOCK_MAX_KDF.p
      && envelope.N * envelope.r * envelope.p <= LOCK_MAX_KDF.work;
    if (!envelope || envelope.v !== 1 || envelope.kdf !== 'scrypt' || !validParams) {
      throw makeError(400, 'lock_format', 'Unsupported lock format');
    }
    const hasStrings = typeof envelope.salt === 'string' && envelope.salt.length > 0
      && typeof envelope.iv === 'string' && envelope.iv.length > 0
      && typeof envelope.tag === 'string' && envelope.tag.length > 0
      && typeof envelope.data === 'string' && envelope.data.length > 0;
    if (!hasStrings) {
      throw makeError(400, 'lock_damaged', DAMAGED_MSG);
    }
    const ivLen = Buffer.from(envelope.iv, 'base64').length;
    const tagLen = Buffer.from(envelope.tag, 'base64').length;
    if (ivLen !== 12 || tagLen !== 16) {
      throw makeError(400, 'lock_damaged', DAMAGED_MSG);
    }
    return envelope;
  }

  function decrypt(envelope, key) {
    try {
      const decipher = crypto.createDecipheriv(LOCK_ALGORITHM, key, Buffer.from(envelope.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      throw makeError(403, 'wrong_passphrase', 'The passphrase is wrong');
    }
  }

  return {
    lockContent(plaintext, passphrase) {
      if (typeof passphrase !== 'string' || passphrase.length === 0) {
        throw makeError(400, 'invalid_passphrase', 'Enter a passphrase');
      }
      const salt = crypto.randomBytes(16);
      const session = { salt, params: { ...LOCK_KDF }, key: deriveKey(passphrase, salt, LOCK_KDF) };
      return { text: sealed(plaintext, session), session };
    },
    unlockContent(lockedText, passphrase) {
      const envelope = parseEnvelope(String(lockedText));
      const salt = Buffer.from(envelope.salt, 'base64');
      const params = { N: envelope.N, r: envelope.r, p: envelope.p };
      const key = deriveKey(passphrase, salt, params);
      return { plaintext: decrypt(envelope, key), session: { salt, params, key } };
    },
    readWithSession(lockedText, session) {
      return decrypt(parseEnvelope(String(lockedText)), session.key);
    },
    sealWithSession(plaintext, session) {
      return sealed(plaintext, session);
    },
  };
}
