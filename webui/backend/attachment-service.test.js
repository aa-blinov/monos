import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bootVault } from './support/vault.js';

// One vault per test file: config.js reads NOTES_ROOT once, when the service is first imported.
test('attachment service keeps paths, types, locked notes and recoverable trash safe', async (t) => {
  const vault = await bootVault({ files: {
    'Projects/Plan.md': '# Plan\n',
    'Projects/Other.md': '# Other\n',
    'Projects/Uses.md': '![](_attachments/used.png)\n',
  } });
  t.after(() => vault.stop());
  const service = await import('./attachment-service.js');

  const bytes = Buffer.from('picture-bytes');
  const uploaded = service.uploadAttachment({
    notePath: 'notes/Projects/Plan.md',
    name: 'diagram.png',
    mime: 'image/png',
    data: bytes,
    requireNote: true,
  });
  assert.equal(uploaded.path, 'notes/Projects/_attachments/diagram.png');
  assert.equal(uploaded.relativePath, '_attachments/diagram.png');
  assert.deepEqual(Buffer.from(service.readAttachment(uploaded.path).contentBase64, 'base64'), bytes);

  assert.throws(() => service.assertAnyAttachmentPath('notes/Projects/Plan.md'), (error) => error.statusCode === 403);
  assert.throws(() => service.uploadAttachment({
    notePath: 'notes/Projects/Plan.md', name: 'bad.txt', mime: 'text/plain', data: bytes,
  }), (error) => error.statusCode === 400 && error.apiCode === 'invalid_attachment_type');
  assert.throws(() => service.uploadAttachment({
    notePath: 'notes/Projects/Plan.md', name: 'large.png', mime: 'image/png', data: Buffer.alloc(4), maxBytes: 3,
  }), (error) => error.statusCode === 413 && error.apiCode === 'too_large');

  vault.write('Projects/_attachments/used.png', 'used');
  vault.write('Projects/_attachments/drop.png', 'drop');
  vault.write('Projects/Sealed.md', '---\nmonos-locked: true\n---\n-----BEGIN MONOS LOCKED NOTE-----\nAAAA\n-----END MONOS LOCKED NOTE-----\n');
  const sealedList = service.listAttachments({ allowUnlockedSession: false });
  assert.equal(sealedList.lockedNotes, 1);
  assert.throws(() => service.trashAttachments([uploaded.path], { allowUnlockedSession: false }),
    (error) => error.statusCode === 409 && error.apiCode === 'locked_notes');
  fs.rmSync(vault.file('Projects/Sealed.md'));

  const trashed = service.trashAttachments([
    'notes/Projects/_attachments/used.png',
    'notes/Projects/_attachments/drop.png',
    'notes/Projects/_attachments/missing.png',
    'notes/Projects/Uses.md',
  ]);
  assert.equal(trashed.deleted, 1);
  assert.deepEqual(trashed.skipped, { used: 1, missing: 2 });
  assert.equal(vault.exists('Projects/_attachments/drop.png'), false);
  assert.equal(vault.exists('Projects/_attachments/used.png'), true);
  assert.equal(service.listAttachmentTrash().batches[0].batch, trashed.batch);

  vault.write('Projects/_attachments/drop.png', 'new-file');
  const restored = service.restoreAttachments({ batch: trashed.batch });
  assert.deepEqual([restored.restored, restored.renamed], [1, 1]);
  assert.equal(vault.read('Projects/_attachments/drop.png'), 'new-file');
  assert.equal(vault.read('Projects/_attachments/drop (restored).png'), 'drop');
  assert.deepEqual(restored.paths, ['notes/Projects/_attachments/drop (restored).png']);

  const page = service.listAttachments({ limit: 1, offset: 0 });
  assert.equal(page.items.length, 1);
  assert.equal(page.total >= 3, true);
  assert.equal(page.hasMore, true);
});
