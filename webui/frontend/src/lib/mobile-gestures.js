// Pure touch gesture helpers for mobile (iPhone & Android): edge-swipe to open the
// navigation drawer, horizontal swipe-to-dismiss for drawers, and long-press with
// click/contextmenu suppression for touch context menus.

export const EDGE_SWIPE_ZONE = 36;
export const SWIPE_THRESHOLD = 56;
export const SWIPE_AXIS_RATIO = 1.4;
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_MOVE_LIMIT = 10;
export const SUPPRESS_CLICK_MS = 450;

const INTERACTIVE_SCROLL_SKIP = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Returns true when `el` or an ancestor handles horizontal gestures itself
 * (text inputs, explicit `[data-no-swipe]` opt-outs, or horizontally overflowing boxes).
 */
export function hasHorizontalScrollAncestor(el, getStyle) {
  let node = el;
  const readStyle = getStyle || ((item) => item?.ownerDocument?.defaultView?.getComputedStyle?.(item));
  while (node && node.nodeType === 1) {
    if (INTERACTIVE_SCROLL_SKIP.has(node.tagName)) return true;
    if (node.hasAttribute?.('data-no-swipe')) return true;
    const style = readStyle(node);
    const overflowX = style?.overflowX || '';
    if ((overflowX === 'auto' || overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 2) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * Classifies a completed touch gesture as opening the left drawer or dismissing
 * a left/right drawer. Rejects vertical scrolls and short accidental taps.
 */
export function classifySwipe({
  startX,
  startY,
  endX,
  endY,
  mode,
  edgeZone = EDGE_SWIPE_ZONE,
  threshold = SWIPE_THRESHOLD,
}) {
  const dx = endX - startX;
  const dy = endY - startY;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX <= absY * SWIPE_AXIS_RATIO) return false;
  if (mode === 'open-left') return startX <= edgeZone && dx >= threshold;
  if (mode === 'close-left') return dx <= -threshold;
  if (mode === 'close-right') return dx >= threshold;
  return false;
}

/**
 * Live horizontal offset for a drawer being dragged toward its closing edge.
 * Returns null while movement is too small or predominantly vertical.
 */
export function computeDrawerDragOffset({ startX, startY, currentX, currentY, direction }) {
  const dx = currentX - startX;
  const dy = currentY - startY;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX <= 10 || absX <= absY * SWIPE_AXIS_RATIO) return null;
  if (direction === 'close-left') return Math.min(0, dx);
  if (direction === 'close-right') return Math.max(0, dx);
  return null;
}

/**
 * Attaches passive horizontal swipe-to-dismiss listeners to a drawer element.
 * Streams live pixel offset via `onOffset(px)` and resets to `0` on release/cancel.
 */
export function attachSwipeDismiss(element, { direction, enabled = () => true, onDismiss, onOffset } = {}) {
  if (!element?.addEventListener) return () => {};
  const isEnabled = () => (typeof enabled === 'function' ? Boolean(enabled()) : Boolean(enabled));
  let start = null;
  let dragging = false;

  const reset = () => {
    start = null;
    if (dragging) {
      dragging = false;
      onOffset?.(0);
    }
  };

  const onStart = (event) => {
    if (!isEnabled() || event.touches?.length !== 1) return;
    if (hasHorizontalScrollAncestor(event.target)) return;
    const touch = event.touches[0];
    start = { x: touch.clientX, y: touch.clientY };
    dragging = false;
  };

  const onMove = (event) => {
    if (!start || !isEnabled() || event.touches?.length !== 1) return reset();
    const touch = event.touches[0];
    const offset = computeDrawerDragOffset({
      startX: start.x,
      startY: start.y,
      currentX: touch.clientX,
      currentY: touch.clientY,
      direction,
    });
    if (offset === null) return;
    dragging = true;
    onOffset?.(offset);
  };

  const onEnd = (event) => {
    if (!start || !isEnabled()) return reset();
    const touch = event.changedTouches?.[0];
    const origin = start;
    reset();
    if (!touch) return;
    if (classifySwipe({
      startX: origin.x,
      startY: origin.y,
      endX: touch.clientX,
      endY: touch.clientY,
      mode: direction,
    })) {
      onDismiss?.();
    }
  };

  element.addEventListener('touchstart', onStart, { passive: true });
  element.addEventListener('touchmove', onMove, { passive: true });
  element.addEventListener('touchend', onEnd, { passive: true });
  element.addEventListener('touchcancel', reset, { passive: true });

  return () => {
    reset();
    element.removeEventListener('touchstart', onStart);
    element.removeEventListener('touchmove', onMove);
    element.removeEventListener('touchend', onEnd);
    element.removeEventListener('touchcancel', reset);
  };
}

/**
 * Attaches passive left-edge swipe listeners to open the mobile navigation drawer.
 * Ignores touches while a modal dialog is open or inside horizontally scrollable boxes.
 */
export function attachEdgeSwipeOpen(element, { enabled = () => true, onOpen, edgeZone = EDGE_SWIPE_ZONE } = {}) {
  if (!element?.addEventListener) return () => {};
  const isEnabled = () => (typeof enabled === 'function' ? Boolean(enabled()) : Boolean(enabled));
  let start = null;

  const cancel = () => { start = null; };

  const onStart = (event) => {
    if (!isEnabled() || event.touches?.length !== 1) return;
    if (element.ownerDocument?.querySelector?.('[aria-modal="true"]')) return;
    const touch = event.touches[0];
    if (touch.clientX > edgeZone) return;
    if (hasHorizontalScrollAncestor(event.target)) return;
    start = { x: touch.clientX, y: touch.clientY };
  };

  const onEnd = (event) => {
    if (!start || !isEnabled()) return cancel();
    const touch = event.changedTouches?.[0];
    const origin = start;
    cancel();
    if (!touch) return;
    if (classifySwipe({
      startX: origin.x,
      startY: origin.y,
      endX: touch.clientX,
      endY: touch.clientY,
      mode: 'open-left',
      edgeZone,
    })) {
      onOpen?.();
    }
  };

  element.addEventListener('touchstart', onStart, { passive: true });
  element.addEventListener('touchend', onEnd, { passive: true });
  element.addEventListener('touchcancel', cancel, { passive: true });

  return () => {
    cancel();
    element.removeEventListener('touchstart', onStart);
    element.removeEventListener('touchend', onEnd);
    element.removeEventListener('touchcancel', cancel);
  };
}

/**
 * Svelte action triggering `onLongPress({ x, y, target })` after holding one finger
 * still for `duration` ms. Suppresses the following synthetic `click` and `contextmenu`
 * so releasing the finger does not immediately open the row or dismiss the menu.
 */
export function longPress(node, params = {}) {
  let options = params || {};
  let timer = null;
  let origin = null;
  let suppressedUntil = 0;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    origin = null;
  };

  const onTouchStart = (event) => {
    if (options.enabled === false || event.touches?.length !== 1) return clear();
    const touch = event.touches[0];
    origin = { x: touch.clientX, y: touch.clientY };
    const delay = options.duration ?? LONG_PRESS_MS;
    timer = setTimeout(() => {
      timer = null;
      const point = origin;
      origin = null;
      if (!point) return;
      suppressedUntil = Date.now() + SUPPRESS_CLICK_MS;
      try {
        node.ownerDocument?.defaultView?.navigator?.vibrate?.(10);
      } catch {
        // vibration is optional and unavailable on iOS Safari
      }
      options.onLongPress?.({ x: point.x, y: point.y, target: node });
    }, delay);
  };

  const onTouchMove = (event) => {
    if (!origin || event.touches?.length !== 1) return clear();
    const touch = event.touches[0];
    if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > LONG_PRESS_MOVE_LIMIT) {
      clear();
    }
  };

  const suppress = (event) => {
    if (Date.now() >= suppressedUntil) return;
    event.preventDefault();
    event.stopPropagation();
  };

  node.addEventListener('touchstart', onTouchStart, { passive: true });
  node.addEventListener('touchmove', onTouchMove, { passive: true });
  node.addEventListener('touchend', clear, { passive: true });
  node.addEventListener('touchcancel', clear, { passive: true });
  node.addEventListener('click', suppress, true);
  node.addEventListener('contextmenu', suppress, true);

  return {
    update(next) {
      options = next || {};
      if (options.enabled === false) clear();
    },
    destroy() {
      clear();
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('touchend', clear);
      node.removeEventListener('touchcancel', clear);
      node.removeEventListener('click', suppress, true);
      node.removeEventListener('contextmenu', suppress, true);
    },
  };
}
