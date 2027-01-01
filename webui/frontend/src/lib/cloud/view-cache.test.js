import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_VIEW_CACHE_ENTRIES,
  clearViewCache,
  createViewLoader,
  getViewCache,
  invalidateViewCache,
  setViewCache,
  trimViewCache,
} from './view-cache.js';

test('view-cache enforces LRU cap and supports trimViewCache', () => {
  clearViewCache();
  for (let i = 0; i < MAX_VIEW_CACHE_ENTRIES + 5; i += 1) {
    setViewCache(`k:${i}`, i);
  }
  assert.equal(getViewCache('k:0'), undefined);
  assert.equal(getViewCache('k:4'), undefined);
  assert.equal(getViewCache('k:5'), 5);
  // Accessing k:5 refreshed it so k:6 is now the oldest.
  setViewCache('k:next', 999);
  assert.equal(getViewCache('k:5'), 5);
  assert.equal(getViewCache('k:6'), undefined);
  trimViewCache(2);
  assert.equal(getViewCache('k:next'), 999);
  assert.equal(getViewCache('k:5'), 5);
  clearViewCache();
});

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

test('createViewLoader emits cached SWR data immediately and updates cache on resolve', async () => {
  clearViewCache();
  setViewCache('shared:lists', { items: ['stale'] });
  const seenData = [];
  const seenStates = [];
  const seenErrors = [];
  const loader = createViewLoader({
    key: 'shared:lists',
    fetcher: async () => ({ items: ['fresh'] }),
    onData: (val) => seenData.push(val),
    onState: (s) => seenStates.push(s),
    onError: (e) => seenErrors.push(e),
  });

  const result = await loader();
  assert.deepEqual(result, { items: ['fresh'] });
  assert.deepEqual(seenData, [{ items: ['stale'] }, { items: ['fresh'] }]);
  assert.deepEqual(seenStates, [
    { loading: false, refreshing: true },
    { loading: false, refreshing: false },
  ]);
  assert.deepEqual(seenErrors, [null]);
  assert.deepEqual(getViewCache('shared:lists'), { items: ['fresh'] });
});

test('createViewLoader ignores out-of-order responses and respects silent mode', async () => {
  clearViewCache();
  const resolvers = [];
  const seenData = [];
  const seenStates = [];
  const loader = createViewLoader({
    key: 'shared:race',
    fetcher: () => new Promise((resolve) => { resolvers.push(resolve); }),
    onData: (val) => seenData.push(val),
    onState: (s) => seenStates.push(s),
  });

  const p1 = loader({ silent: true });
  const p2 = loader();
  resolvers[1]('second');
  await p2;
  resolvers[0]('first');
  assert.equal(await p1, undefined);
  assert.deepEqual(seenData, ['second']);
  assert.deepEqual(getViewCache('shared:race'), 'second');
  assert.deepEqual(seenStates, [
    { loading: true, refreshing: false },
    { loading: false, refreshing: false },
  ]);
});

test('createViewLoader preserves cached data when refresh fails', async () => {
  clearViewCache();
  setViewCache('shared:err', { ok: true });
  const seenData = [];
  const seenErrors = [];
  const seenStates = [];
  const boom = new Error('offline');
  const loader = createViewLoader({
    key: 'shared:err',
    fetcher: async () => { throw boom; },
    onData: (val) => seenData.push(val),
    onState: (s) => seenStates.push(s),
    onError: (e) => seenErrors.push(e),
  });

  const result = await loader();
  assert.equal(result, undefined);
  assert.deepEqual(seenData, [{ ok: true }]);
  assert.deepEqual(getViewCache('shared:err'), { ok: true });
  assert.deepEqual(seenErrors, [boom]);
  assert.deepEqual(seenStates, [
    { loading: false, refreshing: true },
    { loading: false, refreshing: false },
  ]);
});
