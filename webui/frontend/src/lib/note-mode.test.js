import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeNoteMode, modeForNote, NOTE_MODES } from './note-mode.js';

test('the three modes are rich, split, and source', () => {
  assert.deepEqual(NOTE_MODES, ['rich', 'split', 'source']);
});

test('an unknown value is the visual editor', () => {
  for (const value of ['', 'html', null, undefined, 0, 'SOURCE']) {
    assert.equal(normalizeNoteMode(value), 'rich');
  }
});

test('the chosen mode is kept', () => {
  assert.equal(normalizeNoteMode('source'), 'source');
  assert.equal(normalizeNoteMode('split'), 'split');
  assert.equal(normalizeNoteMode('rich'), 'rich');
});

test('source is the mode a note with raw HTML opens in, whatever was chosen', () => {
  assert.equal(modeForNote('rich', true), 'source');
  assert.equal(modeForNote('split', true), 'source');
  assert.equal(modeForNote('split', false), 'split');
  assert.equal(modeForNote('source', false), 'source');
  assert.equal(modeForNote('rich', false), 'rich');
  assert.equal(modeForNote('', true), 'source');
});
