const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { resolveOpenTarget } = require('./open-target.cjs');

const notesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-open-'));
const folder = path.join(notesDir, 'Projects');
const film = path.join(notesDir, 'Trip.mp4');
const script = path.join(notesDir, 'build.command');
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'monos-open-outside-'));
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(film, 'film');
fs.writeFileSync(script, '#!/bin/sh\n');
fs.writeFileSync(path.join(outside, 'Report.pdf'), 'pdf');
test.after(() => {
  fs.rmSync(notesDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test('файл открывается приложением системы', () => {
  assert.deepEqual(resolveOpenTarget(notesDir, path.join(outside, 'Report.pdf')),
    { ok: true, kind: 'file', path: path.join(outside, 'Report.pdf') });
});

test('папка открывается проводником', () => {
  assert.deepEqual(resolveOpenTarget(notesDir, folder), { ok: true, kind: 'folder', path: folder });
});

test('путь из заметки, записанный как notes/…, ведёт в папку заметок', () => {
  assert.deepEqual(resolveOpenTarget(notesDir, 'notes/Trip.mp4'), { ok: true, kind: 'file', path: film });
  assert.deepEqual(resolveOpenTarget(notesDir, 'notes'), { ok: true, kind: 'folder', path: notesDir });
});

test('путь со знаком ~ ведёт в домашнюю папку', () => {
  assert.deepEqual(resolveOpenTarget(notesDir, '~'), { ok: true, kind: 'folder', path: path.resolve(os.homedir()) });
  assert.equal(resolveOpenTarget(notesDir, '~/nope-not-here').code, 'missing');
});

test('file:// и пробелы в пути — тот же файл', () => {
  const spaced = path.join(outside, 'a b.pdf');
  fs.writeFileSync(spaced, 'pdf');
  assert.deepEqual(resolveOpenTarget(notesDir, `file://${spaced.replace(/ /g, '%20')}`),
    { ok: true, kind: 'file', path: spaced });
});

test('чего нет — то missing, а не отказ', () => {
  assert.deepEqual(resolveOpenTarget(notesDir, path.join(notesDir, 'gone.mp4')), { ok: false, code: 'missing' });
});

test('относительный путь и пустая строка — invalid', () => {
  for (const value of ['', '   ', 'Trip.mp4', './notes/Trip.mp4', null, undefined, 'notes/../../etc/passwd']) {
    const result = resolveOpenTarget(notesDir, value);
    assert.deepEqual(result, { ok: false, code: 'invalid' }, `для ${JSON.stringify(value)}`);
  }
});

test('скрипт показывается в Finder, а не запускается по нажатию', () => {
  assert.deepEqual(resolveOpenTarget(notesDir, script), { ok: true, kind: 'script', path: script });
  assert.deepEqual(resolveOpenTarget(notesDir, '/Applications/Something.app'),
    { ok: false, code: 'missing' });
});

test('бандл-каталог и инсталлеры — script, а не запускаемая папка', () => {
  const bundle = path.join(notesDir, 'Evil.app');
  fs.mkdirSync(bundle, { recursive: true });
  assert.deepEqual(resolveOpenTarget(notesDir, bundle), { ok: true, kind: 'script', path: bundle });
  for (const name of ['setup.pkg', 'driver.msi', 'disk.dmg', 'tool.hta']) {
    const file = path.join(notesDir, name);
    fs.writeFileSync(file, 'x');
    assert.deepEqual(resolveOpenTarget(notesDir, file), { ok: true, kind: 'script', path: file }, name);
  }
});

test('симлинк с безобидным именем судится по цели', { skip: process.platform === 'win32' }, () => {
  const target = path.join(notesDir, 'payload.sh');
  fs.writeFileSync(target, '#!/bin/sh\n');
  const link = path.join(notesDir, 'innocent.md');
  fs.symlinkSync(target, link);
  assert.deepEqual(resolveOpenTarget(notesDir, link), { ok: true, kind: 'script', path: link });
  const outsideFile = path.join(outside, 'secret.txt');
  fs.writeFileSync(outsideFile, 'secret');
  const escapeLink = path.join(notesDir, 'escape.md');
  fs.symlinkSync(outsideFile, escapeLink);
  assert.deepEqual(resolveOpenTarget(notesDir, 'notes/escape.md'), { ok: false, code: 'invalid' });
});

test('завершающая точка имени не прячет расширение на Windows', { skip: process.platform !== 'win32' }, () => {
  const file = path.join(notesDir, 'evil.exe.');
  fs.writeFileSync(file, 'MZ');
  assert.equal(resolveOpenTarget(notesDir, file).kind, 'script');
});

test('нулевой байт в пути — не путь', () => {
  assert.deepEqual(resolveOpenTarget(notesDir, `${notesDir}\0/Trip.mp4`), { ok: false, code: 'invalid' });
});
