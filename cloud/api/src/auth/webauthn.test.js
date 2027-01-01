import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  coseKeyToSpki,
  deriveRpIdFromOrigins,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from './webauthn.js';

function cborUint(major, num) {
  if (num < 24) return Buffer.from([(major << 5) | num]);
  if (num <= 0xff) return Buffer.from([(major << 5) | 24, num]);
  const b = Buffer.alloc(3);
  b[0] = (major << 5) | 25;
  b.writeUInt16BE(num, 1);
  return b;
}

function cborInt(n) {
  return n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n);
}

function cborBytes(buf) {
  return Buffer.concat([cborUint(2, buf.length), buf]);
}

function cborText(str) {
  const buf = Buffer.from(str, 'utf8');
  return Buffer.concat([cborUint(3, buf.length), buf]);
}

function cborMap(entries) {
  const parts = [cborUint(5, entries.length)];
  for (const [k, v] of entries) parts.push(k, v);
  return Buffer.concat(parts);
}

function makeEs256Fixture(rpId = 'monos.blinov.monster', origin = 'https://monos.blinov.monster') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const coseKey = cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(x)],
    [cborInt(-3), cborBytes(y)],
  ]);
  const credId = Buffer.from('0123456789abcdef', 'hex');
  const rpIdHash = createHash('sha256').update(rpId).digest();
  const flags = Buffer.from([0x45]); // UP + UV + AT
  const signCount = Buffer.alloc(4);
  signCount.writeUInt32BE(1, 0);
  const aaguid = Buffer.alloc(16, 0);
  const credIdLen = Buffer.alloc(2);
  credIdLen.writeUInt16BE(credId.length, 0);
  const authData = Buffer.concat([rpIdHash, flags, signCount, aaguid, credIdLen, credId, coseKey]);
  const attestationObject = cborMap([
    [cborText('fmt'), cborText('none')],
    [cborText('attStmt'), cborMap([])],
    [cborText('authData'), cborBytes(authData)],
  ]);
  return { privateKey, credId, coseKey, attestationObject, rpIdHash, origin, rpId };
}

test('verifies ES256 WebAuthn registration and authentication responses strictly', () => {
  const fx = makeEs256Fixture();
  assert.equal(deriveRpIdFromOrigins(['https://monos.blinov.monster']), 'monos.blinov.monster');

  const regChallenge = 'reg-challenge-abc';
  const regClientData = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: regChallenge,
    origin: fx.origin,
  })).toString('base64url');

  const reg = verifyRegistrationResponse({
    response: {
      clientDataJSON: regClientData,
      attestationObject: fx.attestationObject.toString('base64url'),
      transports: ['internal'],
    },
    expectedChallenge: regChallenge,
    expectedOrigins: [fx.origin],
    expectedRpId: fx.rpId,
  });

  assert.equal(reg.credentialId, fx.credId.toString('base64url'));
  assert.equal(reg.algorithm, -7);
  assert.equal(reg.signCount, 1);

  const authChallenge = 'auth-challenge-xyz';
  const authClientBuf = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge: authChallenge,
    origin: fx.origin,
  }));
  const authCount = Buffer.alloc(4);
  authCount.writeUInt32BE(2, 0);
  const authenticatorData = Buffer.concat([fx.rpIdHash, Buffer.from([0x05]), authCount]);
  const sig = sign('sha256', Buffer.concat([authenticatorData, createHash('sha256').update(authClientBuf).digest()]), fx.privateKey);

  const auth = verifyAuthenticationResponse({
    response: {
      clientDataJSON: authClientBuf.toString('base64url'),
      authenticatorData: authenticatorData.toString('base64url'),
      signature: sig.toString('base64url'),
    },
    credential: reg,
    expectedChallenge: authChallenge,
    expectedOrigins: [fx.origin],
    expectedRpId: fx.rpId,
  });
  assert.equal(auth.newSignCount, 2);

  // A key that was only touched, with no finger, face or PIN, does not open the account
  const touched = Buffer.concat([fx.rpIdHash, Buffer.from([0x01]), authCount]);
  assert.throws(() => verifyAuthenticationResponse({
    response: {
      clientDataJSON: authClientBuf.toString('base64url'),
      authenticatorData: touched.toString('base64url'),
      signature: sign('sha256', Buffer.concat([touched, createHash('sha256').update(authClientBuf).digest()]), fx.privateKey).toString('base64url'),
    },
    credential: reg,
    expectedChallenge: authChallenge,
    expectedOrigins: [fx.origin],
    expectedRpId: fx.rpId,
  }), { code: 'passkey_not_verified' });

  // Reject replayed signCount
  assert.throws(() => verifyAuthenticationResponse({
    response: {
      clientDataJSON: authClientBuf.toString('base64url'),
      authenticatorData: authenticatorData.toString('base64url'),
      signature: sig.toString('base64url'),
    },
    credential: { ...reg, signCount: 5 },
    expectedChallenge: authChallenge,
    expectedOrigins: [fx.origin],
    expectedRpId: fx.rpId,
  }), /rollback/);

  // Reject bad origin
  assert.throws(() => verifyRegistrationResponse({
    response: { clientDataJSON: regClientData, attestationObject: fx.attestationObject.toString('base64url') },
    expectedChallenge: regChallenge,
    expectedOrigins: ['https://evil.example'],
    expectedRpId: fx.rpId,
  }), /origin/);
});

test('coseKeyToSpki converts Ed25519 keys cleanly', () => {
  const { publicKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x, 'base64url');
  const map = new Map([[1, 1], [3, -8], [-1, 6], [-2, x]]);
  const out = coseKeyToSpki(map);
  assert.equal(out.algorithm, -8);
  assert.ok(out.publicKeySpki.length > 20);
});
