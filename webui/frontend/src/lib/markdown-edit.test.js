import test from 'node:test';
import assert from 'node:assert/strict';
import {
  continueListOnEnter,
  indentLines,
  insertBlock,
  insertLink,
  toggleLinePrefix,
  wrapSelection,
} from './markdown-edit.js';

test('wrapSelection оборачивает, снимает обёртку и вставляет placeholder при пустом выделении', () => {
  const wrapped = wrapSelection('hello world', 6, 11, '**');
  assert.deepEqual(wrapped, { value: 'hello **world**', selectionStart: 8, selectionEnd: 13 });

  const unwrappedOutside = wrapSelection(wrapped.value, wrapped.selectionStart, wrapped.selectionEnd, '**');
  assert.deepEqual(unwrappedOutside, { value: 'hello world', selectionStart: 6, selectionEnd: 11 });

  const unwrappedInside = wrapSelection('hello **world**', 6, 15, '**');
  assert.deepEqual(unwrappedInside, { value: 'hello world', selectionStart: 6, selectionEnd: 11 });

  const empty = wrapSelection('a ', 2, 2, '`', '`', 'code');
  assert.deepEqual(empty, { value: 'a `code`', selectionStart: 3, selectionEnd: 7 });
});

test('toggleLinePrefix переключает заголовки, списки, чекбоксы и цитаты', () => {
  const h2 = toggleLinePrefix('Title', 0, 5, '## ', { replaceHeading: true });
  assert.equal(h2.value, '## Title');
  const h3 = toggleLinePrefix(h2.value, 0, h2.value.length, '### ', { replaceHeading: true });
  assert.equal(h3.value, '### Title');
  const plain = toggleLinePrefix(h3.value, 0, h3.value.length, '### ', { replaceHeading: true });
  assert.equal(plain.value, 'Title');

  const bullet = toggleLinePrefix('one\ntwo', 0, 7, '- ');
  assert.equal(bullet.value, '- one\n- two');
  const unbullet = toggleLinePrefix(bullet.value, 0, bullet.value.length, '- ');
  assert.equal(unbullet.value, 'one\ntwo');

  const num = toggleLinePrefix('a\nb', 0, 3, '', { numbered: true });
  assert.equal(num.value, '1. a\n2. b');
  const unnum = toggleLinePrefix(num.value, 0, num.value.length, '', { numbered: true });
  assert.equal(unnum.value, 'a\nb');

  const task = toggleLinePrefix('todo', 2, 2, '- [ ] ');
  assert.equal(task.value, '- [ ] todo');
  assert.equal(toggleLinePrefix(task.value, 6, 6, '- [ ] ').value, 'todo');

  const quote = toggleLinePrefix('line', 0, 4, '> ');
  assert.equal(quote.value, '> line');
});

test('insertLink и insertBlock вставляют ссылку, код, разделитель и таблицу', () => {
  const link = insertLink('see docs', 4, 8);
  assert.equal(link.value, 'see [docs](https://)');
  assert.equal(link.value.slice(link.selectionStart, link.selectionEnd), 'https://');

  const code = insertBlock('intro', 5, 5, 'codeBlock');
  assert.equal(code.value, 'intro\n\n```\n\n```');

  const hr = insertBlock('top\n', 4, 4, 'hr');
  assert.equal(hr.value, 'top\n\n---');

  const table = insertBlock('', 0, 0, 'table', { col1: 'Имя', col2: 'Значение' });
  assert.equal(table.value, '| Имя | Значение |\n| --- | --- |\n|  |  |');
  assert.equal(table.value.slice(table.selectionStart, table.selectionEnd), 'Имя');
});

test('indentLines добавляет и убирает 2 пробела', () => {
  const indented = indentLines('a\nb', 0, 3);
  assert.equal(indented.value, '  a\n  b');
  const outdented = indentLines(indented.value, 0, indented.value.length, { outdent: true });
  assert.equal(outdented.value, 'a\nb');
});

test('continueListOnEnter продолжает списки и выходит из пустого пункта', () => {
  assert.equal(continueListOnEnter('plain', 5, 5), null);
  assert.equal(continueListOnEnter('- item', 0, 3), null);

  const bullet = continueListOnEnter('- item', 6, 6);
  assert.equal(bullet.value, '- item\n- ');

  const task = continueListOnEnter('  - [x] done', 12, 12);
  assert.equal(task.value, '  - [x] done\n  - [ ] ');

  const ordered = continueListOnEnter('2. second', 9, 9);
  assert.equal(ordered.value, '2. second\n3. ');

  const exited = continueListOnEnter('intro\n- ', 8, 8);
  assert.equal(exited.value, 'intro\n');
  assert.equal(exited.selectionStart, 6);
});
