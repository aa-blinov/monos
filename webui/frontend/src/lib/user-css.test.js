import test from 'node:test';
import assert from 'node:assert/strict';
import { isSafeMode } from './user-css.js';

test('isSafeMode detects ?safemode=1 cleanly', () => {
  assert.equal(isSafeMode('?safemode=1'), true);
  assert.equal(isSafeMode('?foo=bar&safemode=1'), true);
  assert.equal(isSafeMode('?safemode=0'), false);
  assert.equal(isSafeMode(''), false);
});
