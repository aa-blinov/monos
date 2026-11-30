import test from 'node:test';
import assert from 'node:assert/strict';
import { pathTail, readablePath, shortenHomePath } from './folder-path.js';

test('домашняя папка становится «~», остальное не трогается', () => {
  assert.equal(shortenHomePath('/Users/anya/Documents/Monos/notes', '/Users/anya'), '~/Documents/Monos/notes');
  assert.equal(shortenHomePath('/Volumes/Disk/notes', '/Users/anya'), '/Volumes/Disk/notes');
  assert.equal(shortenHomePath('/Users/anya2/notes', '/Users/anya'), '/Users/anya2/notes');
});

test('пустой путь остаётся пустым', () => {
  assert.equal(shortenHomePath('', '/Users/anya'), '');
  assert.equal(readablePath(null), '');
});

test('короткий путь читается целиком', () => {
  assert.equal(readablePath('/Users/anya/Notes', { home: '/Users/anya' }), '~/Notes');
});

test('длинный путь обрезается спереди, а последние шаги остаются', () => {
  const long = '/Users/anya/Library/Application Support/Monos/MonosData/notes';
  assert.equal(readablePath(long, { home: '/Users/anya' }), '~/…/MonosData/notes');
});

test('временный путь тоже читается по последним шагам', () => {
  const temp = '/var/folders/fw/9hg5pjzn5cb7zfctf817s01_40000gn/T/monos-e2e-NCyD95/notes';
  const shown = readablePath(temp, { maxLength: 44 });
  // The front is what goes: the last two steps say where the folder actually is.
  assert.equal(shown, '…/monos-e2e-NCyD95/notes');
  assert.ok(shown.length <= 44, shown);
});

test('pathTail называет папку по последним шагам, без многоточия', () => {
  assert.equal(pathTail('/var/folders/9h/x/T/monos-e2e-ABU5ND/notes'), 'monos-e2e-ABU5ND/notes');
  assert.equal(pathTail('~/Documents/Monos/notes'), 'Monos/notes');
  assert.equal(pathTail('/Users/anya/Notes', { keep: 1 }), 'Notes');
  assert.equal(pathTail(''), '');
  assert.equal(pathTail(null), '');
});
