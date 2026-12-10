import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditorCallbacks, openSlashMenuSequence, slashTriggerPos } from './rich-editor-callbacks.js';

function makeCallbacks(editable = true) {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  const callbacks = createEditorCallbacks({
    isEditable: () => editable,
    noteDirty: record('noteDirty'),
    updateActive: record('updateActive'),
    updateFindState: record('updateFindState'),
    updateSlashQuery: record('updateSlashQuery'),
    updateWikiBar: record('updateWikiBar'),
  });
  return { callbacks, calls };
}

test('onUpdate в редактируемой заметке: dirty первым, затем актив, поиск и запрос слэша — в этом порядке', () => {
  const { callbacks, calls } = makeCallbacks();
  const editor = { id: 'ed' };
  callbacks.onUpdate({ editor });
  assert.deepEqual(calls, [
    ['noteDirty'],
    ['updateActive', editor],
    ['updateFindState'],
    ['updateSlashQuery'],
  ]);
});

test('onUpdate в нередактируемой заметке не делает ничего — ни dirty, ни обновлений', () => {
  const { callbacks, calls } = makeCallbacks(false);
  callbacks.onUpdate({ editor: {} });
  assert.deepEqual(calls, []);
});

test('onSelectionUpdate обновляет актив/поиск/запрос, но никогда не метит dirty', () => {
  const { callbacks, calls } = makeCallbacks();
  const editor = { id: 'ed' };
  callbacks.onSelectionUpdate({ editor });
  assert.deepEqual(calls, [
    ['updateActive', editor],
    ['updateFindState'],
    ['updateSlashQuery'],
  ]);
});

test('транзакция, фокус и блюр одинаково перечитывают вики-бар', () => {
  const { callbacks, calls } = makeCallbacks(false);
  callbacks.onTransaction({ editor: {} });
  callbacks.onFocus({ editor: {} });
  callbacks.onBlur({ editor: {} });
  assert.deepEqual(calls, [['updateWikiBar'], ['updateWikiBar'], ['updateWikiBar']]);
});

test('slashTriggerPos: слэш перед кареткой — его позиция, иначе null', () => {
  assert.equal(slashTriggerPos(1, '/'), 0);
  assert.equal(slashTriggerPos(7, '/'), 6);
  assert.equal(slashTriggerPos(0, '/'), null);
  assert.equal(slashTriggerPos(0, ''), null);
  assert.equal(slashTriggerPos(5, 'a'), null);
  assert.equal(slashTriggerPos(5, ''), null);
});

test('openSlashMenuSequence: открыть у триггера, освежить запрос, затем уложиться на тике', async () => {
  const order = [];
  await openSlashMenuSequence({
    caretFrom: 7,
    charBeforeCaret: '/',
    open: (trigger) => order.push(['open', trigger]),
    refreshQuery: () => order.push(['refresh']),
    settle: async () => { order.push(['settle']); },
  });
  assert.deepEqual(order, [['open', 6], ['refresh'], ['settle']]);
});

test('openSlashMenuSequence без слэша перед кареткой открывает с null-триггером (восстановит запрос)', async () => {
  const seen = [];
  await openSlashMenuSequence({
    caretFrom: 3,
    charBeforeCaret: 'x',
    open: (trigger) => seen.push(trigger),
    refreshQuery: () => {},
    settle: async () => {},
  });
  assert.deepEqual(seen, [null]);
});
