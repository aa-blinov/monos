import { writable } from 'svelte/store';
import { safeDecode } from './note-url.js';

function readWindowLocation() {
  if (typeof window === 'undefined' || !window.location) {
    return { pathname: '/', search: '', hash: '' };
  }
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
    hash: window.location.hash || '',
  };
}

/** Reactive store tracking the browser's current pathname, search, and hash. */
export const location = writable(readWindowLocation());

/** Returns the reactive location store (drop-in replacement for svelte-routing's useLocation). */
export function useLocation() {
  return location;
}

/** Re-reads window.location into the reactive store. */
export function syncLocation() {
  location.set(readWindowLocation());
}

/**
 * Navigates to an in-app URL using the History API and updates the reactive store.
 * @param {string} to
 * @param {{ replace?: boolean }} [options]
 */
export function navigate(to, { replace = false } = {}) {
  if (typeof window !== 'undefined' && window.history) {
    if (replace) {
      window.history.replaceState({}, '', to);
    } else {
      window.history.pushState({}, '', to);
    }
    syncLocation();
    return;
  }
  const q = to.indexOf('?');
  const h = to.indexOf('#');
  const endPath = q >= 0 && (h < 0 || q < h) ? q : (h >= 0 ? h : to.length);
  const endSearch = h >= 0 && h >= endPath ? h : to.length;
  location.set({
    pathname: to.slice(0, endPath) || '/',
    search: q >= 0 && q < endSearch ? to.slice(q, endSearch) : '',
    hash: h >= 0 ? to.slice(h) : '',
  });
}

/**
 * Extracts and decodes once the note path segment from `/notes/<path>`,
 * matching svelte-routing's `params['*']` contract, or null for non-note routes.
 * @param {string} pathname
 * @returns {string | null}
 */
export function noteRouteParam(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/notes/')) return null;
  return safeDecode(pathname.slice('/notes/'.length));
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('popstate', syncLocation);
}
