import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Header from './Header.svelte';
import { locale, uiText } from '../lib/strings.js';
import { HOVER_DELAY } from '../lib/tooltip.js';
import { isSearching, searchQuery, searchResults, searchHasMore, searchTotal } from '../stores.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';
import { cloudSession } from '../lib/cloud/session.js';

function jsonResponse(data, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    async json() { return data; },
    async text() { return JSON.stringify(data); },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  locale.set('en');
  searchQuery.set('');
  searchResults.set([]);
  searchHasMore.set(false);
  searchTotal.set(0);
  isSearching.set(false);
  cloudSession.set({ status: 'anonymous', user: null });
});

afterEach(() => {
  vi.useRealTimers();
});

test('Header показывает поиск, грузит теги и запускает поиск по таймеру', async () => {
  const fetchMock = vi.fn(async (url, init = {}) => {
    if (url === '/api/cloud/tags') {
      return jsonResponse(['alpha', 'beta']);
    }

    if (url === '/api/cloud/search' && init.method === 'POST') {
      return jsonResponse({
        results: [{ id: '1', path: 'notes/Alpha.md', name: 'Alpha', excerpt: 'alpha result' }],
        total: 1,
        hasMore: false,
      });
    }

    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Header);

  const input = screen.getByPlaceholderText(uiText.header.search);
  await fireEvent.input(input, { target: { value: '#alp' } });
  await fireEvent.focus(input);
  await waitFor(() => expect(screen.getByText('#alpha')).toBeTruthy());

  await fireEvent.click(screen.getByText('#alpha'));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/cloud/search', expect.objectContaining({
    method: 'POST',
  })));

  const searchCall = fetchMock.mock.calls.find(([url]) => url === '/api/cloud/search');
  expect(JSON.parse(searchCall[1].body)).toEqual({
    query: '#alpha',
    limit: 50,
    offset: 0,
  });
  expect(get(searchResults)).toEqual([
    { id: '1', path: 'notes/Alpha.md', name: 'Alpha', excerpt: 'alpha result' },
  ]);
  expect(get(isSearching)).toBe(false);
});

test('Header выполняет обычный поиск по вводу и очищает состояние по Escape', async () => {
  const fetchMock = vi.fn(async (url, init = {}) => {
    if (url === '/api/cloud/tags') {
      return jsonResponse(['alpha']);
    }

    if (url === '/api/cloud/search' && init.method === 'POST') {
      return jsonResponse({
        results: [{ id: '2', path: 'notes/Beta.md', name: 'Beta', excerpt: 'beta result' }],
        total: 1,
        hasMore: false,
      });
    }

    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Header);

  const input = screen.getByPlaceholderText(uiText.header.search);
  await fireEvent.input(input, { target: { value: 'beta' } });
  expect(get(isSearching)).toBe(false);

  await vi.advanceTimersByTimeAsync(300);
  await waitFor(() => expect(get(searchResults)).toEqual([
    { id: '2', path: 'notes/Beta.md', name: 'Beta', excerpt: 'beta result' },
  ]));
  expect(get(searchQuery)).toBe('beta');

  await fireEvent.keyDown(input, { key: 'Escape' });
  expect(input.value).toBe('');
  expect(get(searchQuery)).toBe('');
  expect(get(searchResults)).toEqual([]);
  expect(get(isSearching)).toBe(false);
});

test('Header показывает восстановленный запрос', () => {
  searchQuery.set('alpha body');

  render(Header);

  const input = screen.getByPlaceholderText(uiText.header.search);
  expect(input.value).toBe('alpha body');
});

test('Header растягивает поиск и показывает quick note справа', async () => {
  const quickNoteHandler = vi.fn();
  render(Header, { events: { createQuickNote: quickNoteHandler } });

  const header = screen.getByRole('banner');
  expect(header.className).toContain('window-content-bar');
  expect(header.className).toContain('window-drag-bar');
  const input = screen.getByPlaceholderText(uiText.header.search);
  expect(input.parentElement.className).toContain('flex-1');
  expect(screen.queryByRole('button', { name: uiText.sidebar.quickNoteFromClipboard })).toBeNull();
});

test('Header показывает меню или кнопку назад согласно props', async () => {
  const homeHandler = vi.fn();
  render(Header, { props: { showBack: true, showSearch: true }, events: { goHome: homeHandler } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.header.back }));
  expect(homeHandler).toHaveBeenCalledTimes(1);
});

test('Header не даёт старому поисковому ответу перезаписать новый', async () => {
  const alpha = deferred();
  const beta = deferred();

  const fetchMock = vi.fn((url, init = {}) => {
    if (url === '/api/cloud/tags') {
      return Promise.resolve(jsonResponse([]));
    }

    if (url === '/api/cloud/search' && init.method === 'POST') {
      const { query } = JSON.parse(init.body);
      if (query === 'alpha') return alpha.promise;
      if (query === 'beta') return beta.promise;
    }

    return Promise.resolve(jsonResponse({}, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Header);

  const input = screen.getByPlaceholderText(uiText.header.search);

  await fireEvent.input(input, { target: { value: 'alpha' } });
  await vi.advanceTimersByTimeAsync(300);
  await flushPromises();
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/cloud/search')).toHaveLength(1);

  await fireEvent.input(input, { target: { value: 'beta' } });
  await vi.advanceTimersByTimeAsync(300);
  await flushPromises();
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/cloud/search')).toHaveLength(2);

  beta.resolve(jsonResponse({ results: [{ id: '2', path: 'notes/Beta.md', name: 'Beta', excerpt: 'new result' }], total: 1, hasMore: false }));
  await vi.advanceTimersByTimeAsync(0);
  await flushPromises();
  expect(get(searchResults)).toEqual([
    { id: '2', path: 'notes/Beta.md', name: 'Beta', excerpt: 'new result' },
  ]);

  alpha.resolve(jsonResponse({ results: [{ id: '1', path: 'notes/Alpha.md', name: 'Alpha', excerpt: 'old result' }], total: 1, hasMore: false }));
  await flushPromises();

  expect(get(searchQuery)).toBe('beta');
  expect(get(searchResults)).toEqual([
    { id: '2', path: 'notes/Beta.md', name: 'Beta', excerpt: 'new result' },
  ]);
  expect(get(isSearching)).toBe(false);
});

test('Header диспатчит toggleSidebar', async () => {
  const sidebarHandler = vi.fn();
  render(Header, { events: { toggleSidebar: sidebarHandler } });

  await fireEvent.click(screen.getByRole('button', { name: uiText.header.openSidebar }));
  expect(sidebarHandler).toHaveBeenCalledTimes(1);
});

test('Header показывает стрелку назад из открытой заметки на desktop', async () => {
  const homeHandler = vi.fn();
  const sidebarHandler = vi.fn();
  render(Header, {
    props: { noteOpen: true, showBack: true, showSearch: false },
    events: { goHome: homeHandler, toggleSidebar: sidebarHandler },
  });

  await fireEvent.click(screen.getByRole('button', { name: uiText.header.back }));
  expect(homeHandler).toHaveBeenCalledTimes(1);
  await fireEvent.click(screen.getByRole('button', { name: uiText.header.openSidebar }));
  expect(sidebarHandler).toHaveBeenCalledTimes(1);
});

test('Header показывает действие закрытия панели, когда сайдбар открыт', async () => {
  const sidebarHandler = vi.fn();
  render(Header, {
    props: { showBack: true, showSearch: false, sidebarOpen: true },
    events: { toggleSidebar: sidebarHandler },
  });

  await fireEvent.click(screen.getByRole('button', { name: uiText.header.closeSidebar }));
  expect(sidebarHandler).toHaveBeenCalledTimes(1);
});

// --- Cloud: only the granted note capabilities stay on screen -----------------

test('Cloud: поиск, тег-подсказки, quick note и папка скрыты; новая заметка остаётся; запросов нет', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  const fetchMock = vi.fn(async () => jsonResponse([], true));
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Header, { showBack: true, showSearch: true, newFolderInHeader: true, newNoteInHeader: true });

  expect(screen.queryByPlaceholderText(uiText.header.search), 'no search field without the capability').toBeNull();
  expect(screen.queryByRole('button', { name: uiText.sidebar.quickNoteFromClipboard }), 'quick note lives in the Local sidebar').toBeNull();
  expect(screen.queryByRole('button', { name: uiText.header.back }), 'navigation back stays').toBeTruthy();
  expect(screen.queryByRole('button', { name: uiText.header.openSidebar }), 'no sidebar to toggle').toBeNull();
  expect(screen.queryByTestId('header-new-folder')).toBeNull();
  expect(screen.getByTestId('header-new-note'), 'note creation is a granted capability').toBeTruthy();
  // Focus and input nowhere near a tag suggestion: no /api/tags, no /api/search.
  expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([]);
});
// --- Task 7 acceptance regression: the real Cloud dashboard combination -------
// App passes showSearch={isDashboardRoute && caps.search}; Cloud grants no search
// capability, so the phone dashboard renders showSearch:false with creation on.
test('Cloud: showSearch false mit newNoteInHeader zeigt Notizerstellung, keine Suche, keine Requests', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  const fetchMock = vi.fn(async () => jsonResponse([], true));
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const newNoteHandler = vi.fn();
  render(Header, {
    props: {
      showBack: false,
      showSearch: false,
      newFolderInHeader: true,
      newNoteInHeader: true,
    },
    events: { newNote: newNoteHandler },
  });

  const noteButton = screen.getByTestId('header-new-note');
  expect(screen.queryByPlaceholderText(uiText.header.search), 'no search field without the capability').toBeNull();
  expect(screen.queryByRole('button', { name: uiText.sidebar.quickNoteFromClipboard }), 'quick note stays capability-gated').toBeNull();
  expect(screen.queryByTestId('header-new-folder'), 'folder stays capability-gated').toBeNull();

  await fireEvent.click(noteButton);
  expect(newNoteHandler).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([]);
});

test('Cloud: Header показывает меню аккаунта справа и диспатчит openSettings', async () => {
  const user = { id: 'user-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1737000000000 };
  cloudSession.set({ status: 'verified', user });
  configureVaultRuntime(createCloudRuntime({
    user,
    vaultId: 'vault-1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  const onOpenSettings = vi.fn();
  render(Header, {
    props: { showBack: false, showSearch: false },
    events: { openSettings: onOpenSettings },
  });

  expect(screen.queryByTestId('cloud-mode')).toBeNull();
  const trigger = screen.getByTestId('cloud-account-menu-trigger');
  await fireEvent.click(trigger);
  await waitFor(() => expect(screen.getByTestId('cloud-account-menu')).toBeTruthy());
  expect(screen.getByTestId('cloud-account-email').textContent).toBe(user.email);
  await fireEvent.click(screen.getByRole('menuitem', { name: uiText.sidebar.settings }));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
});

test('Header использует центрированную 3-колоночную сетку с поиском и обычный flex без поиска', () => {
  const { unmount } = render(Header, { props: { showSearch: true } });
  const searchHeader = screen.getByRole('banner');
  expect(searchHeader.className).toContain('sm:grid');
  expect(searchHeader.className).toContain('sm:grid-cols-[minmax(auto,1fr)_minmax(0,36rem)_minmax(auto,1fr)]');
  unmount();

  render(Header, { props: { showSearch: false, title: 'Settings' } });
  const plainHeader = screen.getByRole('banner');
  expect(plainHeader.className).toContain('flex');
  expect(plainHeader.className).not.toContain('sm:grid');
});
