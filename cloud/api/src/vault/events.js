import { AsyncLocalStorage } from 'node:async_hooks';

// Lightweight per-user in-process event bus for Cloud Server-Sent Events.
// Caps concurrent streams per user so a runaway tab loop cannot exhaust memory.

const MAX_LISTENERS_PER_USER = 16;
const clientContext = new AsyncLocalStorage();

export function runWithEventClientId(clientId, fn) {
  const clean = typeof clientId === 'string' ? clientId.trim().slice(0, 64) : '';
  if (!clean) return fn();
  return clientContext.run(clean, fn);
}

export function createVaultEventBus({ maxPerUser = MAX_LISTENERS_PER_USER } = {}) {
  const listenersByUser = new Map(); // userId -> Set<entry>
  const closeHandlers = new Set();

  function subscribe(userId, listener, onClose = null) {
    if (!userId || typeof listener !== 'function') return () => {};
    let set = listenersByUser.get(userId);
    if (!set) {
      set = new Set();
      listenersByUser.set(userId, set);
    }
    if (set.size >= maxPerUser) {
      const oldest = set.values().next().value;
      if (oldest) {
        set.delete(oldest);
        if (oldest.onClose) {
          closeHandlers.delete(oldest.onClose);
          try { oldest.onClose(); } catch { /* ignore */ }
        }
      }
    }
    const entry = { listener, onClose };
    set.add(entry);
    if (onClose) closeHandlers.add(onClose);

    return () => {
      const current = listenersByUser.get(userId);
      if (current) {
        current.delete(entry);
        if (current.size === 0) listenersByUser.delete(userId);
      }
      if (onClose) closeHandlers.delete(onClose);
    };
  }

  function publish(userId, event) {
    if (!userId || !event) return;
    const set = listenersByUser.get(userId);
    if (!set || set.size === 0) return;
    const clientId = clientContext.getStore();
    const payload = { ...event, ...(clientId && !event.clientId ? { clientId } : {}), ts: Date.now() };
    for (const entry of [...set]) {
      try {
        entry.listener(payload);
      } catch {
        set.delete(entry);
      }
    }
  }

  function close() {
    for (const onClose of [...closeHandlers]) {
      closeHandlers.delete(onClose);
      try { onClose(); } catch { /* ignore */ }
    }
    listenersByUser.clear();
  }

  function listenerCount(userId) {
    if (userId !== undefined) return listenersByUser.get(userId)?.size ?? 0;
    let total = 0;
    for (const set of listenersByUser.values()) total += set.size;
    return total;
  }

  return { subscribe, publish, close, listenerCount };
}
