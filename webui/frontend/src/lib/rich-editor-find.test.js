import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { search } from 'prosemirror-search';
import { findStateFromMatches, findStateOf, applyFindTermTo, stepFindIn, replaceCurrentIn, replaceAllIn, replaceInPlainText, findPositionLabel, createFindPanelController } from './rich-editor-find.js';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    text: { group: 'inline' },
  },
});

// A view-shaped shell over a real EditorState: dispatch applies the transaction, exactly as a
// mounted editor's view does, but no DOM is involved.
function makeView(text, selection) {
  const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  let state = EditorState.create({ doc, plugins: [search({})], selection });
  return {
    get state() { return state; },
    dispatch(tr) { state = state.apply(tr); },
  };
}

const TEXT = 'команда и ещё команда';

test('findStateFromMatches считает совпадения и позицию selection среди них', () => {
  const matches = [
    { from: 1, to: 8 },
    { from: 14, to: 21 },
    { from: 22, to: 29 },
  ];
  assert.deepEqual(findStateFromMatches(matches, { from: 14, to: 21 }), { total: 3, at: 2 });
  assert.deepEqual(findStateFromMatches(matches, { from: 0, to: 0 }), { total: 3, at: 0 });
  assert.deepEqual(findStateFromMatches([], { from: 0, to: 0 }), { total: 0, at: 0 });
  assert.deepEqual(findStateFromMatches(null, { from: 0, to: 0 }), { total: 0, at: 0 });
});

test('применение термина находит совпадения, шаг ходит по кругу', () => {
  const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: TEXT }] }] });
  const view = makeView(TEXT, TextSelection.create(doc, 1, 8));
  assert.deepEqual(applyFindTermTo(view, 'команда'), { total: 2, at: 1 });
  assert.deepEqual(stepFindIn(view, false, 'команда'), { total: 2, at: 2 });
  assert.deepEqual(stepFindIn(view, false, 'команда'), { total: 2, at: 1 });
  assert.deepEqual(stepFindIn(view, true, 'команда'), { total: 2, at: 2 });
});

test('findStateOf читает текущее состояние; очистка термина обнуляет счётчик', () => {
  const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: TEXT }] }] });
  const view = makeView(TEXT, TextSelection.create(doc, 1));
  assert.deepEqual(findStateOf(view), { total: 0, at: 0 });
  applyFindTermTo(view, 'команда');
  assert.deepEqual(findStateOf(view), { total: 2, at: 0 });
  assert.deepEqual(applyFindTermTo(view, ''), { total: 0, at: 0 });
});

test('без вида или термина — null и никакого dispatch', () => {
  const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: TEXT }] }] });
  const view = makeView(TEXT, TextSelection.create(doc, 1));
  assert.equal(findStateOf(null), null);
  assert.equal(applyFindTermTo(null, 'команда'), null);
  assert.equal(stepFindIn(view, false, ''), null);
  assert.equal(stepFindIn(null, false, 'команда'), null);
});

test('findPositionLabel делегирует формат счётчика', () => {
  assert.equal(findPositionLabel(2, 5, (at, total) => `${at} of ${total}`), '2 of 5');
  assert.equal(findPositionLabel(0, 0, (at, total) => `${at}/${total}`), '0/0');
});

test('контроллер панели поиска: open/close переходы и сброс счётчика при закрытии', () => {
  const ctl = createFindPanelController();
  assert.deepEqual(ctl.state, { open: false, term: '', total: 0, at: 0, notePath: '' });
  ctl.open();
  assert.equal(ctl.state.open, true);
  ctl.setTerm('команда');
  ctl.applyState({ total: 3, at: 2 });
  assert.equal(ctl.state.term, 'команда');
  assert.equal(ctl.state.total, 3);
  assert.equal(ctl.state.at, 2);
  ctl.close();
  assert.deepEqual(ctl.state, { open: false, term: '', total: 0, at: 0, notePath: '' });
});

test('контроллер панели поиска: syncNotePath сообщает смену заметки один раз, close её не трогает', () => {
  const ctl = createFindPanelController();
  assert.equal(ctl.syncNotePath('notes/A.md'), true);
  assert.equal(ctl.syncNotePath('notes/A.md'), false);
  ctl.open();
  ctl.setTerm('x');
  ctl.close();
  assert.equal(ctl.state.notePath, 'notes/A.md');
  assert.equal(ctl.syncNotePath('notes/B.md'), true);
});

test('контроллер панели поиска: подписка видит переходы, повторные setTerm/applyState молчат', () => {
  const ctl = createFindPanelController();
  const seen = [];
  const unsubscribe = ctl.subscribe((state) => seen.push(state.open));
  ctl.open();
  ctl.open();
  ctl.setTerm('a');
  ctl.setTerm('a');
  ctl.applyState({ total: 1, at: 1 });
  ctl.applyState({ total: 1, at: 1 });
  ctl.close();
  unsubscribe();
  ctl.open();
  assert.deepEqual(seen, [false, true, true, true, false]);
});

test('replaceCurrentIn, replaceAllIn и replaceInPlainText заменяют совпадения безопасно', () => {
  const view = makeView('alpha beta Alpha alpha');
  assert.deepEqual(replaceCurrentIn(view, 'alpha', 'ONE', true), { total: 1, at: 1 });
  assert.equal(view.state.doc.textContent, 'ONE beta Alpha alpha');
  replaceAllIn(view, 'alpha', 'X', false);
  assert.equal(view.state.doc.textContent, 'ONE beta X X');

  assert.deepEqual(replaceInPlainText('foo bar Foo', { term: 'foo', replace: 'baz', all: true, caseSensitive: false }), {
    text: 'baz bar baz',
    count: 2,
    cursor: 0,
  });
  assert.deepEqual(replaceInPlainText('foo bar foo', { term: 'foo', replace: 'Z', all: false, caseSensitive: true, fromIndex: 4 }), {
    text: 'foo bar Z',
    count: 1,
    cursor: 9,
  });
});
