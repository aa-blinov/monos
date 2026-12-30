import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptE2eeNote,
  encryptE2eeNote,
  getActiveE2eePassphrase,
  isClientE2eeNote,
  lockE2eeSession,
  unlockE2eeSession,
} from './e2ee.js';

test('client-side E2EE encrypts/decrypts round-trip, rejects wrong passphrase, and wipes memory on lock', async () => {
  const plain = '# Secret\n\nZero knowledge text 🔒';
  const sealed = await encryptE2eeNote(plain, 'master-pass-123');
  assert.equal(isClientE2eeNote(sealed), true);
  assert.equal(sealed.includes('Zero knowledge'), false);

  const restored = await decryptE2eeNote(sealed, 'master-pass-123');
  assert.equal(restored, plain);

  await assert.rejects(() => decryptE2eeNote(sealed, 'wrong-pass'), (err) => err.code === 'wrong_passphrase');

  await unlockE2eeSession('master-pass-123', { autoEncrypt: true });
  assert.equal(getActiveE2eePassphrase(), 'master-pass-123');
  lockE2eeSession();
  assert.equal(getActiveE2eePassphrase(), null);
});

test('isClientE2eeNote matches BOM frontmatter and rejects body false positives', async () => {
  const sealed = await encryptE2eeNote('hi', 'master-pass-123');
  assert.equal(isClientE2eeNote(`\uFEFF${sealed}`), true);
  assert.equal(isClientE2eeNote(`Body text\n\n---\nmonos-e2ee: v1\n---\n\n${sealed}`), false);
  assert.equal(isClientE2eeNote(sealed.replace('monos-e2ee: v1', 'monos-e2ee: v10')), false);

  await assert.rejects(() => decryptE2eeNote(sealed, ''), (err) => err.code === 'passphrase_required');

  const badIter = btoa(JSON.stringify({ v: 1, salt: btoa('1234567890123456'), iv: btoa('123456789012'), ct: btoa('abc'), iter: 99_999_999 }));
  const badEnvelope = `---\nmonos-locked: true\nmonos-e2ee: v1\n---\n\n-----BEGIN MONOS E2EE NOTE-----\n${badIter}\n-----END MONOS E2EE NOTE-----\n`;
  await assert.rejects(() => decryptE2eeNote(badEnvelope, 'pass'), (err) => err.code === 'lock_damaged');

  const badB64 = btoa(JSON.stringify({ v: 1, salt: '***', iv: btoa('123456789012'), ct: btoa('abc'), iter: 310000 }));
  const badB64Envelope = `---\nmonos-locked: true\nmonos-e2ee: v1\n---\n\n-----BEGIN MONOS E2EE NOTE-----\n${badB64}\n-----END MONOS E2EE NOTE-----\n`;
  await assert.rejects(() => decryptE2eeNote(badB64Envelope, 'pass'), (err) => err.code === 'lock_damaged');
});
