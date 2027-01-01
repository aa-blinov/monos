// Touch pull-to-refresh controller active only when scroll container is at top.

export function createPullToRefreshController({ threshold = 64, maxPull = 96, onRefresh } = {}) {
  let startY = null;
  let pulling = false;
  let distance = 0;
  let refreshing = false;

  function canStart(scrollEl, target) {
    if (refreshing || !scrollEl || scrollEl.scrollTop > 2) return false;
    if (target && typeof target.closest === 'function') {
      if (target.closest('[role="dialog"], [data-testid="filter-sheet"], input, textarea, select')) return false;
    }
    return true;
  }

  return {
    get state() {
      return { pulling, distance, refreshing, ready: distance >= threshold };
    },
    onTouchStart(event, scrollEl) {
      const touch = event?.touches?.[0];
      if (!touch || !canStart(scrollEl, event?.target)) {
        startY = null;
        return;
      }
      startY = touch.clientY;
    },
    onTouchMove(event, scrollEl) {
      if (startY === null || refreshing) return { pulling: false, distance: 0, ready: false };
      if (scrollEl && scrollEl.scrollTop > 2) {
        startY = null;
        pulling = false;
        distance = 0;
        return { pulling, distance, ready: false };
      }
      const touch = event?.touches?.[0];
      if (!touch) return { pulling, distance, ready: distance >= threshold };
      const dy = touch.clientY - startY;
      if (dy <= 0) {
        pulling = false;
        distance = 0;
        return { pulling, distance, ready: false };
      }
      pulling = true;
      distance = Math.min(maxPull, Math.round(dy * 0.55));
      return { pulling, distance, ready: distance >= threshold };
    },
    cancel() {
      startY = null;
      pulling = false;
      if (!refreshing) distance = 0;
    },
    async onTouchEnd() {
      const shouldRefresh = pulling && distance >= threshold && !refreshing;
      startY = null;
      pulling = false;
      if (!shouldRefresh) {
        distance = 0;
        return false;
      }
      refreshing = true;
      distance = threshold;
      try {
        await onRefresh?.();
      } finally {
        refreshing = false;
        distance = 0;
      }
      return true;
    },
  };
}
