import test from 'node:test';
import assert from 'node:assert/strict';
import { clearViewCache, getViewCache, invalidateViewCache, setViewCache } from './view-cache.js';

test('view-cache stores values, supports prefix invalidation, and clears cleanly', () => {
  clearViewCache();
  assert.equal(getViewCache('tasks:all'), undefined);

  setViewCache('', { ignored: true });
  assert.equal(getViewCache(''), undefined);

  setViewCache('tasks:all', [1, 2]);
  setViewCache('tasks:open', [1]);
  setViewCache('inbox:all', [9]);

  assert.deepEqual(getViewCache('tasks:all'), [1, 2]);
  assert.deepEqual(getViewCache('inbox:all'), [9]);

  invalidateViewCache('tasks:');
  assert.equal(getViewCache('tasks:all'), undefined);
  assert.equal(getViewCache('tasks:open'), undefined);
  assert.deepEqual(getViewCache('inbox:all'), [9]);

  clearViewCache();
  assert.equal(getViewCache('inbox:all'), undefined);
});
