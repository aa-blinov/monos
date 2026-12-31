import test from 'node:test';
import assert from 'node:assert/strict';
import { isChunkLoadError, tryChunkReloadOnce } from './chunk-reload.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

test('isChunkLoadError matches dynamic import and chunk load failures only', () => {
  assert.equal(isChunkLoadError(Object.assign(new Error('boom'), { name: 'ChunkLoadError' })), true);
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/a.js')), true);
  assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true);
  assert.equal(isChunkLoadError(new Error('Failed to load module script: MIME type text/html')), true);
  assert.equal(isChunkLoadError(new Error('Loading chunk 12 failed')), true);
  assert.equal(isChunkLoadError(new Error('Validation error')), false);
});

test('tryChunkReloadOnce reloads once per cooldown window and skips when offline', () => {
  const storage = memoryStorage();
  let reloads = 0;
  const reload = () => { reloads += 1; };

  assert.equal(tryChunkReloadOnce({ storage, online: false, reload, now: 1000 }), false);
  assert.equal(reloads, 0);

  assert.equal(tryChunkReloadOnce({ storage, online: true, reload, now: 1000 }), true);
  assert.equal(reloads, 1);

  assert.equal(tryChunkReloadOnce({ storage, online: true, reload, now: 15_000 }), false);
  assert.equal(reloads, 1);

  assert.equal(tryChunkReloadOnce({ storage, online: true, reload, now: 31_000 }), true);
  assert.equal(reloads, 2);
});
