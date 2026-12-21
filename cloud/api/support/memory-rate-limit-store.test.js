import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../src/errors.js';
import { createMemoryRateLimitStore } from './memory-rate-limit-store.js';

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

function isServerCloudError(err) {
  return err instanceof CloudError && err.status === 500 && typeof err.code === 'string';
}

test('declares the boolean production-guard marker and a two-argument-compatible hit', () => {
  const store = createMemoryRateLimitStore();
  assert.equal(store.isMemoryAdapter, true);
  assert.equal(typeof store.isMemoryAdapter, 'boolean');
  // hit(key, now, optionalWindowMs) keeps the two-argument contract: the
  // declared arity stays 2 because the third parameter is optional.
  assert.equal(store.hit.length, 2);
});

test('the factory refuses an invalid default window', () => {
  for (const value of [0, -1, 1.5, NaN, Infinity, '900000', null, {}]) {
    assert.throws(
      () => createMemoryRateLimitStore(value),
      isServerCloudError,
      `expected defaultWindowMs ${String(value)} to be refused`,
    );
  }
  assert.doesNotThrow(() => createMemoryRateLimitStore());
  assert.doesNotThrow(() => createMemoryRateLimitStore(1000));
});

test('two-argument hit uses the default 15-minute window', () => {
  const store = createMemoryRateLimitStore();
  assert.deepEqual(store.hit('k', 1000), { count: 1, resetAt: 1000 + DEFAULT_WINDOW_MS });
});

test('hits inside the window increment the count and retain resetAt', () => {
  const store = createMemoryRateLimitStore(1000);
  assert.deepEqual(store.hit('k', 0), { count: 1, resetAt: 1000 });
  assert.deepEqual(store.hit('k', 500), { count: 2, resetAt: 1000 });
  assert.deepEqual(store.hit('k', 999), { count: 3, resetAt: 1000 });
});

test('the window resets exactly at resetAt and not before', () => {
  const store = createMemoryRateLimitStore(1000);
  assert.deepEqual(store.hit('k', 0), { count: 1, resetAt: 1000 });
  assert.deepEqual(store.hit('k', 999), { count: 2, resetAt: 1000 });
  // Exactly at resetAt a new window starts.
  assert.deepEqual(store.hit('k', 1000), { count: 1, resetAt: 2000 });
  assert.deepEqual(store.hit('k', 1001), { count: 2, resetAt: 2000 });
  // Well past resetAt also starts a new window anchored at the new now.
  assert.deepEqual(store.hit('k', 5000), { count: 1, resetAt: 6000 });
});

test('an explicit windowMs overrides the default for the window being created', () => {
  const store = createMemoryRateLimitStore();
  assert.deepEqual(store.hit('a', 0), { count: 1, resetAt: DEFAULT_WINDOW_MS });
  assert.deepEqual(store.hit('b', 0, 60000), { count: 1, resetAt: 60000 });
  // The third argument only shapes a new window; an existing window retains
  // its resetAt instead of being re-anchored.
  assert.deepEqual(store.hit('b', 1, 99999), { count: 2, resetAt: 60000 });
});

test('keys are isolated from each other', () => {
  const store = createMemoryRateLimitStore(1000);
  store.hit('a', 0);
  store.hit('a', 1);
  store.hit('b', 0);
  assert.deepEqual(store.hit('a', 2), { count: 3, resetAt: 1000 });
  assert.deepEqual(store.hit('b', 2), { count: 2, resetAt: 1000 });
});

test('hit returns copies so callers cannot mutate store state', () => {
  const store = createMemoryRateLimitStore();
  const first = store.hit('k', 0);
  first.count = 999;
  first.resetAt = 1;
  const second = store.hit('k', 1);
  assert.notEqual(first, second);
  assert.deepEqual(second, { count: 2, resetAt: DEFAULT_WINDOW_MS });
});

test('hit validates its inputs', () => {
  const store = createMemoryRateLimitStore();
  for (const key of ['', null, undefined, 42, {}]) {
    assert.throws(() => store.hit(key, 0), isServerCloudError, `expected key ${String(key)} to be refused`);
  }
  for (const now of [NaN, Infinity, 'now', undefined, null, {}]) {
    assert.throws(() => store.hit('k', now), isServerCloudError, `expected now ${String(now)} to be refused`);
  }
  for (const windowMs of [0, -1, 1.5, NaN, '1000', null, {}]) {
    assert.throws(
      () => store.hit('k', 0, windowMs),
      isServerCloudError,
      `expected windowMs ${String(windowMs)} to be refused`,
    );
  }
  assert.doesNotThrow(() => store.hit('k', 0));
  assert.doesNotThrow(() => store.hit('k', 0, 1000));
});
