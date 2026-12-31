// Lightweight in-memory SWR cache for Cloud views.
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
