import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachEdgeSwipeOpen,
  attachSwipeDismiss,
  classifySwipe,
  computeDrawerDragOffset,
  hasHorizontalScrollAncestor,
  longPress,
} from './mobile-gestures.js';

function makeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter((item) => item !== fn));
    },
    emit(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
  };
}

test('classifySwipe enforces edge zone, threshold, and horizontal dominance', () => {
  assert.equal(classifySwipe({ startX: 16, startY: 200, endX: 96, endY: 210, mode: 'open-left' }), true);
  assert.equal(classifySwipe({ startX: 60, startY: 200, endX: 160, endY: 200, mode: 'open-left' }), false);
  assert.equal(classifySwipe({ startX: 12, startY: 200, endX: 48, endY: 200, mode: 'open-left' }), false);
  assert.equal(classifySwipe({ startX: 12, startY: 200, endX: 90, endY: 300, mode: 'open-left' }), false);
  assert.equal(classifySwipe({ startX: 200, startY: 200, endX: 120, endY: 205, mode: 'close-left' }), true);
  assert.equal(classifySwipe({ startX: 120, startY: 200, endX: 200, endY: 205, mode: 'close-left' }), false);
  assert.equal(classifySwipe({ startX: 100, startY: 200, endX: 180, endY: 205, mode: 'close-right' }), true);
  assert.equal(classifySwipe({ startX: 180, startY: 200, endX: 100, endY: 205, mode: 'close-right' }), false);
});

test('computeDrawerDragOffset returns null on small or vertical motion and clamps direction', () => {
  assert.equal(computeDrawerDragOffset({ startX: 100, startY: 100, currentX: 108, currentY: 100, direction: 'close-right' }), null);
  assert.equal(computeDrawerDragOffset({ startX: 100, startY: 100, currentX: 120, currentY: 160, direction: 'close-right' }), null);
  assert.equal(computeDrawerDragOffset({ startX: 200, startY: 100, currentX: 140, currentY: 105, direction: 'close-left' }), -60);
  assert.equal(computeDrawerDragOffset({ startX: 200, startY: 100, currentX: 250, currentY: 105, direction: 'close-left' }), 0);
  assert.equal(computeDrawerDragOffset({ startX: 100, startY: 100, currentX: 155, currentY: 105, direction: 'close-right' }), 55);
  assert.equal(computeDrawerDragOffset({ startX: 100, startY: 100, currentX: 50, currentY: 105, direction: 'close-right' }), 0);
});

test('hasHorizontalScrollAncestor skips inputs, opt-outs, and overflowing horizontal scrollers', () => {
  const input = { nodeType: 1, tagName: 'INPUT', parentElement: null, hasAttribute: () => false };
  assert.equal(hasHorizontalScrollAncestor(input, () => ({ overflowX: 'visible' })), true);

  const optedOut = { nodeType: 1, tagName: 'DIV', parentElement: null, hasAttribute: (name) => name === 'data-no-swipe' };
  assert.equal(hasHorizontalScrollAncestor(optedOut, () => ({ overflowX: 'visible' })), true);

  const scroller = { nodeType: 1, tagName: 'DIV', scrollWidth: 500, clientWidth: 260, parentElement: null, hasAttribute: () => false };
  const child = { nodeType: 1, tagName: 'BUTTON', parentElement: scroller, hasAttribute: () => false };
  assert.equal(hasHorizontalScrollAncestor(child, (el) => ({ overflowX: el === scroller ? 'auto' : 'visible' })), true);

  const plain = { nodeType: 1, tagName: 'DIV', scrollWidth: 260, clientWidth: 260, parentElement: null, hasAttribute: () => false };
  assert.equal(hasHorizontalScrollAncestor(plain, () => ({ overflowX: 'auto' })), false);
});

test('attachEdgeSwipeOpen opens on left-edge swipe and ignores open modals or multi-touch', () => {
  let modalOpen = false;
  let opened = 0;
  const el = makeEventTarget();
  el.ownerDocument = { querySelector: () => (modalOpen ? {} : null) };
  const detach = attachEdgeSwipeOpen(el, { enabled: () => true, onOpen: () => { opened += 1; } });

  el.emit('touchstart', { touches: [{ clientX: 10, clientY: 100 }], target: { nodeType: 3 } });
  el.emit('touchend', { changedTouches: [{ clientX: 90, clientY: 105 }] });
  assert.equal(opened, 1);

  // Modal blocks edge swipe.
  modalOpen = true;
  el.emit('touchstart', { touches: [{ clientX: 10, clientY: 100 }], target: { nodeType: 3 } });
  el.emit('touchend', { changedTouches: [{ clientX: 90, clientY: 105 }] });
  assert.equal(opened, 1);

  // Multi-touch ignored.
  modalOpen = false;
  el.emit('touchstart', { touches: [{ clientX: 10, clientY: 100 }, { clientX: 20, clientY: 100 }], target: { nodeType: 3 } });
  el.emit('touchend', { changedTouches: [{ clientX: 90, clientY: 105 }] });
  assert.equal(opened, 1);

  detach();
});

test('attachSwipeDismiss streams drag offsets, resets on release, and dismisses past threshold', () => {
  const offsets = [];
  let dismissed = 0;
  const el = makeEventTarget();
  const detach = attachSwipeDismiss(el, {
    direction: 'close-left',
    enabled: () => true,
    onOffset: (px) => offsets.push(px),
    onDismiss: () => { dismissed += 1; },
  });

  el.emit('touchstart', { touches: [{ clientX: 200, clientY: 150 }], target: { nodeType: 3 } });
  el.emit('touchmove', { touches: [{ clientX: 160, clientY: 152 }] });
  el.emit('touchend', { changedTouches: [{ clientX: 120, clientY: 154 }] });
  assert.deepEqual(offsets, [-40, 0]);
  assert.equal(dismissed, 1);

  detach();
});

test('longPress triggers after delay, suppresses click/contextmenu, and cancels on move', async () => {
  let triggered = null;
  let vibrated = 0;
  const node = makeEventTarget();
  node.ownerDocument = { defaultView: { navigator: { vibrate: () => { vibrated += 1; } } } };
  const action = longPress(node, {
    duration: 25,
    onLongPress: (detail) => { triggered = detail; },
  });

  // Move cancels timer.
  node.emit('touchstart', { touches: [{ clientX: 50, clientY: 50 }] });
  node.emit('touchmove', { touches: [{ clientX: 70, clientY: 50 }] });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(triggered, null);

  // Still hold triggers and suppresses following click/contextmenu.
  node.emit('touchstart', { touches: [{ clientX: 50, clientY: 60 }] });
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(triggered, { x: 50, y: 60, target: node });
  assert.equal(vibrated, 1);

  let prevented = 0;
  let stopped = 0;
  const synthetic = { preventDefault: () => { prevented += 1; }, stopPropagation: () => { stopped += 1; } };
  node.emit('click', synthetic);
  node.emit('contextmenu', synthetic);
  assert.equal(prevented, 2);
  assert.equal(stopped, 2);

  action.destroy();
});
