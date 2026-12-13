import test from 'node:test';
import assert from 'node:assert/strict';
import { findLocalPaths, looksLikeLocalPath, localPathFromHref } from './file-paths.js';

const pathsOf = (text) => findLocalPaths(text).map((found) => found.path);

test('абсолютный путь в тексте находится целиком', () => {
  const text = 'Отчёт лежит тут /Users/me/Documents/report.pdf — посмотри';
  const [found] = findLocalPaths(text);
  assert.equal(found.path, '/Users/me/Documents/report.pdf');
  assert.equal(text.slice(found.from, found.to), '/Users/me/Documents/report.pdf');
});

test('точка и запятая в конце фразы в путь не попадают', () => {
  assert.deepEqual(pathsOf('Смотри /Users/me/report.pdf, страница 4.'), ['/Users/me/report.pdf']);
  assert.deepEqual(pathsOf('(/Users/me/folder)'), ['/Users/me/folder']);
  assert.deepEqual(pathsOf('«/Users/me/folder»'), ['/Users/me/folder']);
});

test('путь с домашней папкой и windows-путь тоже находятся', () => {
  assert.deepEqual(pathsOf('файлы в ~/Documents/Trip'), ['~/Documents/Trip']);
  assert.deepEqual(pathsOf('файлы в C:\\Files\\a.docx и всё'), ['C:\\Files\\a.docx']);
});

test('file:// — тоже путь', () => {
  assert.deepEqual(pathsOf('ссылка file:///Users/me/a%20b.pdf тут'), ['file:///Users/me/a%20b.pdf']);
});

test('адреса, даты и дроби путями не считаются', () => {
  assert.deepEqual(pathsOf('см. https://example.com/docs/page'), []);
  assert.deepEqual(pathsOf('дата 2026/10/14 в тексте'), []);
  assert.deepEqual(pathsOf('и/или, 5/8, http://a.b/c'), []);
  assert.deepEqual(pathsOf('сеть //example.com/share'), []);
});

test('несколько путей в одной строке', () => {
  assert.deepEqual(pathsOf('из /Users/me/a.txt в /Users/me/b.txt'), ['/Users/me/a.txt', '/Users/me/b.txt']);
});

test('одиночная косая черта — не путь', () => {
  assert.deepEqual(pathsOf('цена / качество'), []);
  assert.deepEqual(pathsOf('/'), []);
});

test('в обычном тексте пробел обрывает путь, а в коде — нет', () => {
  assert.deepEqual(pathsOf('/Users/me/My Notes/a.txt'), ['/Users/me/My']);
  assert.equal(looksLikeLocalPath('/Users/me/My Notes/a.txt'), false);
  assert.equal(looksLikeLocalPath('/Users/me/My Notes/a.txt', { allowSpaces: true }), true);
});

test('looksLikeLocalPath: что похоже на путь в инлайн-коде', () => {
  assert.equal(looksLikeLocalPath('~/Documents'), true);
  assert.equal(looksLikeLocalPath('/tmp'), true);
  assert.equal(looksLikeLocalPath('C:\\Files'), true);
  assert.equal(looksLikeLocalPath('file:///a/b'), true);
  assert.equal(looksLikeLocalPath(''), false);
  assert.equal(looksLikeLocalPath('просто текст'), false);
  assert.equal(looksLikeLocalPath('https://example.com'), false);
});

test('localPathFromHref: относительная ссылка — путь, адрес — нет', () => {
  assert.equal(localPathFromHref('_attachments/Trip.mp4'), '_attachments/Trip.mp4');
  assert.equal(localPathFromHref('a%20b.pdf'), 'a b.pdf');
  assert.equal(localPathFromHref('https://example.com'), null);
  assert.equal(localPathFromHref('#anchor'), null);
  assert.equal(localPathFromHref('mailto:me@example.com'), null);
  assert.equal(localPathFromHref(''), null);
});
