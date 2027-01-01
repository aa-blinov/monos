import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  computeTotp,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  verifyTotp,
} from './totp.js';

test('base32 round-trips binary data and RFC 6238 test vector matches SHA1 TOTP', () => {
  const raw = Buffer.from('12345678901234567890', 'ascii');
  const encoded = base32Encode(raw);
  assert.equal(encoded, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(encoded), raw);
  // RFC 6238 test vector at t=59s (6 digits = 287082)
  assert.equal(computeTotp(encoded, 59_000), '287082');
  assert.equal(verifyTotp(encoded, '287082', 59_000), true);
  assert.equal(verifyTotp(encoded, '287082', 89_000, 1), true);
  assert.equal(verifyTotp(encoded, '000000', 59_000, 1), false);
});

test('generates secrets, otpauth URI, and recovery codes', () => {
  const secret = generateTotpSecret();
  assert.ok(secret.length >= 32);
  const uri = buildOtpAuthUri({ secret, email: 'u@example.com', issuer: 'Monos' });
  assert.match(uri, /^otpauth:\/\/totp\/Monos%3Au%40example\.com\?secret=/);
  const codes = generateRecoveryCodes(8);
  assert.equal(codes.length, 8);
  for (const c of codes) assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(normalizeRecoveryCode('abcd-2345'), 'ABCD2345');
});
