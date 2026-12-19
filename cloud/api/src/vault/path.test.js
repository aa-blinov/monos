import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../errors.js';
import { validatePortableNotePath } from './path.js';

// Every invalid path fails with one fixed, leak-free error: the input is never
// echoed into the status, code, detail, or message.
function isInvalidPathError(err) {
  return (
    err instanceof CloudError &&
    err.status === 400 &&
    err.code === 'invalid_path' &&
    err.detail === 'Invalid note path' &&
    err.message === 'Invalid note path'
  );
}

test('ordinary portable paths pass unchanged, including Russian, spaces, and nested folders', () => {
  for (const path of [
    'note.md',
    'Заметка про чай.md',
    'Plan Q4.md',
    'a.b.md',
    'Daily 2026-10-14 08-40-12.md',
    'Пункт (1) & [2].md',
    'folder/note.md',
    'Папка/Вложенная/Заметка.md',
    'Plan.v2/note.md',
    'Console.md',
  ]) {
    assert.equal(validatePortableNotePath(path), path, path);
  }
});

test('forbidden Windows characters fail in any segment', () => {
  for (const path of [
    'Plan: Q4.md',
    'what?.md',
    'star*.md',
    'pipe|x.md',
    'lt<gt>.md',
    'quote"x.md',
    'ctrl' + String.fromCharCode(1) + '.md',
    'bad:folder/note.md',
    'folder/bad?.md',
  ]) {
    assert.throws(() => validatePortableNotePath(path), isInvalidPathError, path);
  }
});

test('segments ending with a dot or a space fail; dots and spaces inside are fine', () => {
  for (const path of ['Plan./note.md', 'Plan /note.md', 'note.md ']) {
    assert.throws(() => validatePortableNotePath(path), isInvalidPathError, path);
  }
  assert.equal(validatePortableNotePath('Plan.v2/note.md'), 'Plan.v2/note.md');
  assert.equal(validatePortableNotePath('Plan Q4.md'), 'Plan Q4.md');
});

test('reserved Windows names fail even with an extension, in any segment', () => {
  for (const path of ['CON.md', 'con.md', 'NUL.md', 'com1.md', 'LPT9.md', 'con/note.md', 'folder/NUL.md']) {
    assert.throws(() => validatePortableNotePath(path), isInvalidPathError, path);
  }
  assert.equal(validatePortableNotePath('Console.md'), 'Console.md');
  assert.equal(validatePortableNotePath('console/note.md'), 'console/note.md');
});

test('absolute paths, backslashes, traversal, dot and hidden segments, and empty segments fail', () => {
  for (const path of [
    '/note.md',
    '/a/b.md',
    'C:/note.md',
    'a\\b.md',
    '..\\note.md',
    '../note.md',
    'a/../note.md',
    '..',
    './note.md',
    'a/./note.md',
    '.note.md',
    '.git/config.md',
    'a/.hidden.md',
    'note.md/',
    'folder/',
    'a//note.md',
  ]) {
    assert.throws(() => validatePortableNotePath(path), isInvalidPathError, path);
  }
});

test('paths without the lowercase .md suffix fail', () => {
  for (const path of ['note', 'note.txt', 'note.md.bak', 'note.MD', 'folder/note.txt']) {
    assert.throws(() => validatePortableNotePath(path), isInvalidPathError, path);
  }
});

test('empty and non-string input fails', () => {
  for (const input of ['', '   ', ' ', null, undefined, 42, {}, ['note.md']]) {
    assert.throws(() => validatePortableNotePath(input), isInvalidPathError, String(input));
  }
});

test('segment length is counted in UTF-8 bytes with a 200-byte boundary', () => {
  // Cyrillic weighs two bytes per character, as in the Local file-name rules.
  const cyrillicFit = `${'а'.repeat(100)}/note.md`;
  assert.equal(Buffer.byteLength('а'.repeat(100), 'utf8'), 200);
  assert.equal(validatePortableNotePath(cyrillicFit), cyrillicFit);
  assert.throws(() => validatePortableNotePath(`${'а'.repeat(101)}/note.md`), isInvalidPathError);
  const asciiFit = `${'a'.repeat(200)}/note.md`;
  assert.equal(validatePortableNotePath(asciiFit), asciiFit);
  assert.throws(() => validatePortableNotePath(`${'a'.repeat(201)}/note.md`), isInvalidPathError);
  // The note segment itself, including the .md suffix.
  const noteFit = `${'a'.repeat(197)}.md`;
  assert.equal(Buffer.byteLength(noteFit, 'utf8'), 200);
  assert.equal(validatePortableNotePath(noteFit), noteFit);
  assert.throws(() => validatePortableNotePath(`${'a'.repeat(198)}.md`), isInvalidPathError);
});

test('whole-path length is counted in UTF-8 bytes with a 1024-byte boundary', () => {
  const segments = [
    'a'.repeat(200),
    'a'.repeat(200),
    'a'.repeat(200),
    'a'.repeat(200),
    'a'.repeat(200),
    `${'a'.repeat(16)}.md`,
  ];
  const exactFit = segments.join('/');
  assert.equal(Buffer.byteLength(exactFit, 'utf8'), 1024);
  assert.equal(validatePortableNotePath(exactFit), exactFit);

  const oneOver = [...segments.slice(0, 5), `${'a'.repeat(17)}.md`].join('/');
  assert.equal(Buffer.byteLength(oneOver, 'utf8'), 1025);
  assert.throws(() => validatePortableNotePath(oneOver), isInvalidPathError);

  // One Cyrillic character adds a byte without adding a character: the limit
  // counts UTF-8 bytes, not string length.
  const cyrillic = [...segments.slice(0, 5), `а${'a'.repeat(15)}.md`].join('/');
  assert.equal(cyrillic.length, exactFit.length);
  assert.equal(Buffer.byteLength(cyrillic, 'utf8'), 1025);
  assert.throws(() => validatePortableNotePath(cyrillic), isInvalidPathError);
});

test('the failure never echoes the input', () => {
  const input = 'private/../../etc/passwd.md';
  assert.throws(
    () => validatePortableNotePath(input),
    (err) => {
      assert.ok(isInvalidPathError(err));
      assert.ok(!err.message.includes('private'));
      assert.ok(!err.message.includes('passwd'));
      assert.ok(!String(err.detail).includes('private'));
      assert.ok(!String(err.code).includes('private'));
      return true;
    },
  );
});
