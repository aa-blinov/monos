import crypto from 'node:crypto';

// Zero-dependency Web Push (RFC 8292 VAPID ES256 + RFC 8291 aes128gcm)
// implemented purely with node:crypto.

function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(String(str || ''), 'base64url');
}

/**
 * Generates a fresh P-256 VAPID key pair.
 * publicKey is uncompressed 65-byte EC point in base64url (ready for applicationServerKey).
 * privateKeyJwk is serialized JSON JWK.
 */
export function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    base64UrlDecode(pubJwk.x),
    base64UrlDecode(pubJwk.y),
  ]);
  return {
    publicKey: base64UrlEncode(rawPub),
    privateKeyJwk: privJwk,
  };
}

/**
 * Builds RFC 8292 `Authorization: vapid t=<jwt>, k=<publicKey>` header.
 */
export function buildVapidAuthHeader({ endpoint, subject = 'mailto:admin@monos.local', publicKey, privateKeyJwk, exp }) {
  const aud = new URL(endpoint).origin;
  const headerB64 = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payloadB64 = base64UrlEncode(JSON.stringify({ aud, exp, sub: subject }));
  const unsigned = `${headerB64}.${payloadB64}`;
  const key = crypto.createPrivateKey({ key: privateKeyJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(unsigned, 'utf8'), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${base64UrlEncode(sig)}, k=${publicKey}`;
}

function hkdfExtract(salt, ikm) {
  return crypto.createHmac('sha256', salt).update(ikm).digest();
}

function hkdfExpand(prk, info, length) {
  const out = [];
  let prev = Buffer.alloc(0);
  let counter = 1;
  while (Buffer.concat(out).length < length) {
    const chunk = crypto.createHmac('sha256', prk).update(prev).update(info).update(Buffer.from([counter])).digest();
    out.push(chunk);
    prev = chunk;
    counter += 1;
  }
  return Buffer.concat(out).subarray(0, length);
}

/**
 * Encrypts a UTF-8 JSON payload per RFC 8291 (`aes128gcm` content encoding).
 */
const MAX_SINGLE_RECORD_PAYLOAD_BYTES = 3993;

function isPrivateOrBlockedHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((o) => o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80') || host.startsWith('::ffff:')) {
      return true;
    }
    return false;
  }
  return false;
}

export function isValidPushEndpoint(rawEndpoint) {
  try {
    const u = new URL(String(rawEndpoint || ''));
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (isPrivateOrBlockedHost(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function encryptWebPushPayload({ payload, p256dh, auth }) {
  const uaPublicBytes = base64UrlDecode(p256dh);
  const authSecret = base64UrlDecode(auth);
  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Invalid subscription p256dh public key');
  }
  if (authSecret.length < 16) {
    throw new Error('Invalid subscription auth secret');
  }

  const local = crypto.createECDH('prime256v1');
  local.generateKeys();
  const asPublic = local.getPublicKey();
  const ecdhSecret = local.computeSecret(uaPublicBytes);

  const salt = crypto.randomBytes(16);
  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    uaPublicBytes,
    asPublic,
  ]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16);
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12);

  const rawPayload = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  if (rawPayload.length > MAX_SINGLE_RECORD_PAYLOAD_BYTES) {
    throw new Error('push_payload_too_large');
  }
  const plaintext = Buffer.concat([
    rawPayload,
    Buffer.from([0x02]), // single-record delimiter
  ]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([
    salt,
    rs,
    Buffer.from([asPublic.length]),
    asPublic,
  ]);
  return Buffer.concat([header, encrypted]);
}

/**
 * Sends a single encrypted Web Push message. Returns `{ ok, status, gone }`.
 */
export async function sendWebPush({
  subscription,
  payload,
  vapid,
  ttl = 86400,
  nowMs = Date.now(),
  fetchImpl = globalThis.fetch,
}) {
  const endpoint = String(subscription?.endpoint || '');
  if (!isValidPushEndpoint(endpoint)) {
    return { ok: false, status: 400, gone: true };
  }
  const body = encryptWebPushPayload({
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    p256dh: subscription.p256dh,
    auth: subscription.auth,
  });
  const exp = Math.floor(nowMs / 1000) + 12 * 3600;
  const authHeader = buildVapidAuthHeader({
    endpoint,
    subject: vapid.subject || 'mailto:admin@monos.local',
    publicKey: vapid.publicKey,
    privateKeyJwk: vapid.privateKeyJwk,
    exp,
  });

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'normal',
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  return {
    ok: res.ok,
    status: res.status,
    gone: res.status === 404 || res.status === 410,
  };
}
