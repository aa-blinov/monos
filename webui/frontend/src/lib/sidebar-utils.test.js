import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSameOrDescendant,
  basename,
  parentPath,
  displayNoteName,
  recentPathLabel,
  resolveQuickNoteRename,
  renameInputName,
  fileExtension,
  replacePathPrefix,
} from './sidebar-utils.js';

test('isSameOrDescendant exact match', () => {
  assert.equal(isSameOrDescendant('a/b', 'a/b'), true);
});

test('isSameOrDescendant descendant', () => {
  assert.equal(isSameOrDescendant('a/b/c', 'a/b'), true);
});

test('isSameOrDescendant sibling not match', () => {
  assert.equal(isSameOrDescendant('a/c', 'a/b'), false);
});

test('basename возвращает последний сегмент', () => {
  assert.equal(basename('folder/note.md'), 'note.md');
  assert.equal(basename('note.md'), 'note.md');
  assert.equal(basename(''), '');
});

test('parentPath возвращает всё кроме последнего', () => {
  assert.equal(parentPath('a/b/c.md'), 'a/b');
  assert.equal(parentPath('a/b'), 'a');
  assert.equal(parentPath('a'), '');
});

test('displayNoteName убирает .md', () => {
  assert.equal(displayNoteName('Inbox.md'), 'Inbox');
  assert.equal(displayNoteName('README.MD'), 'README');
  assert.equal(displayNoteName('plain'), 'plain');
});

test('renameInputName убирает .md только для файлов', () => {
  assert.equal(renameInputName('note.md', false), 'note');
  assert.equal(renameInputName('folder', true), 'folder');
});

test('fileExtension возвращает последнее расширение', () => {
  assert.equal(fileExtension('note.md'), '.md');
  assert.equal(fileExtension('archive.tar.gz'), '.gz');
  assert.equal(fileExtension('plain'), '');
});

test('replacePathPrefix exact match', () => {
  assert.equal(replacePathPrefix('old', 'old', 'new'), 'new');
});

test('replacePathPrefix descendant', () => {
  assert.equal(replacePathPrefix('old/sub/note.md', 'old', 'new'), 'new/sub/note.md');
});

test('replacePathPrefix unrelated path', () => {
  assert.equal(replacePathPrefix('other/path', 'old', 'new'), 'other/path');
});

// Merged from note-format + quick-note-rename

test('displayNoteName берёт name без .md', () => {
  assert.equal(displayNoteName({ name: 'Inbox.md', path: 'notes/Inbox.md' }), 'Inbox');
});

test('displayNoteName вытаскивает из path если name нет', () => {
  assert.equal(displayNoteName({ path: 'folder/Work.md' }), 'Work');
});

test('displayNoteName безопасен для null/undefined', () => {
  assert.equal(displayNoteName(null), '');
  assert.equal(displayNoteName(undefined), '');
  assert.equal(displayNoteName({}), '');
});

test('recentPathLabel убирает notes/ префикс и .md', () => {
  assert.equal(recentPathLabel({ path: 'notes/Work/Project.md' }, '/'), 'Work');
});

test('recentPathLabel возвращает fallback для пустого/root', () => {
  assert.equal(recentPathLabel({ path: 'notes/root.md' }, 'root'), 'root');
  assert.equal(recentPathLabel({ path: '' }, 'fallback'), 'fallback');
});

test('recentPathLabel безопасен для null', () => {
  assert.equal(recentPathLabel(null, 'fb'), 'fb');
});

test('возвращает null если имя не изменилось (без учёта расширения)', () => {
  assert.equal(resolveQuickNoteRename('15-08-26-00-05-53', '15-08-26-00-05-53'), null);
  assert.equal(resolveQuickNoteRename('15-08-26-00-05-53.md', '15-08-26-00-05-53'), null);
  assert.equal(resolveQuickNoteRename('15-08-26-00-05-53', '15-08-26-00-05-53.md'), null);
});

test('возвращает null если новое имя пустое или только пробелы', () => {
  assert.equal(resolveQuickNoteRename('foo', ''), null);
  assert.equal(resolveQuickNoteRename('foo', '   '), null);
  assert.equal(resolveQuickNoteRename('foo', null), null);
  assert.equal(resolveQuickNoteRename('foo', undefined), null);
});

test('возвращает null для пустого текущего имени', () => {
  assert.equal(resolveQuickNoteRename('', 'something'), null);
  assert.equal(resolveQuickNoteRename(null, 'something'), null);
});

test('возвращает новое имя с расширением если оно изменилось', () => {
  assert.equal(resolveQuickNoteRename('foo', 'bar'), 'bar.md');
  assert.equal(resolveQuickNoteRename('foo', 'bar.md'), 'bar.md');
});

test('trim пробелов вокруг нового имени', () => {
  assert.equal(resolveQuickNoteRename('foo', '  bar  '), 'bar.md');
});

test('сравнение case-insensitive — Foo и foo считаются одинаковыми', () => {
  assert.equal(resolveQuickNoteRename('Foo', 'foo'), null);
  assert.equal(resolveQuickNoteRename('FOO', 'foo'), null);
});

test('поддерживает кастомное расширение', () => {
  assert.equal(resolveQuickNoteRename('foo', 'bar', '.txt'), 'bar.txt');
  assert.equal(resolveQuickNoteRename('foo.md', 'bar', '.md'), 'bar.md');
});

test('не дублирует расширение если оно уже есть (в любом регистре)', () => {
  // расширение нормализуется в lowercase, чтобы избежать Foo.MD и foo.md
  // на одной машине (файловые системы case-insensitive на macOS/Windows)
  assert.equal(resolveQuickNoteRename('foo', 'bar.MD'), 'bar.md');
  assert.equal(resolveQuickNoteRename('foo', 'bar.md', '.md'), 'bar.md');
});
