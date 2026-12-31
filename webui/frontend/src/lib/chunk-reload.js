const RELOAD_KEY = 'monosChunkReloadAt';
const RELOAD_COOLDOWN_MS = 30_000;

export function isChunkLoadError(err) {
  const msg = String(err?.message || err || '');
  const name = String(err?.name || '');
  return (
    name === 'ChunkLoadError'
    || /Failed to fetch dynamically imported module/i.test(msg)
    || /Importing a module script failed/i.test(msg)
    || /Failed to load module script/i.test(msg)
    || /Loading chunk [\w-]+ failed/i.test(msg)
    || /MIME type/i.test(msg)
  );
}

export function tryChunkReloadOnce({
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  reload = typeof window !== 'undefined' ? () => window.location.reload() : () => {},
  now = Date.now(),
} = {}) {
  if (!online) return false;
  try {
    const last = Number(storage?.getItem?.(RELOAD_KEY) || 0);
    if (last > 0 && now - last < RELOAD_COOLDOWN_MS) return false;
    storage?.setItem?.(RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}
