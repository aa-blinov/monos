import { createHash, createPublicKey, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { CloudError } from '../errors.js';

const EXPECTED_FLAGS_UP = 0x01;
// A passkey signs in without the password and without the authenticator app, so the device itself has to
// have checked the person: a finger, a face or a PIN. Touching a found key is not enough.
const EXPECTED_FLAGS_UV = 0x04;
const EXPECTED_FLAGS_AT = 0x40;

const EC2_P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function decodeBase64Url(value, label = 'base64url') {
  if (typeof value !== 'string' || !value || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) {
    throw new CloudError(400, 'invalid_webauthn', `Invalid ${label} encoding`);
  }
  return Buffer.from(value, 'base64url');
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest();
}

function safeEqualBytes(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Minimal strict CBOR decoder for WebAuthn attestationObject and COSE keys.
 */
export function decodeCbor(input, startOffset = 0) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  let offset = startOffset;

  function readUint(additional) {
    if (additional < 24) return additional;
    if (additional === 24) {
      if (offset + 1 > buf.length) throw new Error('Truncated CBOR uint8');
      const v = buf.readUInt8(offset);
      offset += 1;
      return v;
    }
    if (additional === 25) {
      if (offset + 2 > buf.length) throw new Error('Truncated CBOR uint16');
      const v = buf.readUInt16BE(offset);
      offset += 2;
      return v;
    }
    if (additional === 26) {
      if (offset + 4 > buf.length) throw new Error('Truncated CBOR uint32');
      const v = buf.readUInt32BE(offset);
      offset += 4;
      return v;
    }
    if (additional === 27) {
      if (offset + 8 > buf.length) throw new Error('Truncated CBOR uint64');
      const v = buf.readBigUInt64BE(offset);
      offset += 8;
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('CBOR uint64 overflow');
      return Number(v);
    }
    throw new Error(`Unsupported CBOR additional info: ${additional}`);
  }

  function readValue(depth) {
    if (depth > 8) throw new Error('CBOR nesting limit exceeded');
    if (offset >= buf.length) throw new Error('Unexpected end of CBOR');
    const initial = buf.readUInt8(offset);
    offset += 1;
    const major = initial >>> 5;
    const additional = initial & 0x1f;

    if (major === 0) return readUint(additional);
    if (major === 1) return -1 - readUint(additional);
    if (major === 2) {
      const len = readUint(additional);
      if (offset + len > buf.length) throw new Error('Truncated CBOR bytes');
      const bytes = buf.subarray(offset, offset + len);
      offset += len;
      return bytes;
    }
    if (major === 3) {
      const len = readUint(additional);
      if (offset + len > buf.length) throw new Error('Truncated CBOR string');
      const str = buf.subarray(offset, offset + len).toString('utf8');
      offset += len;
      return str;
    }
    if (major === 4) {
      const len = readUint(additional);
      const arr = [];
      for (let i = 0; i < len; i += 1) arr.push(readValue(depth + 1));
      return arr;
    }
    if (major === 5) {
      const len = readUint(additional);
      const map = new Map();
      for (let i = 0; i < len; i += 1) {
        const key = readValue(depth + 1);
        const val = readValue(depth + 1);
        map.set(key, val);
      }
      return map;
    }
    if (major === 7) {
      if (additional === 20) return false;
      if (additional === 21) return true;
      if (additional === 22) return null;
    }
    throw new Error(`Unsupported CBOR major type: ${major}`);
  }

  const value = readValue(0);
  return { value, bytesRead: offset - startOffset, endOffset: offset };
}

function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  if (len <= 0xff) return Buffer.from([0x81, len]);
  return Buffer.from([0x82, (len >>> 8) & 0xff, len & 0xff]);
}

function derWrap(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derInteger(rawBytes) {
  let bytes = Buffer.from(rawBytes);
  while (bytes.length > 1 && bytes[0] === 0 && (bytes[1] & 0x80) === 0) {
    bytes = bytes.subarray(1);
  }
  if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0x00]), bytes]);
  return derWrap(0x02, bytes);
}

/**
 * Convert a COSE public key Map (ES256, RS256, or Ed25519) to DER SPKI base64.
 */
export function coseKeyToSpki(coseMap) {
  if (!(coseMap instanceof Map)) {
    throw new CloudError(400, 'invalid_webauthn', 'COSE public key must be a CBOR map');
  }
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);

  // ES256: EC2 (2), P-256 (-1: 1), alg -7
  if (kty === 2 && alg === -7) {
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) {
      throw new CloudError(400, 'invalid_webauthn', 'Invalid ES256 COSE key');
    }
    const spki = Buffer.concat([EC2_P256_SPKI_PREFIX, x, y]);
    createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return { publicKeySpki: spki.toString('base64'), algorithm: -7 };
  }

  // RS256: RSA (3), alg -257
  if (kty === 3 && alg === -257) {
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 128) {
      throw new CloudError(400, 'invalid_webauthn', 'Invalid RS256 COSE key');
    }
    const rsaPub = derWrap(0x30, Buffer.concat([derInteger(n), derInteger(e)]));
    const algId = Buffer.from('300d06092a864886f70d0101010500', 'hex');
    const bitString = derWrap(0x03, Buffer.concat([Buffer.from([0x00]), rsaPub]));
    const spki = derWrap(0x30, Buffer.concat([algId, bitString]));
    createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return { publicKeySpki: spki.toString('base64'), algorithm: -257 };
  }

  // EdDSA: OKP (1), Ed25519 (-1: 6), alg -8
  if (kty === 1 && alg === -8) {
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    if (crv !== 6 || !Buffer.isBuffer(x) || x.length !== 32) {
      throw new CloudError(400, 'invalid_webauthn', 'Invalid Ed25519 COSE key');
    }
    const spki = Buffer.concat([ED25519_SPKI_PREFIX, x]);
    createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return { publicKeySpki: spki.toString('base64'), algorithm: -8 };
  }

  throw new CloudError(400, 'unsupported_passkey_algorithm', 'Passkey algorithm is not supported');
}

export function deriveRpIdFromOrigins(allowedOrigins = [], requestOrigin = '') {
  const candidates = [];
  if (requestOrigin) candidates.push(requestOrigin);
  for (const origin of allowedOrigins) candidates.push(origin);
  for (const raw of candidates) {
    try {
      const host = new URL(String(raw)).hostname;
      if (host) return host;
    } catch {
      // skip invalid origin
    }
  }
  return 'localhost';
}

function validateClientData({ clientDataJSON, expectedType, expectedChallenge, expectedOrigins }) {
  const clientDataBuf = decodeBase64Url(clientDataJSON, 'clientDataJSON');
  let parsed;
  try {
    parsed = JSON.parse(clientDataBuf.toString('utf8'));
  } catch {
    throw new CloudError(400, 'invalid_webauthn', 'Malformed clientDataJSON');
  }
  if (parsed?.type !== expectedType) {
    throw new CloudError(400, 'invalid_webauthn', 'Unexpected WebAuthn ceremony type');
  }
  if (typeof parsed.challenge !== 'string' || !safeEqualBytes(Buffer.from(parsed.challenge), Buffer.from(expectedChallenge))) {
    throw new CloudError(400, 'invalid_webauthn', 'WebAuthn challenge mismatch');
  }
  const allowed = new Set((expectedOrigins || []).map((o) => String(o).replace(/\/$/, '')));
  const actualOrigin = String(parsed.origin || '').replace(/\/$/, '');
  if (!actualOrigin || !allowed.has(actualOrigin)) {
    throw new CloudError(400, 'invalid_webauthn', 'WebAuthn origin mismatch');
  }
  return { clientDataBuf, clientDataHash: sha256(clientDataBuf), origin: actualOrigin };
}

function parseAuthenticatorData(authData, expectedRpId, requireAttestedData = false) {
  if (!Buffer.isBuffer(authData) || authData.length < 37) {
    throw new CloudError(400, 'invalid_webauthn', 'Authenticator data too short');
  }
  const rpIdHash = authData.subarray(0, 32);
  if (!safeEqualBytes(rpIdHash, sha256(Buffer.from(expectedRpId, 'utf8')))) {
    throw new CloudError(400, 'invalid_webauthn', 'WebAuthn RP ID mismatch');
  }
  const flags = authData.readUInt8(32);
  if ((flags & EXPECTED_FLAGS_UP) === 0) {
    throw new CloudError(400, 'invalid_webauthn', 'User presence flag missing');
  }
  if ((flags & EXPECTED_FLAGS_UV) === 0) {
    throw new CloudError(400, 'passkey_not_verified', 'The device did not verify the user');
  }
  const signCount = authData.readUInt32BE(33);
  if (!requireAttestedData) {
    return { flags, signCount };
  }
  if ((flags & EXPECTED_FLAGS_AT) === 0 || authData.length < 55) {
    throw new CloudError(400, 'invalid_webauthn', 'Attested credential data missing');
  }
  const credIdLen = authData.readUInt16BE(53);
  const credIdStart = 55;
  const credIdEnd = credIdStart + credIdLen;
  if (credIdLen === 0 || credIdEnd >= authData.length) {
    throw new CloudError(400, 'invalid_webauthn', 'Invalid credential ID length');
  }
  const credentialId = authData.subarray(credIdStart, credIdEnd).toString('base64url');
  let coseDecoded;
  try {
    coseDecoded = decodeCbor(authData, credIdEnd);
  } catch {
    throw new CloudError(400, 'invalid_webauthn', 'Malformed COSE public key');
  }
  const { publicKeySpki, algorithm } = coseKeyToSpki(coseDecoded.value);
  return { flags, signCount, credentialId, publicKeySpki, algorithm };
}

export function verifyRegistrationResponse({ response, expectedChallenge, expectedOrigins, expectedRpId }) {
  if (!response || typeof response !== 'object') {
    throw new CloudError(400, 'invalid_webauthn', 'Missing registration response');
  }
  validateClientData({
    clientDataJSON: response.clientDataJSON,
    expectedType: 'webauthn.create',
    expectedChallenge,
    expectedOrigins,
  });
  const attBuf = decodeBase64Url(response.attestationObject, 'attestationObject');
  let attObj;
  try {
    attObj = decodeCbor(attBuf).value;
  } catch {
    throw new CloudError(400, 'invalid_webauthn', 'Malformed attestationObject');
  }
  const authData = attObj instanceof Map ? attObj.get('authData') : null;
  const parsed = parseAuthenticatorData(authData, expectedRpId, true);
  const transports = Array.isArray(response.transports)
    ? response.transports.filter((t) => typeof t === 'string' && t.length <= 32).slice(0, 8)
    : [];
  return {
    credentialId: parsed.credentialId,
    publicKeySpki: parsed.publicKeySpki,
    algorithm: parsed.algorithm,
    signCount: parsed.signCount,
    transports,
  };
}

export function verifyAuthenticationResponse({ response, credential, expectedChallenge, expectedOrigins, expectedRpId }) {
  if (!response || typeof response !== 'object' || !credential) {
    throw new CloudError(400, 'invalid_webauthn', 'Missing authentication response');
  }
  const { clientDataHash } = validateClientData({
    clientDataJSON: response.clientDataJSON,
    expectedType: 'webauthn.get',
    expectedChallenge,
    expectedOrigins,
  });
  const authData = decodeBase64Url(response.authenticatorData, 'authenticatorData');
  const signature = decodeBase64Url(response.signature, 'signature');
  const parsed = parseAuthenticatorData(authData, expectedRpId, false);
  const signedPayload = Buffer.concat([authData, clientDataHash]);
  const publicKey = createPublicKey({
    key: Buffer.from(credential.publicKeySpki, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const digestAlg = credential.algorithm === -8 ? null : 'sha256';
  let ok = false;
  try {
    ok = cryptoVerify(digestAlg, signedPayload, publicKey, signature);
  } catch {
    ok = false;
  }
  if (!ok) {
    throw new CloudError(401, 'invalid_webauthn', 'Passkey signature verification failed');
  }
  const storedCount = Number(credential.signCount || 0);
  if (storedCount > 0 && parsed.signCount <= storedCount) {
    throw new CloudError(401, 'invalid_webauthn', 'Passkey signature counter rollback detected');
  }
  return { newSignCount: parsed.signCount };
}
