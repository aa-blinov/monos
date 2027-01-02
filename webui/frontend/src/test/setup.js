import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/svelte';

class MemoryStorage {
  constructor() {
    this.store = new Map();
  }

  clear() {
    this.store.clear();
  }

  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }

  setItem(key, value) {
    this.store.set(key, String(value));
  }

  removeItem(key) {
    this.store.delete(key);
  }
}

const storage = new MemoryStorage();

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: storage,
});

Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: storage,
});

// A plain function, not `vi.fn()`: `vi.restoreAllMocks()` in `afterEach` strips the implementation of a mock, and
// `matchMedia` then answered `undefined` for every test after the first. The kit's motion reads `.matches` off it,
// so a menu's transition threw and the click that opened the panel never finished.
//
// Reduced motion is on: the kit animates with CSS transitions, and jsdom runs no CSS and fires no `animationend`,
// so an element that leaves with a transition would never leave the page a test looks at. The kit says the same
// thing for a place with nobody to watch the motion.
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query) => ({
    matches: /prefers-reduced-motion/.test(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

Object.defineProperty(window, 'scrollTo', {
  configurable: true,
  value: vi.fn(),
});

// jsdom has no Web Animations API; Svelte 5 transitions call `element.animate(...)`.
if (typeof Element.prototype.animate !== 'function') {
  Element.prototype.animate = () => ({
    finished: Promise.resolve(),
    cancel() {},
    finish() {},
    play() {},
    pause() {},
    addEventListener() {},
    removeEventListener() {},
    onfinish: null,
    oncancel: null,
  });
}
// `animate:` asks the element whether a transition is already running on it before it measures the move.
if (typeof Element.prototype.getAnimations !== 'function') Element.prototype.getAnimations = () => [];

// jsdom lays nothing out and has no `ResizeObserver`; Svelte 5 implements `bind:clientWidth` with it.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom lays nothing out and has no `scrollIntoView` at all; the app asks for it when a menu keeps its choice in view.
Object.defineProperty(Element.prototype, 'scrollIntoView', {
  configurable: true,
  value: () => {},
});

Object.defineProperty(window, 'innerWidth', {
  configurable: true,
  get: () => 1300,
});

beforeEach(async () => {
  storage.clear();
  storage.setItem('theme', 'gruvbox');
  storage.setItem('fontFamily', 'Golos Text');
  storage.setItem('fontFamilyDefaultGolos', 'true');
  storage.setItem('fontSize', 'medium');
  storage.setItem('lineHeight', 'normal');
  storage.setItem('contentWidth', 'wide');
  storage.setItem('contentWidthDefaultMedium', 'true');
  storage.setItem('editorFontSize', 'md');

  // Every component test gets an explicit Cloud runtime.
  const vaultRuntime = await import('../lib/vault/runtime.js');
  const { CLOUD_PARITY_CAPABILITIES } = await import('../lib/vault/contract.js');
  vaultRuntime.configureVaultRuntime(vaultRuntime.createCloudRuntime({
    user: { id: 'test-user', email: 'test@monos.local', role: 'owner' },
    vaultId: 'test-vault',
    capabilities: CLOUD_PARITY_CAPABILITIES,
  }));

  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  document.body.innerHTML = '';
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  window.history.pushState({}, '', '/');
  (await import('../lib/router.js')).syncLocation();

  const stores = await import('../stores.js');
  stores.activeTheme.set('washi');
  stores.fontFamily.set('Golos Text');
  stores.fontSize.set('medium');
  stores.lineHeight.set('normal');
  stores.contentWidth.set('wide');
  stores.editorFontSize.set('md');
  stores.searchQuery.set('');
  stores.searchResults.set([]);
  stores.searchHasMore.set(false);
  stores.searchTotal.set(0);
  stores.searchLoadingMore.set(false);
  stores.isSearching.set(false);

  const sidebar = await import('../lib/sidebar.js');
  sidebar.setSidebarOpen(true);

  const dashboard = await import('../lib/dashboard.js');
  dashboard.homeRecentNotes.set([]);
  dashboard.homeRecentLoading.set(false);
  dashboard.homeRecentAppending.set(false);
  dashboard.homeRecentLoaded.set(false);
  dashboard.homeRecentError.set(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
