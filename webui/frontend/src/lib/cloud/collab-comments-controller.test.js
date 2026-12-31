import test from 'node:test';
import assert from 'node:assert/strict';
import {
  consumeCommentsQueryFlag,
  createCommentPreloader,
  extractOpenComments,
  flushAndDestroyCollab,
} from './collab-comments-controller.js';

test('extractOpenComments filters resolved and reply comments and keeps quotes', () => {
  const result = extractOpenComments({
    comments: [
      { id: '1', parentId: null, resolvedAt: null, quote: 'Alpha' },
      { id: '2', parentId: '1', resolvedAt: null, quote: 'Reply' },
      { id: '3', parentId: null, resolvedAt: '2026-01-01', quote: 'Done' },
      { id: '4', parentId: null, resolvedAt: null, quote: '' },
    ],
  });
  assert.equal(result.count, 2);
  assert.deepEqual(result.quotes, [{ id: '1', quote: 'Alpha' }]);
  assert.deepEqual(extractOpenComments(null), { count: 0, quotes: [] });
});

test('createCommentPreloader drops stale out-of-order responses and respects isCurrent', async () => {
  const resolvers = [];
  let activeKey = 'note-a';
  const results = [];
  const preloader = createCommentPreloader({
    fetchComments: () => new Promise((resolve) => { resolvers.push(resolve); }),
    isCurrent: (k) => k === activeKey,
    onResult: (parsed) => results.push(parsed),
  });

  const p1 = preloader.preload('note-a');
  const p2 = preloader.preload('note-a');
  resolvers[1]({ comments: [{ id: 'fresh', parentId: null, resolvedAt: null, quote: 'New' }] });
  await p2;
  resolvers[0]({ comments: [{ id: 'stale', parentId: null, resolvedAt: null, quote: 'Old' }] });
  assert.equal(await p1, null);
  assert.deepEqual(results, [{ count: 1, quotes: [{ id: 'fresh', quote: 'New' }] }]);

  const p3 = preloader.preload('note-a');
  activeKey = 'note-b';
  resolvers[2]({ comments: [{ id: 'wrong', parentId: null, resolvedAt: null, quote: 'Wrong' }] });
  assert.equal(await p3, null);
  assert.equal(results.length, 1);
});

test('flushAndDestroyCollab flushes checkpoint once and destroys even if flush throws', () => {
  const calls = [];
  const session = {
    flushCheckpoint: (body) => { calls.push(['flush', body]); },
    destroy: () => { calls.push(['destroy']); },
  };
  assert.equal(flushAndDestroyCollab(null, () => 'x'), null);
  assert.equal(flushAndDestroyCollab(session, () => 'hello'), null);
  assert.deepEqual(calls, [['flush', 'hello'], ['destroy']]);

  let destroyed = false;
  flushAndDestroyCollab(
    {
      flushCheckpoint: () => { throw new Error('boom'); },
      destroy: () => { destroyed = true; },
    },
    () => 'hello',
  );
  assert.equal(destroyed, true);
});

test('consumeCommentsQueryFlag returns false without window', () => {
  assert.equal(consumeCommentsQueryFlag(), false);
});
