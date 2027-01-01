import test from 'node:test';
import assert from 'node:assert/strict';
import { createPullToRefreshController } from './pull-to-refresh.js';

test('pull-to-refresh fires only past threshold when scrollTop is 0', async () => {
  let called = 0;
  const ctl = createPullToRefreshController({ threshold: 50, onRefresh: async () => { called += 1; } });
  const scrollEl = { scrollTop: 0 };

  ctl.onTouchStart({ touches: [{ clientY: 100 }] }, scrollEl);
  ctl.onTouchMove({ touches: [{ clientY: 140 }] }, scrollEl);
  assert.equal(ctl.state.ready, false);
  assert.equal(await ctl.onTouchEnd(), false);
  assert.equal(called, 0);

  ctl.onTouchStart({ touches: [{ clientY: 100 }] }, scrollEl);
  ctl.onTouchMove({ touches: [{ clientY: 220 }] }, scrollEl);
  assert.equal(ctl.state.ready, true);
  assert.equal(await ctl.onTouchEnd(), true);
  assert.equal(called, 1);
  assert.equal(ctl.state.distance, 0);

  // Scrolled down: ignores pull
  scrollEl.scrollTop = 40;
  ctl.onTouchStart({ touches: [{ clientY: 100 }] }, scrollEl);
  ctl.onTouchMove({ touches: [{ clientY: 240 }] }, scrollEl);
  assert.equal(await ctl.onTouchEnd(), false);
  assert.equal(called, 1);
});

test('a touch the system cancels never refreshes and leaves no distance behind', async () => {
  let called = 0;
  const ctl = createPullToRefreshController({ threshold: 50, onRefresh: async () => { called += 1; } });
  const scrollEl = { scrollTop: 0 };
  ctl.onTouchStart({ touches: [{ clientY: 100 }] }, scrollEl);
  ctl.onTouchMove({ touches: [{ clientY: 260 }] }, scrollEl);
  assert.equal(ctl.state.ready, true);
  ctl.cancel();
  assert.deepEqual(ctl.state, { pulling: false, distance: 0, refreshing: false, ready: false });
  assert.equal(await ctl.onTouchEnd(), false);
  assert.equal(called, 0);
});
