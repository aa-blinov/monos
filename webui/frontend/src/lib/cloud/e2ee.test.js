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
