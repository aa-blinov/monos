// B21, the size half: an upload that is too large is refused with 413 and `too_large`, and the answer
// says nothing about this computer's folders.
//
// It has its own file because the limit is read once, when the backend module loads: a test that sends a
// file over the real limit would have to build half a gigabyte. The limit is lowered here, before the
// vault is imported — with a dynamic import, because a static one would run first, when the module is
// evaluated, and the lowered limit would arrive too late. The default stays what the app ships with.
process.env.MONOS_MAX_ATTACHMENT_BYTES = String(64 * 1024);

import test, { after } from 'node:test';
import assert from 'node:assert/strict';

const { bootVault } = await import('./support/vault.js');

const vault = await bootVault({ files: { 'Welcome.md': '# Welcome\n' } });
after(() => vault.stop());

const upload = (name, type, bytes) => {
  const body = new FormData();
  body.append('file', new Blob([Buffer.alloc(bytes, 1)], { type }), name);
  return fetch(`${vault.base}/api/attachments?notePath=notes/Welcome.md`, { method: 'POST', body });
};

test('B21: too large a file is 413 too_large, and the body names no folder', async () => {
  const response = await upload('big.mp4', 'video/mp4', 96 * 1024);
  assert.equal(response.status, 413);
  const body = await response.json();
  assert.equal(body.code, 'too_large');
  assert.equal(typeof body.detail, 'string');
  assert.ok(!JSON.stringify(body).includes(vault.root), 'the answer must not carry the disk path');
});

test('B21: a film and a text file are kept as they are, and the window is told to download them', async () => {
  const film = await upload('Trip.mp4', 'video/mp4', 1024);
  assert.equal(film.status, 200);
  const saved = await film.json();
  assert.equal(saved.kind, 'video');
  assert.equal(saved.name, 'Trip.mp4');

  const raw = await fetch(`${vault.base}/api/attachments/raw?path=${encodeURIComponent(saved.path)}`);
  assert.equal(raw.status, 200);
  assert.match(raw.headers.get('content-disposition') || '', /^attachment; /, 'not drawn in the app origin');
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');

  const text = await upload('notes.txt', 'text/plain', 8);
  assert.equal(text.status, 200);
  const savedText = await text.json();
  assert.equal(savedText.kind, 'file');
  assert.match(savedText.path, /notes\/_attachments\/notes\.txt$/);

  const picture = await upload('dot.png', 'image/png', 8);
  const savedPicture = await picture.json();
  assert.equal(savedPicture.kind, 'image');
  const pictureRaw = await fetch(`${vault.base}/api/attachments/raw?path=${encodeURIComponent(savedPicture.path)}`);
  assert.equal(pictureRaw.headers.get('content-disposition'), null, 'a picture is drawn where it is shown');
  assert.equal(pictureRaw.headers.get('content-type'), 'image/png');
});
