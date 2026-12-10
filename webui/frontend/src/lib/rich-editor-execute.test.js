import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSlashCommandWith, selectWikiSuggestionWith } from './rich-editor-execute.js';

function fakeMenu(from = 2) {
  const calls = [];
  return {
    calls,
    from,
    close() { calls.push(['close']); this.from = null; },
    setActiveIndex(index) { calls.push(['setActiveIndex', index]); },
  };
}

function makeSlash(overrides = {}) {
  const calls = [];
  const result = executeSlashCommandWith({
    command: { id: 'table', run: () => calls.push(['run']) },
    menu: fakeMenu(2),
    caretFrom: 6,
    hasEditor: true,
    deleteRange: (from, to) => calls.push(['deleteRange', from, to]),
    deleteSlashTrigger: () => calls.push(['deleteSlashTrigger']),
    ...overrides,
  });
  return { result, calls };
}

test('executeSlashCommand без команды не трогает ничего — меню остаётся открытым', () => {
  const menu = fakeMenu();
  const calls = [];
  const result = executeSlashCommandWith({
    command: null,
    menu,
    caretFrom: 6,
    hasEditor: true,
    deleteRange: () => calls.push(['deleteRange']),
    deleteSlashTrigger: () => calls.push(['deleteSlashTrigger']),
  });
  assert.equal(result, false);
  assert.deepEqual(menu.calls, []);
  assert.deepEqual(calls, []);
});

test('executeSlashCommand захватывает триггер до закрытия и удаляет весь запрос, а не только слэш', () => {
  const menu = fakeMenu(2);
  const calls = [];
  const result = executeSlashCommandWith({
    command: { id: 'table', run: () => calls.push(['run']) },
    menu,
    caretFrom: 6,
    hasEditor: true,
    deleteRange: (from, to) => calls.push(['deleteRange', from, to]),
    deleteSlashTrigger: () => calls.push(['deleteSlashTrigger']),
  });
  assert.equal(result, true);
  // close() обнулил menu.from — удаление всё равно идёт от захваченного 2.
  assert.deepEqual(calls, [['deleteRange', 2, 6], ['run']]);
  assert.deepEqual(menu.calls, [['close'], ['setActiveIndex', 0]]);
});

test('executeSlashCommand без известного триггера удаляет только слэш перед кареткой', () => {
  const { result, calls } = makeSlash({ menu: fakeMenu(null), caretFrom: 3 });
  assert.equal(result, true);
  assert.deepEqual(calls, [['deleteSlashTrigger'], ['run']]);
});

test('executeSlashCommand при каретке на триггере откатывается к удалению слэша', () => {
  const { calls } = makeSlash({ menu: fakeMenu(4), caretFrom: 4 });
  assert.deepEqual(calls, [['deleteSlashTrigger'], ['run']]);
});

test('executeSlashCommand без редактора всё равно закрывает меню и сбрасывает индекс, но не пишет', () => {
  const menu = fakeMenu(2);
  const calls = [];
  const result = executeSlashCommandWith({
    command: { id: 'table', run: () => calls.push(['run']) },
    menu,
    caretFrom: 6,
    hasEditor: false,
    deleteRange: () => calls.push(['deleteRange']),
    deleteSlashTrigger: () => calls.push(['deleteSlashTrigger']),
  });
  assert.equal(result, true);
  assert.deepEqual(menu.calls, [['close'], ['setActiveIndex', 0]]);
  assert.deepEqual(calls, []);
});

const docOf = (text) => ({ content: { size: text.length }, textBetween: (from, to) => text.slice(from, to) });

function makeWiki(overrides = {}) {
  const calls = [];
  const result = selectWikiSuggestionWith({
    suggestion: { name: 'Plan' },
    range: { from: 0, to: 4 },
    doc: docOf('[[pl'),
    hasEditor: true,
    replaceRange: (selection) => calls.push(['replace', selection]),
    closeSuggestions: () => calls.push(['close']),
    ...overrides,
  });
  return { result, calls };
}

test('selectWikiSuggestion заменяет набранный диапазон ссылкой и только потом закрывает список', () => {
  const { result, calls } = makeWiki();
  assert.equal(result, true);
  assert.deepEqual(calls, [
    ['replace', { from: 0, to: 4, text: 'Plan]]' }],
    ['close'],
  ]);
});

test('selectWikiSuggestion поглощает уже стоящие закрывающие скобки', () => {
  const { calls } = makeWiki({ doc: docOf('[[pl]]'), range: { from: 0, to: 4 } });
  assert.deepEqual(calls[0], ['replace', { from: 0, to: 6, text: 'Plan]]' }]);
});

test('selectWikiSuggestion без редактора или диапазона не делает ничего', () => {
  for (const overrides of [{ hasEditor: false }, { range: null }]) {
    const { result, calls } = makeWiki(overrides);
    assert.equal(result, false);
    assert.deepEqual(calls, []);
  }
});

test('selectWikiSuggestion без вставляемого текста не заменяет и не закрывает список', () => {
  const { result, calls } = makeWiki({ suggestion: null });
  assert.equal(result, false);
  assert.deepEqual(calls, []);
});
