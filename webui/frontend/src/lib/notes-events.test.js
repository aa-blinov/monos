import test from 'node:test';
import assert from 'node:assert/strict';
import { listenForCloudEvents } from './notes-events.js';

test('listenForCloudEvents подписывается на /api/cloud/events, дебаунсит всплески и обновляется по focus/visibility', async () => {
  const announced = [];
  const seen = [];
  const winListeners = {};
  const docListeners = {};
  const fakeWin = {
    dispatchEvent: (e) => announced.push(e.type),
    addEventListener: (k, fn) => { winListeners[k] = fn; },
    removeEventListener: (k) => { delete winListeners[k]; },
  };
  const fakeDoc = {
    visibilityState: 'visible',
    addEventListener: (k, fn) => { docListeners[k] = fn; },
    removeEventListener: (k) => { delete docListeners[k]; },
  };
  globalThis.window = fakeWin;
  globalThis.CustomEvent = class { constructor(type) { this.type = type; } };
  let instance;
  class FakeSource {
    constructor(url, opts) { this.url = url; this.opts = opts; instance = this; }
    close() { this.closed = true; }
  }
  let clock = 1000;
  const stop = listenForCloudEvents({
    onChanged: (e) => seen.push(e.type),
    EventSourceImpl: FakeSource,
    doc: fakeDoc,
    win: fakeWin,
    debounceMs: 10,
    focusThrottleMs: 2000,
    now: () => clock,
  });
  assert.equal(instance.url, '/api/cloud/events');
  assert.deepEqual(instance.opts, { withCredentials: true });
  instance.onmessage({ data: '{"type":"vault_changed","kind":"note_updated"}' });
  instance.onmessage({ data: '{"type":"vault_changed","kind":"note_updated"}' });
  instance.onmessage({ data: 'broken' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(seen, ['vault_changed']);

  winListeners.focus();
  winListeners.focus(); // throttled
  assert.deepEqual(seen, ['vault_changed', 'focus_refresh']);
  clock += 3000;
  docListeners.visibilitychange();
  assert.deepEqual(seen, ['vault_changed', 'focus_refresh', 'focus_refresh']);
  assert.equal(announced.length, 3);

  stop();
  assert.equal(instance.closed, true);
  assert.equal(winListeners.focus, undefined);
  assert.equal(docListeners.visibilitychange, undefined);
});
