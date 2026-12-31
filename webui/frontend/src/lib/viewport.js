import { readable } from 'svelte/store';

export const PHONE_MEDIA_QUERY = '(max-width: 639px)';

function readMatches(win = typeof window === 'undefined' ? null : window) {
  if (!win || typeof win.matchMedia !== 'function') return false;
  return Boolean(win.matchMedia(PHONE_MEDIA_QUERY).matches);
}

/** Reactive boolean store tracking phone-width viewports (<= 639px). */
export function createIsPhoneStore(win = typeof window === 'undefined' ? null : window) {
  return readable(readMatches(win), (set) => {
    if (!win || typeof win.matchMedia !== 'function') return () => {};
    const mql = win.matchMedia(PHONE_MEDIA_QUERY);
    const update = () => set(Boolean(mql.matches));
    update();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => mql.removeEventListener('change', update);
    }
    return () => {};
  });
}

export const isPhone = createIsPhoneStore();
