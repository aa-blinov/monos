// Lightweight in-memory SWR cache and loader helper for Cloud views.
// Cleared on logout, 401, or account switch in session.js so no data ever crosses accounts.

const store = new Map();

export function getViewCache(key) {
  return store.has(key) ? store.get(key) : undefined;
}

export function setViewCache(key, value) {
  if (!key) return;
  store.set(key, value);
}

export function invalidateViewCache(prefix = '') {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of [...store.keys()]) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

export function clearViewCache() {
  store.clear();
}

/**
 * Creates a request-guarded SWR loader bound to a view cache key.
 * Returns stale data immediately when available while refreshing in the background,
 * ignores out-of-order responses, and avoids overwriting cached data on error.
 */
export function createViewLoader({ key, fetcher, onData, onState = () => {}, onError = () => {} }) {
  let reqId = 0;

  return async function load({ silent = false } = {}) {
    const cached = key ? getViewCache(key) : undefined;
    const hasCached = cached !== undefined;
    if (hasCached) onData(cached);
    if (!silent && !hasCached) onState({ loading: true, refreshing: false });
    else if (hasCached) onState({ loading: false, refreshing: true });

    const id = ++reqId;
    try {
      const value = await fetcher();
      if (id !== reqId) return undefined;
      if (key) setViewCache(key, value);
      onData(value);
      onError(null);
      onState({ loading: false, refreshing: false });
      return value;
    } catch (err) {
      if (id !== reqId) return undefined;
      onError(err);
      onState({ loading: false, refreshing: false });
      return undefined;
    }
  };
}
