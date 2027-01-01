import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createE2eeKeyring,
  decryptE2eeAttachment,
  decryptE2eeNote,
  encryptE2eeAttachment,
  encryptE2eeNote,
  generateRecoveryKey,
  getActiveE2eePassphrase,
  isClientE2eeNote,
  isE2eeAttachmentPath,
  lockE2eeSession,
  recoverE2eeWithRecoveryKey,
  reencryptAllE2eeNotes,
  registerDecryptedBlobUrl,
  rotateE2eePassphrase,
  unlockE2eeSession,
  unlockE2eeWithKeyring,
} from './e2ee.js';

test('E2EE keyring create, unlock, recover, rotate, and batch reencrypt work', async () => {
  const rk = generateRecoveryKey();
  assert.match(rk, /^[A-Z2-9]{4}(?:-[A-Z2-9]{4}){5,}$/);

  const { recoveryKey, keyring } = await createE2eeKeyring('pass-one', 'desk drawer');
  const secret1 = await unlockE2eeWithKeyring(keyring, 'pass-one');
  assert.equal(secret1, 'pass-one');
  await assert.rejects(() => unlockE2eeWithKeyring(keyring, 'bad-pass'), (e) => e.code === 'wrong_passphrase');

  const rotated = await rotateE2eePassphrase(keyring, 'pass-one', 'pass-two');
  assert.equal(rotated.secret, 'pass-one');
  assert.equal(await unlockE2eeWithKeyring(rotated.keyring, 'pass-two'), 'pass-one');

  const recovered = await recoverE2eeWithRecoveryKey(rotated.keyring, recoveryKey, 'pass-three');
  assert.equal(recovered.secret, 'pass-one');
  assert.equal(await unlockE2eeWithKeyring(recovered.keyring, 'pass-three'), 'pass-one');

  const origSealed = await encryptE2eeNote('Top secret body', 'pass-one');
  let saved = '';
  const summary = await reencryptAllE2eeNotes({
    adapter: {
      listNotes: async () => ({ notes: [{ id: 'e1', path: 'notes/E1.md', locked: true }] }),
      readNote: async () => ({ version: 'v1', ciphertext: origSealed }),
      cloudPut: async (_url, body) => { saved = body.content; },
    },
    oldPassphrase: 'pass-one',
    newPassphrase: 'pass-two',
  });
  assert.equal(summary.reencrypted, 1);
  assert.equal(await decryptE2eeNote(saved, 'pass-two'), 'Top secret body');
});

test('E2EE attachments encrypt/decrypt binary payloads and revoke blob URLs on lock', async () => {
  assert.equal(isE2eeAttachmentPath('_attachments/photo.webp.e2ee'), true);
  assert.equal(isE2eeAttachmentPath('_attachments/photo.webp'), false);

  const payload = new Uint8Array([1, 2, 3, 4, 250, 255]);
  const encrypted = await encryptE2eeAttachment(payload, 'att-pass', { mime: 'image/webp', name: 'photo.webp' });
  const dec = await decryptE2eeAttachment(encrypted, 'att-pass');
  assert.deepEqual([...dec.bytes], [...payload]);
  assert.equal(dec.mime, 'image/webp');
  assert.equal(dec.name, 'photo.webp');

  const origRevoke = globalThis.URL?.revokeObjectURL;
  let revoked = '';
  if (globalThis.URL) globalThis.URL.revokeObjectURL = (u) => { revoked = u; };
  try {
    registerDecryptedBlobUrl('blob:test-e2ee-1');
    lockE2eeSession();
    assert.equal(revoked, 'blob:test-e2ee-1');
  } finally {
    if (globalThis.URL && origRevoke) globalThis.URL.revokeObjectURL = origRevoke;
  }
});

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
