import assert from 'node:assert/strict';
import test from 'node:test';
import { folderOfNote, groupNotesByFolder } from './board-groups.js';

test('папка заметки — её место в папке заметок', () => {
  assert.equal(folderOfNote({ path: 'notes/Работа/План.md' }), 'Работа');
  assert.equal(folderOfNote({ path: 'notes/Работа/Клиенты/Письмо.md' }), 'Работа/Клиенты');
  assert.equal(folderOfNote({ path: 'notes/Идеи.md' }), '');
  assert.equal(folderOfNote({}), '');
});

test('заметки ложатся под заголовок своей папки, папки — по названию', () => {
  const notes = [
    { path: 'notes/Работа/План.md' },
    { path: 'notes/Дом/Список.md' },
    { path: 'notes/Работа/Отчёт.md' },
  ];
  const groups = groupNotesByFolder(notes, { noFolder: 'Без папки' });
  assert.deepEqual(groups.map((group) => group.label), ['Дом', 'Работа']);
  assert.deepEqual(groups[1].notes.map((note) => note.path), ['notes/Работа/План.md', 'notes/Работа/Отчёт.md']);
});

test('заметки без папки закрывают доску и названы словами', () => {
  const groups = groupNotesByFolder([{ path: 'notes/Идеи.md' }, { path: 'notes/Дом/Список.md' }], { noFolder: 'Без папки' });
  assert.deepEqual(groups.map((group) => group.label), ['Дом', 'Без папки']);
  assert.equal(groups.at(-1)?.id, 'no-folder');
});

test('вложенная папка называется целым путём, а не последней частью', () => {
  const groups = groupNotesByFolder([{ path: 'notes/Работа/Клиенты/Письмо.md' }], { noFolder: 'Без папки' });
  assert.equal(groups[0].label, 'Работа/Клиенты');
});

test('пустой список не рождает пустых заголовков', () => {
  assert.deepEqual(groupNotesByFolder([], { noFolder: 'Без папки' }), []);
  assert.deepEqual(groupNotesByFolder(null, { noFolder: 'Без папки' }), []);
});
