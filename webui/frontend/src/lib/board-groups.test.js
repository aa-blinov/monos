import assert from 'node:assert/strict';
import test from 'node:test';
import {
  boardFoldersAt,
  folderBreadcrumbs,
  folderOfNote,
  groupNotesByFolder,
  hasAnyFolders,
  normalizeBoardFolder,
  parentBoardFolder,
} from './board-groups.js';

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

test('normalizeBoardFolder, parentBoardFolder и folderBreadcrumbs безопасно обрабатывают пути', () => {
  assert.equal(normalizeBoardFolder('notes/Обо мне//Книга/'), 'Обо мне/Книга');
  assert.equal(normalizeBoardFolder('../secret'), '');
  assert.equal(normalizeBoardFolder(''), '');
  assert.equal(parentBoardFolder('Обо мне/Книга'), 'Обо мне');
  assert.equal(parentBoardFolder('Обо мне'), '');
  assert.deepEqual(
    folderBreadcrumbs('Daily/2027', (top) => (top === 'Daily' ? 'Ежедневник' : top)),
    [
      { path: 'Daily', name: 'Ежедневник' },
      { path: 'Daily/2027', name: '2027' },
    ],
  );
});

test('boardFoldersAt и hasAnyFolders собирают вложенные папки, рекурсивные счётчики и превью', () => {
  const tree = {
    path: 'notes',
    name: 'notes',
    is_dir: true,
    children: [
      {
        path: 'notes/Work',
        name: 'Work',
        is_dir: true,
        icon: 'briefcase',
        color: '#4d8f75',
        children: [
          {
            path: 'notes/Work/Sub',
            name: 'Sub',
            is_dir: true,
            children: [
              { path: 'notes/Work/Sub/Deep.md', name: 'Deep.md', is_dir: false, metadata: { title: 'Deep Note' } },
            ],
          },
          { path: 'notes/Work/Alpha.md', name: 'Alpha.md', is_dir: false, metadata: { title: 'Alpha' } },
        ],
      },
      { path: 'notes/Loose.md', name: 'Loose.md', is_dir: false, metadata: { title: 'Loose' } },
    ],
  };

  assert.equal(hasAnyFolders(tree), true);
  assert.equal(hasAnyFolders({ children: [{ is_dir: false }] }), false);

  const root = boardFoldersAt(tree, '', (top) => (top === 'Work' ? 'Работа' : top));
  assert.equal(root.exists, true);
  assert.equal(root.folders.length, 1);
  assert.deepEqual(root.folders[0], {
    path: 'Work',
    fullPath: 'notes/Work',
    name: 'Работа',
    icon: 'briefcase',
    color: '#4d8f75',
    subfolderCount: 1,
    noteCount: 2,
    previewItems: ['Sub', 'Alpha', 'Deep Note'],
  });

  const nested = boardFoldersAt(tree, 'Work');
  assert.equal(nested.exists, true);
  assert.equal(nested.folders.length, 1);
  assert.equal(nested.folders[0].path, 'Work/Sub');
  assert.equal(nested.folders[0].noteCount, 1);
  assert.deepEqual(nested.folders[0].previewItems, ['Deep Note']);
  assert.equal(boardFoldersAt(tree, 'Missing').exists, false);
});
