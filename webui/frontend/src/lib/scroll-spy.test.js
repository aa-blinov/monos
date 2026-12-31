import test from 'node:test';
import assert from 'node:assert/strict';
import { createScrollSpy, findMostVisibleSection } from './scroll-spy.js';

function makeDoc(rects) {
  return {
    getElementById(id) {
      const rect = rects[id];
      return rect ? { getBoundingClientRect: () => rect } : null;
    },
  };
}

test('findMostVisibleSection picks section filling the largest viewport slice', () => {
  const scroller = { getBoundingClientRect: () => ({ top: 0, bottom: 500 }) };
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const doc = makeDoc({
    a: { top: -200, bottom: 120 }, // 120 visible
    b: { top: 120, bottom: 480 }, // 360 visible
    c: { top: 480, bottom: 800 }, // 20 visible
  });
  assert.equal(findMostVisibleSection(scroller, items, doc), 'b');
  assert.equal(findMostVisibleSection(null, items, doc), '');
  assert.equal(findMostVisibleSection(scroller, [], doc), '');
});

test('createScrollSpy batches schedule calls, respects click lock, and cancels on destroy', () => {
  const prevDocument = globalThis.document;
  globalThis.document = makeDoc({
    s1: { top: 0, bottom: 400 },
    s2: { top: 400, bottom: 900 },
  });
  try {
    let time = 1000;
    let nextId = 0;
    const queued = [];
    const cancelled = [];
    const seen = [];
    const scroller = { getBoundingClientRect: () => ({ top: 0, bottom: 500 }) };
    const spy = createScrollSpy({
      getScroller: () => scroller,
      getItems: () => [{ id: 's1' }, { id: 's2' }],
      onActive: (id) => seen.push(id),
      lockMs: 500,
      now: () => time,
      raf: (fn) => { queued.push(fn); nextId += 1; return nextId; },
      cancelRaf: (id) => cancelled.push(id),
    });

    spy.schedule();
    spy.schedule();
    assert.equal(queued.length, 1);
    queued.shift()();
    assert.deepEqual(seen, ['s1']);

    spy.lock();
    spy.update();
    assert.deepEqual(seen, ['s1']);

    time = 1600;
    spy.schedule();
    spy.destroy();
    assert.deepEqual(cancelled, [2]);
  } finally {
    globalThis.document = prevDocument;
  }
});
