// The note footer's property-panel orchestration lifted out of Editor.svelte: exactly one panel is
// open at a time, toggling the open one closes it and returns focus to its trigger, switching
// commits the outgoing panel's pending input first, an outside press or Escape closes, and a note
// change forgets the panel without committing. The component keeps every side effect (committing a
// typed due date, refocusing the trigger, the "…" menu flag) behind the two hooks; this module owns
// only the sequencing, so it tests headlessly with plain transition calls.

/**
 * @param {object} [hooks]
 * @param {(panel: string) => void} [hooks.onBeforeClose] called with the closing panel before state clears
 * @param {(panel: string, restoreFocus: boolean) => void} [hooks.onClose] called after state cleared
 */
export function createPropertyPanelController({ onBeforeClose = () => {}, onClose = () => {} } = {}) {
  let current = null;
  const listeners = new Set();
  const set = (next) => {
    current = next;
    listeners.forEach((run) => run(current));
  };

  function close({ restoreFocus = false } = {}) {
    if (!current) return null;
    const panel = current;
    onBeforeClose(panel);
    set(null);
    onClose(panel, restoreFocus);
    return { panel, restoreFocus };
  }

  return {
    subscribe(run) {
      listeners.add(run);
      run(current);
      return () => listeners.delete(run);
    },
    get current() {
      return current;
    },
    toggle(panel) {
      if (current === panel) {
        close({ restoreFocus: true });
        return;
      }
      close();
      set(panel);
    },
    close,
    /** Escape: closes the open panel and asks for focus back on its trigger; null when none was open. */
    escape() {
      if (!current) return null;
      return close({ restoreFocus: true });
    },
    /** A press outside the open panel (and off its anchor) closes it; returns whether it closed. */
    pressOutside({ insidePanel, onAnchor }) {
      if (!current || insidePanel || onAnchor) return false;
      close();
      return true;
    },
    /** Forgets the panel without committing or restoring focus (the note changed). */
    reset() {
      if (current) set(null);
    },
  };
}
