import { persisted } from './stores/persisted.js';

// Custom user stylesheet (`userstyle.css` equivalent) persisted in localStorage
// and synced with Cloud preferences. Pass `?safemode=1` in the URL to temporarily
// disable custom styles if a rule ever hides the settings button.

const STYLE_ELEMENT_ID = 'monos-user-css';

export const userCss = persisted('userCss', '', {
  server: true,
  serialize: (v) => String(v ?? ''),
  deserialize: (s) => String(s ?? ''),
});

export function isSafeMode(search = typeof window !== 'undefined' ? window.location.search : '') {
  try {
    return new URLSearchParams(String(search || '')).get('safemode') === '1';
  } catch {
    return false;
  }
}

export function applyUserCss(css, { doc = typeof document !== 'undefined' ? document : null, search } = {}) {
  if (!doc?.head) return false;
  const existing = doc.getElementById(STYLE_ELEMENT_ID);
  if (isSafeMode(search) || !String(css || '').trim()) {
    existing?.remove();
    return false;
  }
  const el = existing || doc.createElement('style');
  el.id = STYLE_ELEMENT_ID;
  el.textContent = String(css);
  if (!existing) doc.head.appendChild(el);
  return true;
}
