import test from 'node:test';
import assert from 'node:assert/strict';
import {
  insertImageFile,
  handlePaste,
  draggedNotePayload,
  insertTextAtDropPosition,
  insertPdfFile,
  insertAttachedFile,
  droppedFilePath,
  dragKind,
  handleDrop,
} from './rich-editor-clipboard.js';
import { NOTE_LINK_DRAG_TYPE } from './drag-payload.js';

function fakeEditor(pos = 7) {
  const calls = [];
  const chain = {
    focus: () => chain,
    setTextSelection: (p) => { calls.push(['setTextSelection', p]); return chain; },
    insertContent: (content) => { calls.push(['insertContent', content]); return chain; },
    run: () => { calls.push(['run']); },
  };
  return {
    calls,
    chain: () => chain,
    view: { posAtCoords: () => (pos == null ? null : { pos }) },
  };
}

const inserted = (editor) => editor.calls.filter(([name]) => name === 'insertContent').map(([, content]) => content);

test('insertImageFile вкладывает картинку абзацем с экранированным путём', async () => {
  const editor = fakeEditor();
  const ok = await insertImageFile(editor, { name: 'my pic.png' }, async () => ({ relativePath: 'notes/my pic.png', name: 'my pic.png' }));
  assert.equal(ok, true);
  const [content] = inserted(editor);
  assert.equal(content.type, 'paragraph');
  // Пробелы экранированы: markdown-ссылка не может их держать.
  assert.deepEqual(content.content[0].attrs, { src: 'notes/my%20pic.png', alt: 'my pic' });
});

test('insertImageFile отказывается без загрузки и без пути', async () => {
  const editor = fakeEditor();
  assert.equal(await insertImageFile(editor, { name: 'a.png' }, null), false);
  assert.equal(await insertImageFile(editor, { name: 'a.png' }, async () => ({})), false);
  assert.equal(inserted(editor).length, 0);
});

test('paste картинки предпочтительнее текста и гасит событие', async () => {
  const editor = fakeEditor();
  let prevented = false;
  const event = {
    clipboardData: {
      files: [{ type: 'image/png', name: 'shot.png' }],
      getData: () => '',
    },
    preventDefault: () => { prevented = true; },
  };
  await handlePaste(editor, event, { onImageFile: async () => ({ relativePath: 'notes/shot.png', name: 'shot.png' }) });
  assert.equal(prevented, true);
  assert.equal(inserted(editor).length, 1);
});

test('paste markdown размечается в блоки редактора', async () => {
  const editor = fakeEditor();
  let prevented = false;
  const event = {
    clipboardData: {
      files: [],
      types: ['text/plain'],
      getData: (type) => (type === 'text/plain' ? '# Title\n\ntext **bold**\n' : ''),
    },
    preventDefault: () => { prevented = true; },
  };
  await handlePaste(editor, event, { onImageFile: async () => null });
  assert.equal(prevented, true);
  const [content] = inserted(editor);
  assert.ok(Array.isArray(content) && content.length > 0);
});

test('paste пустого текста ничего не делает и не гасит событие', async () => {
  const editor = fakeEditor();
  let prevented = false;
  const event = {
    clipboardData: { files: [], types: ['text/plain'], getData: () => '' },
    preventDefault: () => { prevented = true; },
  };
  await handlePaste(editor, event, { onImageFile: async () => null });
  assert.equal(prevented, false);
  assert.equal(inserted(editor).length, 0);
});

test('draggedNotePayload разбирает JSON и прощает битую строку', () => {
  const json = JSON.stringify({ path: 'notes/A.md', name: 'A' });
  assert.deepEqual(draggedNotePayload({ getData: () => json }), { path: 'notes/A.md', name: 'A' });
  assert.equal(draggedNotePayload({ getData: () => 'not json' }), null);
  assert.equal(draggedNotePayload({ getData: () => '' }), null);
  assert.equal(draggedNotePayload(null), null);
});

test('вставка в позицию броска ставит каретку туда, без координат — в текущую', () => {
  const editor = fakeEditor(7);
  assert.equal(insertTextAtDropPosition(editor, { clientX: 10, clientY: 20 }, '[[A]]'), true);
  assert.deepEqual(editor.calls.map(([name]) => name), ['setTextSelection', 'insertContent', 'run']);
  assert.equal(editor.calls[0][1], 7);
  assert.equal(editor.calls[1][1], '[[A]]');

  const noCoords = fakeEditor();
  insertTextAtDropPosition(noCoords, {}, 'text');
  assert.deepEqual(noCoords.calls.map(([name]) => name), ['insertContent', 'run']);
});

test('pdf сначала прикрепляется, потом вставляется эмбедом в место броска', async () => {
  const editor = fakeEditor(3);
  const ok = await insertPdfFile(editor, { name: 'd.pdf', type: 'application/pdf' }, { clientX: 1, clientY: 2 }, async () => ({ name: 'd.pdf', relativePath: 'notes/_attachments/d.pdf' }));
  assert.equal(ok, true);
  const [content] = inserted(editor);
  assert.equal(content.type, 'pdfEmbed');
  assert.deepEqual(content.attrs, { name: 'd.pdf', src: 'notes/_attachments/d.pdf' });
});

test('фильм сначала прикрепляется, потом становится карточкой в месте броска', async () => {
  const editor = fakeEditor(2);
  const ok = await insertAttachedFile(editor, { name: 'Trip.mp4', type: 'video/mp4' }, { clientX: 1, clientY: 2 },
    async () => ({ name: 'Trip.mp4', relativePath: '_attachments/Trip.mp4' }));
  assert.equal(ok, true);
  const [content] = inserted(editor);
  assert.equal(content.type, 'fileAttachment');
  assert.deepEqual(content.attrs, { name: 'Trip.mp4', src: '_attachments/Trip.mp4' });
});

test('drop фильма идёт карточкой, drop PDF — рамкой, а drop заметки не копирует её', async () => {
  const drop = async (file) => {
    const editor = fakeEditor();
    const flags = [];
    await handleDrop(editor, {
      dataTransfer: { files: [file], getData: () => '' },
      clientX: 1,
      clientY: 1,
      preventDefault: () => flags.push('prevent'),
      stopPropagation: () => {},
    }, { onDocumentFile: async (item) => ({ name: item.name, relativePath: `_attachments/${item.name}` }) });
    return { type: inserted(editor)[0]?.type, flags };
  };
  assert.equal((await drop({ name: 'Trip.mp4', type: 'video/mp4' })).type, 'fileAttachment');
  assert.equal((await drop({ name: 'Spec.pdf', type: 'application/pdf' })).type, 'pdfEmbed');
  const note = await drop({ name: 'Plan.md', type: 'text/markdown' });
  assert.equal(note.type, undefined, 'заметка открывается окном, а не копируется вложением');
  assert.deepEqual(note.flags, [], 'событие остаётся общему обработчику окна');
});

test('dragKind различает ссылку заметки, файл и ничего', () => {
  const noteDrag = { getData: (type) => (type === NOTE_LINK_DRAG_TYPE ? JSON.stringify({ path: 'notes/A.md', name: 'A' }) : ''), files: [] };
  assert.equal(dragKind(noteDrag), 'note');
  assert.equal(dragKind({ files: [{ type: 'image/png' }], getData: () => '' }), 'file');
  assert.equal(dragKind({ files: [{ type: 'application/pdf' }], getData: () => '' }), 'file');
  assert.equal(dragKind({ files: [], getData: () => '' }), null);
});

test('drop ссылки заметки гасит событие, снимает подсветку и вставляет [[имя]]', async () => {
  const editor = fakeEditor(5);
  const flags = [];
  const event = {
    dataTransfer: {
      files: [],
      getData: (type) => (type === NOTE_LINK_DRAG_TYPE ? JSON.stringify({ path: 'notes/A.md', name: 'A' }) : ''),
    },
    clientX: 10,
    clientY: 10,
    preventDefault: () => flags.push('prevent'),
    stopPropagation: () => flags.push('stop'),
  };
  const dragging = [];
  await handleDrop(editor, event, { setDragging: (value) => dragging.push(value) });
  assert.deepEqual(flags, ['prevent', 'stop']);
  assert.deepEqual(dragging, [false]);
  assert.deepEqual(inserted(editor), ['[[A]]']);
});

test('⌥+drop оставляет путь, а не копирует файл', async () => {
  const editor = fakeEditor();
  const flags = [];
  await handleDrop(editor, {
    altKey: true,
    dataTransfer: { files: [{ name: 'Trip.mp4', type: 'video/mp4' }], getData: () => '' },
    clientX: 4,
    clientY: 4,
    preventDefault: () => flags.push('prevent'),
    stopPropagation: () => {},
  }, {
    onDocumentFile: async () => { throw new Error('a copy must not be made'); },
    pathForFile: () => '/Volumes/Disk/Trip.mp4',
  });
  assert.deepEqual(flags, ['prevent']);
  assert.equal(inserted(editor)[0], '/Volumes/Disk/Trip.mp4');
});

test('droppedFilePath: путь берётся только с ⌥, только от оболочки и только строкой', () => {
  const file = { name: 'a.pdf' };
  assert.equal(droppedFilePath(file, { altKey: true }, () => '/Users/me/a.pdf'), '/Users/me/a.pdf');
  assert.equal(droppedFilePath(file, {}, () => '/Users/me/a.pdf'), '', 'без ⌥ файл копируется');
  assert.equal(droppedFilePath(file, { altKey: true }, null), '', 'в браузере пути не узнать');
  assert.equal(droppedFilePath(null, { altKey: true }, () => '/x'), '');
  assert.equal(droppedFilePath(file, { altKey: true }, () => { throw new Error('nope'); }), '');
});

// Merged from rich-editor-paste.test.js
import { markdownTextFromClipboard } from './rich-editor-clipboard.js';

function makeDt(types) {
  return {
    types: Object.freeze(types),
    getData: (type) => (types.includes(type) ? `payload-for-${type}` : ''),
  };
}

test('markdownTextFromClipboard: text/markdown имеет наивысший приоритет', () => {
  const dt = makeDt(['text/markdown', 'text/plain']);
  assert.equal(markdownTextFromClipboard(dt), 'payload-for-text/markdown');
});

test('markdownTextFromClipboard: text/plain с markdown-паттерном принимается', () => {
  // text/html отсутствует, text/plain содержит markdown-маркеры
  const dt = makeDt(['text/plain']);
  dt.getData = (type) => (type === 'text/plain' ? '# heading\n- list item' : '');
  const result = markdownTextFromClipboard(dt);
  assert.match(result, /# heading/);
});

test('markdownTextFromClipboard: text/html в типах → пустая строка (rich paste)', () => {
  const dt = makeDt(['text/html', 'text/plain']);
  dt.getData = (type) => (type === 'text/plain' ? '# markdown' : '');
  // text/html присутствует → rich paste, markdownTextFromClipboard возвращает ''
  assert.equal(markdownTextFromClipboard(dt), '');
});

test('markdownTextFromClipboard: толерантен к null/undefined', () => {
  assert.equal(markdownTextFromClipboard(null), '');
  assert.equal(markdownTextFromClipboard(undefined), '');
});

test('markdownTextFromClipboard: text/plain без markdown-маркеров → пустая строка', () => {
  const dt = makeDt(['text/plain']);
  dt.getData = (type) => (type === 'text/plain' ? 'just plain text' : '');
  assert.equal(markdownTextFromClipboard(dt), '');
});

