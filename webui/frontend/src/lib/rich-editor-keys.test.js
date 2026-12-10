import test from 'node:test';
import assert from 'node:assert/strict';
import { editorKeydownAction, editorKeyupAction } from './rich-editor-keys.js';

test('wiki-подсказки забирают свои клавиши первыми', () => {
  const wiki = { wikiOpen: true };
  assert.equal(editorKeydownAction({ ...wiki, key: 'Escape' }), 'close-wiki');
  assert.equal(editorKeydownAction({ ...wiki, key: 'ArrowDown' }), 'wiki-step-down');
  assert.equal(editorKeydownAction({ ...wiki, key: 'ArrowUp' }), 'wiki-step-up');
  assert.equal(editorKeydownAction({ ...wiki, key: 'Enter' }), 'wiki-select');
  assert.equal(editorKeydownAction({ ...wiki, key: 'Tab' }), 'wiki-select');
});

test('приоритет вики над слэшем, когда открыты оба', () => {
  const both = { wikiOpen: true, slashOpen: true };
  assert.equal(editorKeydownAction({ ...both, key: 'Escape' }), 'close-wiki');
  assert.equal(editorKeydownAction({ ...both, key: 'ArrowDown' }), 'wiki-step-down');
  assert.equal(editorKeydownAction({ ...both, key: 'Enter' }), 'wiki-select');
});

test('слэш-меню забирает свои клавиши, когда вики закрыто', () => {
  const slash = { slashOpen: true };
  assert.equal(editorKeydownAction({ ...slash, key: 'Escape' }), 'close-slash');
  assert.equal(editorKeydownAction({ ...slash, key: 'ArrowDown' }), 'slash-step-down');
  assert.equal(editorKeydownAction({ ...slash, key: 'ArrowUp' }), 'slash-step-up');
  assert.equal(editorKeydownAction({ ...slash, key: 'Enter' }), 'slash-execute');
  assert.equal(editorKeydownAction({ ...slash, key: 'Tab' }), 'slash-execute');
});

test('незабранная клавиша проваливается дальше, включая слэш при открытом меню', () => {
  assert.equal(editorKeydownAction({ wikiOpen: true, key: 'a' }), null);
  assert.equal(editorKeydownAction({ slashOpen: true, key: 'a' }), null);
  // Печать '/' при открытом меню: меню не забирает её, срабатывает обычный триггер.
  assert.equal(editorKeydownAction({ wikiOpen: true, slashOpen: true, key: '/' }), 'open-slash');
  assert.equal(editorKeydownAction({ slashOpen: true, key: '/' }), 'open-slash');
});

test('«/» открывает меню только без модификаторов', () => {
  assert.equal(editorKeydownAction({ key: '/' }), 'open-slash');
  assert.equal(editorKeydownAction({ key: '/', metaKey: true }), null);
  assert.equal(editorKeydownAction({ key: '/', ctrlKey: true }), null);
  assert.equal(editorKeydownAction({ key: '/', altKey: true }), null);
  assert.equal(editorKeydownAction({ key: 'Escape' }), null);
  assert.equal(editorKeydownAction({ key: 'Enter' }), null);
});

test('keyup: при открытом слэше любая клавиша освежает запрос, Enter ещё и выполняет', () => {
  assert.equal(editorKeyupAction({ slashOpen: true, key: 'a' }), 'slash-refresh-query');
  assert.equal(editorKeyupAction({ slashOpen: true, key: 'Tab' }), 'slash-refresh-query');
  assert.equal(editorKeyupAction({ slashOpen: true, key: 'Enter' }), 'slash-execute');
  assert.equal(editorKeyupAction({ slashOpen: false, key: 'Enter' }), null);
  assert.equal(editorKeyupAction({ slashOpen: false, key: 'a' }), null);
  assert.equal(editorKeyupAction({ key: 'Enter' }), null);
});
