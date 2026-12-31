import { announceNotesPulled } from './note-refresh.js';

/**
 * Changes made to the notes folder outside Monos — an agent in the terminal, another editor — come from the
 * backend as server-sent events (GET /api/events). The open note reads its file again (as after a sync), and
 * `onFiles` lets the app refresh the board and the tree. The browser reconnects a dropped stream on its own.
 *
 * @param {{ onFiles?: (paths: string[]) => void, onReview?: () => void, EventSourceImpl?: typeof EventSource }} options
 * @returns {() => void} closes the stream
 */
export function listenForNoteChanges({ onFiles = () => {}, onReview = () => {}, EventSourceImpl = globalThis.EventSource } = {}) {
  if (typeof EventSourceImpl !== 'function') return () => {};
  const source = new EventSourceImpl('/api/events');
  source.onmessage = (message) => {
    let event;
    try { event = JSON.parse(message.data); } catch { return; }
    // The agent's changes waiting for review changed (agent-review.js on the backend).
    if (event?.type === 'agent-review') {
      onReview();
      return;
    }
    if (event?.type !== 'files' || !Array.isArray(event.paths)) return;
    announceNotesPulled();
    onFiles(event.paths);
  };
  return () => source.close();
}

/**
 * Live cross-device and MCP updates for Monos Cloud via SSE (GET /api/cloud/events),
 * paired with focus/visibility refresh so sleeping mobile tabs catch up immediately.
 *
 * @param {{ onChanged?: (event: object) => void, EventSourceImpl?: typeof EventSource, doc?: Document, win?: Window, debounceMs?: number, focusThrottleMs?: number, now?: () => number }} options
 * @returns {() => void}
 */
const SELF_SUPPRESSIBLE_KINDS = new Set([
  'note_updated',
  'note_created',
  'note_deleted',
  'note_moved',
  'note_renamed',
  'folder_created',
  'folder_deleted',
  'folder_renamed',
  'folder_moved',
  'preferences_changed',
  'templates_changed',
  'saved_searches_changed',
  'comments_changed',
]);

export function listenForCloudEvents({
  onChanged = () => {},
  onReconnect = null,
  onUnauthorized = null,
  selfClientId = '',
  EventSourceImpl = globalThis.EventSource,
  doc = globalThis.document,
  win = globalThis.window,
  debounceMs = 150,
  focusThrottleMs = 2000,
  now = () => Date.now(),
} = {}) {
  let timer = null;
  let lastFocusAt = 0;
  let closed = false;
  let hasOpened = false;

  const notify = (event) => {
    if (closed) return;
    announceNotesPulled();
    onChanged(event);
  };

  const scheduleNotify = (event) => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      notify(event);
    }, debounceMs);
  };

  let source = null;
  if (typeof EventSourceImpl === 'function') {
    source = new EventSourceImpl('/api/cloud/events', { withCredentials: true });
    source.onopen = () => {
      if (closed) return;
      if (!hasOpened) {
        hasOpened = true;
        return;
      }
      scheduleNotify({ type: 'sse_reconnect' });
      onReconnect?.();
    };
    source.onerror = () => {
      if (closed) return;
      if (typeof onUnauthorized === 'function' && source.readyState === 2) {
        onUnauthorized();
      }
    };
    source.onmessage = (message) => {
      let event;
      try { event = JSON.parse(message.data); } catch { return; }
      if (event?.type !== 'vault_changed') return;
      if (selfClientId && event.clientId === selfClientId && SELF_SUPPRESSIBLE_KINDS.has(event.kind)) {
        return;
      }
      if (event.kind === 'preferences_changed' || event.kind === 'templates_changed' || event.kind === 'saved_searches_changed') {
        return;
      }
      if (event.kind === 'comments_changed' || event.kind === 'shares_changed' || event.kind === 'notifications_changed') {
        onChanged(event);
        return;
      }
      scheduleNotify(event);
    };
  }

  const refreshOnFocus = () => {
    if (closed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const t = now();
    if (lastFocusAt > 0 && t - lastFocusAt < focusThrottleMs) return;
    lastFocusAt = t;
    notify({ type: 'focus_refresh' });
  };
  const onVisibility = () => {
    if (doc?.visibilityState === 'visible') refreshOnFocus();
  };

  doc?.addEventListener?.('visibilitychange', onVisibility);
  win?.addEventListener?.('focus', refreshOnFocus);

  return () => {
    closed = true;
    if (timer) { clearTimeout(timer); timer = null; }
    source?.close?.();
    doc?.removeEventListener?.('visibilitychange', onVisibility);
    win?.removeEventListener?.('focus', refreshOnFocus);
  };
}
