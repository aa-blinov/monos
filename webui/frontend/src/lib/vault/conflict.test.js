import test from 'node:test';
import assert from 'node:assert/strict';
import { copyPathCandidates, isNoteChangedError, isNoteExistsError } from './conflict.js';

// The Cloud stale-write boundary is explicit: a 409 note_changed never merges
// silently, and a save-as-copy walks deterministic candidate names. These
// helpers are pure — no transport, no runtime, no store.

test('copyPathCandidates: first candidate is «Name (conflict copy)», then numbered 2..limit', () => {
  const candidates = copyPathCandidates('Work/Alpha.md', 3);
  assert.deepEqual(candidates, [
    'Work/Alpha (conflict copy).md',
    'Work/Alpha (conflict copy 2).md',
    'Work/Alpha (conflict copy 3).md',
  ]);
});

test('copyPathCandidates: default limit is 100 and the folder and extension are preserved', () => {
  const candidates = copyPathCandidates('Work/Alpha.md');
  assert.equal(candidates.length, 100);
  assert.equal(candidates[0], 'Work/Alpha (conflict copy).md');
  assert.equal(candidates[1], 'Work/Alpha (conflict copy 2).md');
  assert.equal(candidates[99], 'Work/Alpha (conflict copy 100).md');
  for (const candidate of candidates) {
    assert.ok(candidate.startsWith('Work/'), 'the folder is preserved');
    assert.ok(candidate.endsWith('.md'), 'the extension is preserved');
  }
});

test('copyPathCandidates: a top-level note keeps no folder, a multi-dot name keeps its last extension', () => {
  assert.deepEqual(copyPathCandidates('Alpha.md', 2), ['Alpha (conflict copy).md', 'Alpha (conflict copy 2).md']);
  assert.deepEqual(copyPathCandidates('Deep/Folder/a.b.md', 1), ['Deep/Folder/a.b (conflict copy).md']);
});

test('copyPathCandidates: a name without an extension still gets a usable candidate', () => {
  assert.deepEqual(copyPathCandidates('Folder/Alpha', 2), ['Folder/Alpha (conflict copy)', 'Folder/Alpha (conflict copy 2)']);
});

test('isNoteChangedError называет только 409 note_changed', () => {
  assert.equal(isNoteChangedError({ status: 409, body: { code: 'note_changed', currentVersion: 'v2' } }), true);
  assert.equal(isNoteChangedError({ status: 409, body: { code: 'note_exists' } }), false);
  assert.equal(isNoteChangedError({ status: 409, body: { changed: true } }), false, 'the Local sync-conflict shape is not a Cloud note_changed');
  assert.equal(isNoteChangedError({ status: 500, body: { code: 'note_changed' } }), false);
  assert.equal(isNoteChangedError(new Error('boom')), false);
  assert.equal(isNoteChangedError(null), false);
});

test('isNoteExistsError называет только 409 note_exists', () => {
  assert.equal(isNoteExistsError({ status: 409, body: { code: 'note_exists' } }), true);
  assert.equal(isNoteExistsError({ status: 409, body: { code: 'note_changed' } }), false);
  assert.equal(isNoteExistsError({ status: 400, body: { code: 'note_exists' } }), false);
  assert.equal(isNoteExistsError(undefined), false);
});

// Merged from trashed-clash.test.js
import { clashPath, isTrashedNameClash } from './conflict.js';

test('only a 409 with the trashed code is a clash with the Trash', () => {
  assert.equal(isTrashedNameClash({ status: 409, body: { code: 'trashed' } }), true);
  assert.equal(isTrashedNameClash({ status: 409, body: { code: 'exists' } }), false);
  assert.equal(isTrashedNameClash({ status: 410, body: { code: 'trashed' } }), false);
  assert.equal(isTrashedNameClash(null), false);
  assert.equal(isTrashedNameClash(new Error('x')), false);
});

test('the clashing path is the new name in the same folder', () => {
  assert.equal(clashPath('notes/Work/Old.md', 'New.md'), 'notes/Work/New.md');
  assert.equal(clashPath('notes/Old.md', 'New.md'), 'notes/New.md');
});

