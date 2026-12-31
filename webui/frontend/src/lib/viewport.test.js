import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { PHONE_MEDIA_QUERY, createIsPhoneStore } from './viewport.js';

test('createIsPhoneStore returns false when window or matchMedia is unavailable', () => {
  assert.equal(get(createIsPhoneStore(null)), false);
  assert.equal(get(createIsPhoneStore({})), false);
});

test('createIsPhoneStore tracks media query changes and removes listener on unsubscribe', () => {
  let listener = null;
  let removed = false;
  const mql = {
    matches: true,
    addEventListener(type, fn) {
      assert.equal(type, 'change');
      listener = fn;
    },
    removeEventListener(type, fn) {
      assert.equal(type, 'change');
      assert.equal(fn, listener);
      removed = true;
    },
  };
  const win = {
    matchMedia(query) {
      assert.equal(query, PHONE_MEDIA_QUERY);
      return mql;
    },
  };

  const store = createIsPhoneStore(win);
  const seen = [];
  const unsub = store.subscribe((v) => seen.push(v));
  assert.deepEqual(seen, [true]);

  mql.matches = false;
  listener();
  assert.deepEqual(seen, [true, false]);

  unsub();
  assert.equal(removed, true);
});
