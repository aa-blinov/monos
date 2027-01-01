import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createE2eeAttachmentResolver,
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
  plainAttachmentName,
  registerDecryptedBlobUrl,
  renewE2eeRecoveryKey,
  resolveE2eeSecret,
  rotateE2eePassphrase,
  unlockE2eeSession,
  unlockE2eeWithKeyring,
  startE2eeKeyring,
} from './e2ee.js';

test('E2EE keyring create, unlock, recover, rotate, and renew work without touching the notes', async () => {
  const rk = generateRecoveryKey();
  assert.match(rk, /^[A-Z2-9]{4}(?:-[A-Z2-9]{4}){5,}$/);

  const { recoveryKey, keyring } = await createE2eeKeyring('pass-one', 'desk drawer');
  const secret1 = await unlockE2eeWithKeyring(keyring, 'pass-one');
  assert.equal(secret1, 'pass-one');
  await assert.rejects(() => unlockE2eeWithKeyring(keyring, 'bad-pass'), (e) => e.code === 'wrong_passphrase');

  const sealed = await encryptE2eeNote('Top secret body', secret1);
  const rotated = await rotateE2eePassphrase(keyring, secret1, 'pass-two');
  assert.equal(rotated.recoveryKey, '', 'the old recovery key stays valid');
  assert.equal(await unlockE2eeWithKeyring(rotated.keyring, 'pass-two'), 'pass-one');
  await assert.rejects(() => unlockE2eeWithKeyring(rotated.keyring, 'pass-one'), (e) => e.code === 'wrong_passphrase');

  const recovered = await recoverE2eeWithRecoveryKey(rotated.keyring, recoveryKey, 'pass-three');
  assert.equal(recovered.secret, 'pass-one');
  assert.equal(await decryptE2eeNote(sealed, await unlockE2eeWithKeyring(recovered.keyring, 'pass-three')), 'Top secret body');

  const renewed = await renewE2eeRecoveryKey(recovered.keyring, 'pass-three');
  assert.equal(await unlockE2eeWithKeyring(renewed.keyring, 'pass-three'), 'pass-one', 'the phrase does not change with the recovery key');
  await assert.rejects(() => renewE2eeRecoveryKey(recovered.keyring, 'pass-one'), (e) => e.code === 'wrong_passphrase');
  await assert.rejects(() => recoverE2eeWithRecoveryKey(renewed.keyring, recoveryKey, 'x'));
  assert.equal((await recoverE2eeWithRecoveryKey(renewed.keyring, renewed.recoveryKey, 'x')).secret, 'pass-one');

  const first = await rotateE2eePassphrase(null, 'pass-one', 'pass-two');
  assert.ok(first.recoveryKey);
  assert.equal(await unlockE2eeWithKeyring(first.keyring, 'pass-two'), 'pass-one');
});

test('resolveE2eeSecret turns the phrase into the secret and never guesses when the keyring did not load', async () => {
  const { keyring } = await createE2eeKeyring('master', '', 'phrase');
  const ok = { cloudGet: async () => ({ keyring }) };
  const none = { cloudGet: async () => ({ keyring: null }) };
  const down = { cloudGet: async () => { throw Object.assign(new Error('down'), { status: 503 }); } };
  const ciphertext = await encryptE2eeNote('text', 'master');
  assert.equal(await resolveE2eeSecret({ adapter: ok, passphrase: 'phrase' }), 'master');
  assert.equal(await resolveE2eeSecret({ adapter: none, passphrase: 'first time' }), 'first time');
  await assert.rejects(() => resolveE2eeSecret({ adapter: down, passphrase: 'phrase' }), (e) => e.status === 503);
  await assert.rejects(() => resolveE2eeSecret({ adapter: ok, passphrase: 'bad' }), (e) => e.code === 'wrong_passphrase');
  assert.equal(await resolveE2eeSecret({ adapter: ok, passphrase: 'phrase', ciphertext }), 'master');
  assert.equal(await resolveE2eeSecret({ adapter: down, passphrase: 'master', ciphertext }), 'master');
  await assert.rejects(() => resolveE2eeSecret({ adapter: ok, passphrase: 'bad', ciphertext }), (e) => e.code === 'wrong_passphrase');
});

test('encrypted attachments open as blobs, drop with the key and never run markup', async () => {
  const sealed = await encryptE2eeAttachment(new Uint8Array([7]), 'k1', { mime: 'image/png', name: 'p.png' });
  const html = await encryptE2eeAttachment(new Uint8Array([7]), 'k1', { mime: 'text/html', name: 'p.html' });
  const origCreate = globalThis.URL.createObjectURL;
  const types = [];
  globalThis.URL.createObjectURL = (blob) => { types.push(blob.type); return `blob:${types.length}`; };
  let ready = 0;
  const resolver = createE2eeAttachmentResolver({
    onReady: () => { ready += 1; },
    fetchImpl: async (url) => new Response(url.includes('html') ? html : sealed),
  });
  try {
    assert.equal(resolver.resolve('/a.png.e2ee'), '');
    await unlockE2eeSession('k1');
    const before = ready;
    resolver.resolve('/a.png.e2ee');
    resolver.resolve('/a.html.e2ee');
    while (ready < before + 2) await new Promise((r) => setTimeout(r, 5));
    assert.match(resolver.resolve('/a.png.e2ee'), /^blob:/);
    assert.deepEqual(types.sort(), ['application/octet-stream', 'image/png']);
    lockE2eeSession();
    assert.equal(resolver.resolve('/a.png.e2ee'), '');
  } finally {
    resolver.destroy();
    globalThis.URL.createObjectURL = origCreate;
  }
  assert.equal(plainAttachmentName('p.png.e2ee'), 'p.png');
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

test('after the passphrase of a fresh keyring is changed, the old one opens neither the keyring nor a note', async () => {
  const { keyring, secret } = await startE2eeKeyring('old phrase');
  const note = await encryptE2eeNote('text', secret);
  const { keyring: next } = await rotateE2eePassphrase(keyring, secret, 'new phrase');
  const adapter = { cloudGet: async () => ({ keyring: next }) };
  assert.equal(await resolveE2eeSecret({ adapter, passphrase: 'new phrase', ciphertext: note }), secret);
  await assert.rejects(resolveE2eeSecret({ adapter, passphrase: 'old phrase', ciphertext: note }), { code: 'wrong_passphrase' });
});
