import { tryChunkReloadOnce } from './chunk-reload.js';

const CHECK_EVERY_MS = 5 * 60_000;
// A person who stepped away loses nothing to a reload; one who is reading would lose their place.
const AWAY_MS = 60_000;
const IDLE_MS = 10 * 60_000;
const INPUT_EVENTS = ['keydown', 'pointerdown', 'wheel'];

/** The version this page was built as, "2027.1.2 (af2cf2f)"; empty outside a build. */
export function pageVersion(doc = globalThis.document) {
  return doc?.querySelector?.('meta[name="monos-version"]')?.getAttribute('content') || '';
}

/** Something on the page that a reload would take away: unsaved text, an open dialog, a field in use, a recording. */
export function pageIsBusy(win = window) {
  const doc = win.document;
  // The editor already answers "may I leave?" through beforeunload, so the same question is asked here.
  if (!win.dispatchEvent(new win.Event('beforeunload', { cancelable: true }))) return true;
  if (doc.querySelector('[role="dialog"], [data-keep-page="true"]')) return true;
  return ['INPUT', 'TEXTAREA'].includes(doc.activeElement?.tagName);
}

async function fetchLiveVersion() {
  const res = await fetch('/version.json', { cache: 'no-store' });
  return res.ok ? (await res.json()).version : '';
}

/** Moves an open page to a new deploy on its own, while nobody is using it. Returns the stop function. */
export function watchForUpdate({
  current = pageVersion(),
  win = window,
  isBusy = () => pageIsBusy(win),
  liveVersion = fetchLiveVersion,
  reload = tryChunkReloadOnce,
  now = Date.now,
} = {}) {
  if (!current) return () => {};
  const doc = win.document;
  let lastInput = now();

  const check = async (quietMs) => {
    const live = await liveVersion().catch(() => '');
    if (live && live !== current && now() - lastInput >= quietMs && !isBusy()) reload();
  };
  const onInput = () => { lastInput = now(); };
  const onVisibility = () => { if (!doc.hidden) void check(AWAY_MS); };

  for (const name of INPUT_EVENTS) win.addEventListener(name, onInput, { capture: true, passive: true });
  doc.addEventListener('visibilitychange', onVisibility);
  const timer = win.setInterval(() => void check(doc.hidden ? AWAY_MS : IDLE_MS), CHECK_EVERY_MS);
  return () => {
    for (const name of INPUT_EVENTS) win.removeEventListener(name, onInput, { capture: true });
    doc.removeEventListener('visibilitychange', onVisibility);
    win.clearInterval(timer);
  };
}
