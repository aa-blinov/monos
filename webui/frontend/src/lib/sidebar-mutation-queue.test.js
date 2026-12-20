import test from 'node:test';
import assert from 'node:assert/strict';
import { createSidebarMutationQueue } from './sidebar-mutation-queue.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('a mutation queued before refresh drains first and one during refresh waits for commit', async () => {
  const gate = deferred();
  const log = [];
  const queue = createSidebarMutationQueue({
    capture: () => ({}),
    build: async () => { log.push('build'); await gate.promise; return {}; },
    commit: () => { log.push('commit'); },
  });

  const before = queue.enqueue(() => { log.push('before'); });
  const refresh = queue.refresh();
  await flush();
  assert.deepEqual(log, ['before', 'build']);

  const during = queue.enqueue(() => { log.push('during'); });
  gate.resolve();
  await Promise.all([before, refresh, during]);
  assert.deepEqual(log, ['before', 'build', 'commit', 'during']);
  queue.destroy();
});

test('overlapping refreshes are single-flight and coalesce into one dirty rerun', async () => {
  const first = deferred();
  const log = [];
  let active = 0;
  let maxActive = 0;
  const queue = createSidebarMutationQueue({
    capture: () => ({}),
    build: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      log.push('build');
      if (log.length === 1) await first.promise;
      active -= 1;
      return {};
    },
    commit: () => { log.push('commit'); },
  });

  const one = queue.refresh();
  await flush();
  const two = queue.refresh();
  const three = queue.refresh();
  assert.equal(two, three, 'calls sharing the queued rerun share its promise');
  first.resolve();
  await Promise.all([one, two, three]);
  assert.deepEqual(log, ['build', 'commit', 'build', 'commit']);
  assert.equal(maxActive, 1);
  queue.destroy();
});

test('a newer synchronous intent invalidates the draft and wins before queued mutations', async () => {
  const gates = [deferred(), deferred(), deferred()];
  const builds = [];
  const commits = [];
  const log = [];
  let intent = 'A';
  const queue = createSidebarMutationQueue({
    capture: () => ({ intent }),
    build: async (snapshot) => {
      builds.push(snapshot.intent);
      log.push(`build:${snapshot.intent}`);
      await gates[builds.length - 1].promise;
      return snapshot;
    },
    commit: (snapshot) => { commits.push(snapshot.intent); log.push(`commit:${snapshot.intent}`); },
  });

  const refresh = queue.refresh();
  await flush();
  intent = 'B';
  queue.invalidate();
  const mutation = queue.enqueue(() => { log.push('mutation'); });
  gates[0].resolve();
  await flush();
  assert.deepEqual(builds, ['A', 'B']);

  intent = 'C';
  queue.invalidate();
  gates[1].resolve();
  await flush();
  assert.deepEqual(builds, ['A', 'B', 'C']);
  gates[2].resolve();
  await Promise.all([refresh, mutation]);

  assert.deepEqual(commits, ['C'], 'no stale selection snapshot is committed');
  assert.deepEqual(log, ['build:A', 'build:B', 'build:C', 'commit:C', 'mutation']);
  queue.destroy();
});

test('a failed build never commits and does not block the next mutation', async () => {
  const errors = [];
  let commits = 0;
  const queue = createSidebarMutationQueue({
    capture: () => ({}),
    build: async () => { throw new Error('HTTP 500'); },
    commit: () => { commits += 1; },
    onError: (error) => errors.push(error.message),
  });

  const result = await queue.refresh();
  assert.equal(result.ok, false);
  assert.deepEqual(errors, ['HTTP 500']);
  assert.equal(commits, 0);
  await queue.enqueue(() => {});
  assert.equal(commits, 0);
  queue.destroy();
});

test('refreshUnlocked lets a queued mutation refresh without self-deadlock', async () => {
  const log = [];
  const queue = createSidebarMutationQueue({
    capture: () => ({}),
    build: async () => { log.push('build'); return {}; },
    commit: () => { log.push('commit'); },
  });

  const result = await queue.enqueue(() => queue.refreshUnlocked());
  assert.equal(result.ok, true);
  assert.deepEqual(log, ['build', 'commit']);
  queue.destroy();
});

test('destroy invalidates the active build and cancels queued work without a late commit', async () => {
  const gate = deferred();
  let commits = 0;
  let builds = 0;
  const queue = createSidebarMutationQueue({
    capture: () => ({}),
    build: async () => { builds += 1; await gate.promise; return {}; },
    commit: () => { commits += 1; },
  });

  const active = queue.refresh();
  await flush();
  const queued = queue.refresh();
  const mutation = queue.enqueue(() => { throw new Error('must not run'); });
  queue.destroy();
  gate.resolve();
  const results = await Promise.all([active, queued, mutation]);

  assert.equal(builds, 1);
  assert.equal(commits, 0);
  assert.equal(results.every((result) => result?.cancelled === true), true);
  assert.equal((await queue.refresh()).cancelled, true);
  assert.equal((await queue.enqueue(() => {})).cancelled, true);
});

test('a burst of refresh requests still runs at most one active and one queued build', async () => {
  const gate = deferred();
  let builds = 0;
  let active = 0;
  let maxActive = 0;
  const queue = createSidebarMutationQueue({
    capture: () => ({}),
    build: async () => {
      builds += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (builds === 1) await gate.promise;
      active -= 1;
      return {};
    },
    commit: () => {},
  });

  const first = queue.refresh();
  await flush();
  const rest = Array.from({ length: 50 }, () => queue.refresh());
  assert.equal(new Set(rest).size, 1);
  gate.resolve();
  await Promise.all([first, ...rest]);
  assert.equal(builds, 2);
  assert.equal(maxActive, 1);
  queue.destroy();
});
