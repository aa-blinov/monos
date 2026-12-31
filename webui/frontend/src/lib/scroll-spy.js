/**
 * Area-based, requestAnimationFrame-throttled scroll-spy helper for settings pages.
 * Tracks whichever section fills the largest vertical share of the scroll container,
 * and temporarily locks selection after a navigation click so short trailing sections
 * stay highlighted during smooth scrolling.
 */

export function findMostVisibleSection(scroller, items, doc = typeof document !== 'undefined' ? document : null) {
  if (!scroller || !doc || !Array.isArray(items) || items.length === 0) return '';
  const box = scroller.getBoundingClientRect();
  let current = items[0]?.id || '';
  let bestArea = 0;
  for (const item of items) {
    const element = doc.getElementById(item.id);
    if (!element) continue;
    const rect = element.getBoundingClientRect();
    const visible = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
    if (visible > bestArea) {
      bestArea = visible;
      current = item.id;
    }
  }
  return current;
}

export function createScrollSpy({
  getScroller,
  getItems,
  onActive,
  lockMs = 1000,
  raf = (fn) => requestAnimationFrame(fn),
  cancelRaf = (id) => cancelAnimationFrame(id),
  now = () => Date.now(),
}) {
  let frameId = 0;
  let lockUntil = 0;

  function update() {
    const scroller = getScroller();
    if (!scroller || now() < lockUntil) return;
    const next = findMostVisibleSection(scroller, getItems());
    if (next) onActive(next);
  }

  return {
    schedule() {
      if (frameId) return;
      frameId = raf(() => {
        frameId = 0;
        update();
      });
    },
    lock() {
      lockUntil = now() + lockMs;
    },
    update,
    destroy() {
      if (frameId) {
        cancelRaf(frameId);
        frameId = 0;
      }
    },
  };
}
