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
  // Any kind of file is kept, not only a picture: the system opens it, so its kind is no reason to refuse.
  const text = service.uploadAttachment({
    notePath: 'notes/Projects/Plan.md', name: 'notes.txt', mime: 'text/plain', data: Buffer.from('hello'),
  });
  assert.equal(text.path, 'notes/Projects/_attachments/notes.txt');
  assert.equal(text.kind, 'file');
  const film = service.uploadAttachment({
    notePath: 'notes/Projects/Plan.md', name: 'Trip.MP4', mime: 'video/mp4', data: Buffer.from('film'),
  });
  assert.equal(film.path, 'notes/Projects/_attachments/Trip.mp4', 'the extension is kept, in lower case');
  assert.equal(film.kind, 'video');
  assert.equal(film.mime, 'application/octet-stream', 'only a picture and a PDF are handed to the window to draw');
  assert.equal(service.isRenderableAttachment(film.path), false);
  assert.equal(service.isRenderableAttachment(uploaded.path), true);
  fs.rmSync(vault.file('Projects/_attachments/notes.txt'));
  fs.rmSync(vault.file('Projects/_attachments/Trip.mp4'));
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

  // A file that arrives as a temporary file is moved into place, not written a second time.
  const temp = path.join(vault.root, 'uploading-temp.mp4');
  fs.writeFileSync(temp, 'film-bytes');
  const moved = service.uploadAttachment({
    notePath: 'notes/Projects/Plan.md', name: 'Clip.mp4', mime: 'video/mp4', tempPath: temp,
  });
  assert.equal(moved.name, 'Clip.mp4');
  assert.equal(vault.read('Projects/_attachments/Clip.mp4'), 'film-bytes');
  assert.equal(fs.existsSync(temp), false, 'the temporary file is gone once the note has the file');
  fs.rmSync(vault.file('Projects/_attachments/Clip.mp4'));

  const page = service.listAttachments({ limit: 1, offset: 0 });
  assert.equal(page.items.length, 1);
  assert.equal(page.total >= 3, true);
  assert.equal(page.hasMore, true);

  // A symlinked `_attachments` folder is refused: the write would follow the link out of the note's
  // own folder (a synced or hand-made link can point anywhere, hidden folders included).
  vault.write('Solo/Note.md', '# Solo\n');
  fs.mkdirSync(path.join(vault.root, 'Elsewhere'), { recursive: true });
  let symlinked = true;
  try {
    fs.symlinkSync(path.join(vault.root, 'Elsewhere'), vault.file('Solo/_attachments'), 'dir');
  } catch {
    symlinked = false; // no symlink privilege on this machine (plain Windows): nothing to prove here
  }
  if (symlinked) {
    assert.throws(() => service.uploadAttachment({
      notePath: 'notes/Solo/Note.md', name: 'pic.png', mime: 'image/png', data: Buffer.from('x'),
    }), (error) => error.statusCode === 403 && error.apiCode === 'hidden_path');
    assert.equal(fs.existsSync(path.join(vault.root, 'Elsewhere', 'pic.png')), false, 'nothing was written through the link');
  }
});
