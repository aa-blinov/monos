import test from 'node:test';
import assert from 'node:assert/strict';
import { TREE_NOTE_PATHS_DRAG_TYPE, writeNoteDragPayload, readNoteDragPayload } from './drag-payload.js';

// The drop side is a DOM API, so a stand-in that only records what was written is enough.
function fakeTransfer(initial = {}) {
  const store = { ...initial };
  return {
    effectAllowed: '',
    setData(type, value) { store[type] = String(value); },
    getData(type) { return store[type] ?? ''; },
    store,
  };
}

test('TREE_NOTE_PATHS_DRAG_TYPE — стабильная константа для контракта перетаскивания', () => {
  assert.equal(TREE_NOTE_PATHS_DRAG_TYPE, 'application/x-monos-note-paths');
});

test('writeNoteDragPayload кладёт первый путь в text/plain и весь список в тип', () => {
  const transfer = fakeTransfer();
  writeNoteDragPayload(transfer, ['notes/A.md', 'notes/B.md']);

  assert.equal(transfer.store['text/plain'], 'notes/A.md');
  assert.deepEqual(JSON.parse(transfer.store[TREE_NOTE_PATHS_DRAG_TYPE]), ['notes/A.md', 'notes/B.md']);
  assert.equal(transfer.effectAllowed, 'copyMove');
});

test('writeNoteDragPayload убирает повторы и пустые пути, иначе перенос схлопнется', () => {
  const transfer = fakeTransfer();
  writeNoteDragPayload(transfer, ['notes/A.md', '', 'notes/A.md', null, 'notes/B.md']);

  assert.deepEqual(JSON.parse(transfer.store[TREE_NOTE_PATHS_DRAG_TYPE]), ['notes/A.md', 'notes/B.md']);
});

test('writeNoteDragPayload с пустым списком не пишет ничего и не ставит effectAllowed', () => {
  const transfer = fakeTransfer();
  writeNoteDragPayload(transfer, []);

  assert.deepEqual(transfer.store, {});
  assert.equal(transfer.effectAllowed, '');
});

test('writeNoteDragPayload принимает effectAllowed: папка двигается, заметка копируется', () => {
  const transfer = fakeTransfer();
  writeNoteDragPayload(transfer, ['notes/Folder'], 'move');
  assert.equal(transfer.effectAllowed, 'move');
});

test('readNoteDragPayload читает список, а не только первый путь', () => {
  const transfer = fakeTransfer();
  writeNoteDragPayload(transfer, ['notes/A.md', 'notes/B.md']);

  assert.deepEqual(readNoteDragPayload(transfer, 'ignored'), ['notes/A.md', 'notes/B.md']);
});

test('readNoteDragPayload падает на старый payload только с text/plain, а не теряет перенос', () => {
  const transfer = fakeTransfer({ 'text/plain': 'notes/Legacy.md' });

  assert.deepEqual(readNoteDragPayload(transfer, 'notes/Legacy.md'), ['notes/Legacy.md']);
});

test('readNoteDragPayload не падает на битом JSON', () => {
  const transfer = fakeTransfer({ [TREE_NOTE_PATHS_DRAG_TYPE]: 'not json' });

  assert.deepEqual(readNoteDragPayload(transfer, 'notes/Fallback.md'), ['notes/Fallback.md']);
});

test('readNoteDragPayload на перетаскивании не нашего отдаёт пустой список', () => {
  const transfer = fakeTransfer({ 'text/plain': 'https://example.com' });

  assert.deepEqual(readNoteDragPayload(transfer, 'https://example.com'), ['https://example.com']);
  assert.deepEqual(readNoteDragPayload(transfer, ''), []);
});

test('круг: записали — прочитали то же самое', () => {
  const paths = ['notes/One.md', 'notes/Two.md', 'notes/Three.md'];
  const transfer = fakeTransfer();
  writeNoteDragPayload(transfer, paths);

  assert.deepEqual(readNoteDragPayload(transfer, transfer.getData('text/plain')), paths);
});

// Merged from drag-data.test.js
import { NOTE_LINK_DRAG_TYPE, noteLinkLabel, noteLinkPayload, wikiLinkForNote } from './drag-payload.js';

test('NOTE_LINK_DRAG_TYPE — стабильная константа для drag-n-drop контракта', () => {
  assert.equal(NOTE_LINK_DRAG_TYPE, 'application/x-monos-note-link');
});

test('noteLinkLabel: приоритет name над path, strip .md', () => {
  assert.equal(noteLinkLabel({ name: 'My Note', path: 'a/b/My Note.md' }), 'My Note');
  assert.equal(noteLinkLabel({ path: 'a/b/Other.md' }), 'Other');
  assert.equal(noteLinkLabel({}), '');
});

test('noteLinkPayload собирает path + label', () => {
  const note = { name: 'Plan', path: 'notes/Work/Plan.md' };
  assert.deepEqual(noteLinkPayload(note), { path: 'notes/Work/Plan.md', name: 'Plan' });
  // пустой/безымянный note → пустой payload
  assert.deepEqual(noteLinkPayload({}), { path: '', name: '' });
  assert.deepEqual(noteLinkPayload(null), { path: '', name: '' });
});

test('wikiLinkForNote формирует [[Title]]', () => {
  assert.equal(wikiLinkForNote({ name: 'Plan', path: 'Work/Plan.md' }), '[[Plan]]');
  assert.equal(wikiLinkForNote({}), '');
});

