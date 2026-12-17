import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { bootVault } from './support/vault.js';

const vault = await bootVault();
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-symlink-sinks-'));
after(async () => {
  await vault.stop();
  fs.rmSync(outside, { recursive: true, force: true });
});

test('print/tree не читает папку, которая является симлинком наружу', async () => {
  const dir = path.join(outside, 'print');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Secret.md'), 'OUTSIDE-PRINT-SECRET');
  fs.symlinkSync(dir, path.join(vault.notesDir, 'print-link'));

  const response = await vault.get('/api/print/tree', { query: { path: 'print-link' } });
  assert.equal(response.status, 403);
  assert.equal(response.data.code, 'outside_notes');
  assert.ok(!response.text.includes('OUTSIDE-PRINT-SECRET'));
});

test('ZIP import не пишет через симлинк в папку вне vault', async () => {
  const dir = path.join(outside, 'import');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(dir, path.join(vault.notesDir, 'import-link'));
  const zip = new AdmZip();
  zip.addFile('import-link/pwned.md', Buffer.from('OUTSIDE-IMPORT-WRITE'));
  const { importZip } = await import('./routes/backup.js');

  assert.throws(() => importZip(zip.toBuffer()), (error) => error.statusCode === 403 && error.apiCode === 'outside_notes');
  assert.equal(fs.existsSync(path.join(dir, 'pwned.md')), false);
});

test('publish не копирует вложение, ведущее симлинком наружу', async () => {
  const asset = path.join(outside, 'leak.png');
  fs.writeFileSync(asset, 'OUTSIDE-PUBLISH-SECRET');
  fs.mkdirSync(path.join(vault.notesDir, '_attachments'), { recursive: true });
  fs.symlinkSync(asset, path.join(vault.notesDir, '_attachments', 'leak.png'));
  vault.write('Publish.md', '---\ntitle: Publish\n---\n\n![x](_attachments/leak.png)\n');
  vault.server.indexAllFiles();
  const target = fs.mkdtempSync(path.join(outside, 'site-'));

  const response = await vault.post('/api/publish', { body: { target, folder: '' } });
  assert.equal(response.status, 200);
  assert.ok(response.data.missingAssets.includes('_attachments/leak.png'));
  assert.equal(fs.existsSync(path.join(target, 'monos-site', 'assets', '_attachments', 'leak.png')), false);
});

test('clipper не создаёт заметку через симлинк вне vault', async () => {
  const dir = path.join(outside, 'clip');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(dir, path.join(vault.notesDir, 'clip-link'));
  const token = fs.readFileSync(path.join(vault.root, '.data', 'clipper-token'), 'utf8').trim();

  const response = await vault.post('/api/clip/notes', {
    headers: { Authorization: `Bearer ${token}` },
    body: { title: 'Clip', folder: 'clip-link', content: 'OUTSIDE-CLIP-WRITE' },
  });
  assert.equal(response.status, 403);
  assert.equal(response.data.code, 'outside_notes');
  assert.equal(fs.existsSync(path.join(dir, 'clip.md')), false);
});

test('симлинк внутри vault на скрытую папку не открывает её файлы', async () => {
  const hidden = path.join(vault.notesDir, '.vault-hidden');
  fs.mkdirSync(hidden, { recursive: true });
  fs.writeFileSync(path.join(hidden, 'Secret.md'), 'HIDDEN-SECRET');
  fs.symlinkSync(hidden, path.join(vault.notesDir, 'hidden-link'));
  fs.symlinkSync(path.join(hidden, 'Secret.md'), path.join(vault.notesDir, 'hidden-file.md'));

  const viaDir = await vault.get('/api/file', { query: { path: 'notes/hidden-link/Secret.md' } });
  assert.equal(viaDir.status, 403);
  assert.equal(viaDir.data.code, 'hidden_path');
  assert.ok(!viaDir.text.includes('HIDDEN-SECRET'));

  const viaFile = await vault.get('/api/file', { query: { path: 'notes/hidden-file.md' } });
  assert.equal(viaFile.status, 403);
  assert.equal(viaFile.data.code, 'hidden_path');
  assert.ok(!viaFile.text.includes('HIDDEN-SECRET'));
});

test('restore не возвращает заметку в папку, заменённую симлинком наружу', async () => {
  const dir = path.join(outside, 'restore');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(dir, path.join(vault.notesDir, 'restore-link'));
  vault.write('Restored.md', '---\ntitle: Restored\n---\n\nbody\n');
  assert.equal((await vault.del('/api/file', { query: { path: 'notes/Restored.md' } })).status, 200);

  const sidecar = path.join(vault.notesDir, '.trash', 'Restored.md.trash.json');
  const info = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  info.originalPath = 'restore-link/Restored.md';
  fs.writeFileSync(sidecar, JSON.stringify(info));

  const response = await vault.post('/api/notes/restore', { query: { path: 'notes/Restored.md' } });
  assert.equal(response.status, 403);
  assert.equal(response.data.code, 'outside_notes');
  assert.equal(fs.existsSync(path.join(dir, 'Restored.md')), false);
});
