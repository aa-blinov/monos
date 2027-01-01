import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { Schema } from '@tiptap/pm/model';
import { moveCurrentBlockBy, moveTopLevelBlock } from './block-drag.js';

const testSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
    text: { group: 'inline' },
  },
});

function makeDoc(lines) {
  return testSchema.node('doc', null, lines.map((l) => testSchema.node('paragraph', null, l ? [testSchema.text(l)] : [])));
}

test('moveTopLevelBlock reorders blocks deterministically and rejects invalid moves', () => {
  const state = EditorState.create({ doc: makeDoc(['First', 'Second', 'Third']) });
  assert.equal(moveTopLevelBlock(state, 0, 0), null);
  assert.equal(moveTopLevelBlock(state, -1, 1), null);
  assert.equal(moveTopLevelBlock(state, 0, 5), null);

  const down = moveTopLevelBlock(state, 0, 2);
  assert.deepEqual([0, 1, 2].map((i) => down.doc.child(i).textContent), ['Second', 'Third', 'First']);

  const up = moveTopLevelBlock(state, 2, 0);
  assert.deepEqual([0, 1, 2].map((i) => up.doc.child(i).textContent), ['Third', 'First', 'Second']);
});

test('moveCurrentBlockBy shifts the selected block up and down', () => {
  let state = EditorState.create({ doc: makeDoc(['A', 'B', 'C']) });
  // Place cursor inside 'B' (after 'A' node size = 3, +1 = 4)
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)));
  const view = {
    get state() { return state; },
    dispatch(tr) { state = state.apply(tr); },
  };
  assert.equal(moveCurrentBlockBy(view, -1), true);
  assert.deepEqual([0, 1, 2].map((i) => state.doc.child(i).textContent), ['B', 'A', 'C']);
  assert.equal(moveCurrentBlockBy(view, -1), false); // already first
});
