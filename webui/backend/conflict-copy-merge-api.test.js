import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bootVault } from './support/vault.js';

const copyName = 'Plan (conflicted copy 2026-10-15 MacBook).md';
const vault = await bootVault({
  files: {
    'Plan.md': '# Plan\n\none\ntwo\nthree',
    [copyName]: '# Plan\n\nzero\none\ntwo\nthree\nfour',
    'Clash.md': '# Clash\n\none\ntwo\nthree',
    'Clash (conflicted copy 2026-10-15 MacBook).md': '# Clash\n\none\nTWO\nthree',
    'Stale.md': '# Stale\n\nold',
    'Stale (conflicted copy 2026-10-15 MacBook).md': '# Stale\n\nnew',
    'CopyStale.md': '# CopyStale\n\nold',
    'CopyStale (conflicted copy 2026-10-15 MacBook).md': '# CopyStale\n\nnew',
    'Ordinary.md': '# Ordinary',
    'Broken.md': '# Broken\n\nold',
    'Broken (conflicted copy 2026-10-15 MacBook).md': '# Broken\n\nnew',
  },
});
test.after(async () => vault.stop());

const preview = (copyPath) => vault.get('/api/notes/conflict-copy', { query: { path: copyPath } });
const apply = (body) => vault.post('/api/notes/conflict-copy/apply', { body });

test('preview объединяет непересекающиеся вставки и возвращает версии обоих файлов', async () => {
  const response = await preview(`notes/${copyName}`);
  assert.equal(response.status, 200);
  assert.equal(response.data.original, 'notes/Plan.md');
  assert.equal(response.data.copy, `notes/${copyName}`);
  assert.equal(response.data.conflicts, 0);
  assert.equal(response.data.text, '# Plan\n\nzero\none\ntwo\nthree\nfour');
  assert.match(response.data.originalVersion, /^[a-f0-9]{16}$/);
  assert.match(response.data.copyVersion, /^[a-f0-9]{16}$/);
});

test('preview оставляет пересекающуюся правку стандартным конфликтом', async () => {
  const response = await preview('notes/Clash (conflicted copy 2026-10-15 MacBook).md');
  assert.equal(response.status, 200);
  assert.equal(response.data.conflicts, 1);
  assert.match(response.data.text, /<<<<<<< this device\ntwo\n=======\nTWO\n>>>>>>> conflict copy/);
});

test('apply сохраняет merged текст в оригинале и переносит копию в корзину', async () => {
  const before = await preview(`notes/${copyName}`);
  const response = await apply({
    path: before.data.copy,
    content: before.data.text,
    original_version: before.data.originalVersion,
    copy_version: before.data.copyVersion,
  });
  assert.equal(response.status, 200);
  assert.equal(response.data.copyTrashed, true);
  assert.equal(vault.read('Plan.md'), '# Plan\n\nzero\none\ntwo\nthree\nfour');
  assert.equal(vault.exists(copyName), false);
  assert.ok(fs.existsSync(path.join(vault.notesDir, '.trash', copyName)));
});

test('apply отказывает, если оригинал изменился после preview', async () => {
  const before = await preview('notes/Stale (conflicted copy 2026-10-15 MacBook).md');
  vault.write('Stale.md', '# Stale\n\nchanged after preview');
  const response = await apply({
    path: before.data.copy,
    content: before.data.text,
    original_version: before.data.originalVersion,
    copy_version: before.data.copyVersion,
  });
  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'note_changed');
  assert.equal(vault.read('Stale.md'), '# Stale\n\nchanged after preview');
  assert.equal(vault.exists('Stale (conflicted copy 2026-10-15 MacBook).md'), true);
});

test('apply отказывает, если копия изменилась после preview', async () => {
  const before = await preview('notes/CopyStale (conflicted copy 2026-10-15 MacBook).md');
  vault.write('CopyStale (conflicted copy 2026-10-15 MacBook).md', '# CopyStale\n\nchanged after preview');
  const response = await apply({
    path: before.data.copy,
    content: before.data.text,
    original_version: before.data.originalVersion,
    copy_version: before.data.copyVersion,
  });
  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'copy_changed');
  assert.equal(vault.read('CopyStale.md'), '# CopyStale\n\nold');
  assert.equal(vault.read('CopyStale (conflicted copy 2026-10-15 MacBook).md'), '# CopyStale\n\nchanged after preview');
});

test('обычная заметка не принимается за конфликтную копию', async () => {
  const response = await preview('notes/Ordinary.md');
  assert.equal(response.status, 400);
  assert.equal(response.data.code, 'not_conflict_copy');
});

test('повреждённый UTF-8 не объединяется', async () => {
  fs.writeFileSync(path.join(vault.notesDir, 'Broken (conflicted copy 2026-10-15 MacBook).md'), Buffer.from([0x23, 0x20, 0xff, 0x0a]));
  const response = await preview('notes/Broken (conflicted copy 2026-10-15 MacBook).md');
  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'read_only');
});
