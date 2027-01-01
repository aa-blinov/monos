import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { tick } from 'svelte';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { navigate } from './lib/router.js';
import { locale, uiText } from './lib/strings.js';
import { activeTheme, themeMode, isSearching, noteSaveSignal, noteView, searchQuery, searchResults, searchHasMore, searchTotal, searchLoadingMore } from './stores.js';
import { homeRecentNotes, homeRecentLoaded, homeRecentError, homeRecentLoading, loadHomeRecentNotes } from './lib/dashboard.js';
import NotePageStub from './components/__mocks__/NotePageStub.svelte';
import CloudRoot from './components/CloudRoot.svelte';
import { cloudSession, configureCloudSessionReload, consumeReturnTo } from './lib/cloud/session.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from './lib/vault/runtime.js';
import { CLOUD_PARITY_CAPABILITIES } from './lib/vault/contract.js';

const CLOUD_CAPS = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];
const CLOUD_UUID_1 = '123e4567-e89b-42d3-a456-426614174001';
const CLOUD_UUID_2 = '123e4567-e89b-42d3-a456-426614174002';
const CLOUD_UUID_TODAY = '123e4567-e89b-42d3-a456-426614174003';
const cloudUser = { id: 'user-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1737000000000 };

async function boardLoaded() {
  await waitFor(() => {
    expect(globalThis.fetch.mock.calls.some(([url]) => String(url).includes('/api/cloud/notes?limit=36'))).toBe(true);
    expect(get(homeRecentLoading)).toBe(false);
  });
}

vi.mock('./components/Header.svelte', async () => ({
  default: (await import('./components/__mocks__/HeaderStub.svelte')).default,
}));

vi.mock('./components/Sidebar.svelte', async () => ({
  default: (await import('./components/__mocks__/SidebarStub.svelte')).default,
}));

vi.mock('./components/NotePage.svelte', () => ({
  default: NotePageStub,
}));

vi.mock('./components/CloudSettings.svelte', async () => ({
  default: (await import('./components/__mocks__/SettingsStub.svelte')).default,
}));

vi.mock('./components/TrashView.svelte', async () => ({
  default: (await import('./components/__mocks__/TrashViewStub.svelte')).default,
}));

vi.mock('./components/TemplateManager.svelte', async () => ({
  default: (await import('./components/__mocks__/TemplateManagerStub.svelte')).default,
}));

function createNoteButtons() {
  return screen.queryAllByRole('button', { name: /^(\+ )?(New note|Note)$/ });
}

let appModulePromise;
let App;
let toNavRef;
function loadApp() {
  appModulePromise ||= import('./App.svelte');
  return appModulePromise;
}

beforeAll(async () => {
  const module = await loadApp();
  App = module.default;
  toNavRef = module.toNavRef;
}, 30000);

function jsonResponse(data, ok = true, status = ok ? 200 : 404) {
  return {
    ok,
    status,
    async json() { return data; },
    async text() { return JSON.stringify(data); },
  };
}

function cloudSummary(overrides = {}) {
  return {
    id: CLOUD_UUID_1,
    path: 'Work/Alpha.md',
    name: 'Alpha',
    excerpt: 'alpha body',
    category: 'Work',
    tags: ['work'],
    pinned: false,
    version: 'v1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

function cloudListPage(notes, { total = notes.length, hasMore = false, offset = 0 } = {}) {
  return jsonResponse({ notes, total, limit: 36, offset, hasMore });
}

function installCloudRuntime(capabilities = CLOUD_CAPS) {
  configureVaultRuntime(createCloudRuntime({ user: cloudUser, vaultId: 'vault-1', capabilities, onUnauthorized: vi.fn() }));
}

function installCloudFetch(routes) {
  const calls = [];
  const mock = vi.fn(async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const method = init.method || 'GET';
    calls.push({ url, method, init });
    const route = routes[`${method} ${url}`] ?? routes[url];
    if (route === undefined) return jsonResponse({}, false);
    return typeof route === 'function' ? route(init) : route;
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  return { calls, mock };
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  window.history.pushState({}, '', '/');
  window.dispatchEvent(new PopStateEvent('popstate'));
  navigate('/', { replace: true });
  localStorage.clear();
  sessionStorage.clear();
  locale.set('en');
  searchQuery.set('');
  searchResults.set([]);
  searchHasMore.set(false);
  searchTotal.set(0);
  searchLoadingMore.set(false);
  isSearching.set(false);
  noteSaveSignal.set(null);
  activeTheme.set('washi');
  themeMode.set('system');
  noteView.set('list');
  installCloudRuntime(CLOUD_PARITY_CAPABILITIES);

  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.endsWith('/api/cloud/search') && init.method === 'POST') {
      return jsonResponse({
        results: [{ id: CLOUD_UUID_1, path: 'notes/Work/Alpha.md', name: 'Alpha', excerpt: 'alpha body and more text' }],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false,
      });
    }
    if (url.endsWith('/api/cloud/preferences')) return jsonResponse({ theme: 'washi' });
    if (url.endsWith('/api/cloud/templates')) return jsonResponse({ customTemplates: [], hiddenLibraryTemplateIds: [] });
    if (url.includes('/api/cloud/notifications')) return jsonResponse({ notifications: [], unreadCount: 0 });
    if (url.endsWith('/api/cloud/tags')) return jsonResponse(['work']);
    if (url.endsWith('/api/cloud/tree')) {
      return jsonResponse({
        path: 'notes',
        name: 'notes',
        is_dir: true,
        children: [{
          id: CLOUD_UUID_1,
          path: 'notes/Work/Alpha.md',
          name: 'Alpha.md',
          is_dir: false,
          children: [],
          metadata: { title: 'Alpha Note' },
        }],
      });
    }
    if (url.includes('/api/cloud/notes?limit=36&offset=0')) {
      return cloudListPage([cloudSummary({ name: 'Recent Note', excerpt: 'Recent excerpt' })]);
    }
    if (url === '/api/cloud/notes' && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      const portable = body.path || `${body.category ? `${body.category}/` : ''}${body.title || 'Untitled'}.md`;
      return jsonResponse({
        note: cloudSummary({
          id: CLOUD_UUID_2,
          path: portable,
          name: portable.split('/').pop().replace(/\.md$/, ''),
          content: body.content || '',
        }),
      }, true, 201);
    }
    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
});

afterEach(() => {
  cleanup();
  delete window.monosMenu;
  delete window.monosDesktop;
  cloudSession.set({ status: 'loading', user: null });
  consumeReturnTo();
  configureCloudSessionReload(() => {});
});

test('App загружает shell главной страницы', async () => {
  render(App);
  expect(screen.getByTestId('header-stub')).toBeTruthy();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
});

test('App shows a Not found page for an unknown address and keeps the address', async () => {
  window.history.pushState({}, '', '/nowhere/unknown');
  navigate('/nowhere/unknown', { replace: true });
  render(App);

  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy());
  expect(window.location.pathname).toBe('/nowhere/unknown');
});

test('the Not found page leads home', async () => {
  window.history.pushState({}, '', '/nowhere');
  navigate('/nowhere', { replace: true });
  render(App);

  await fireEvent.click(await screen.findByTestId('not-found-home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  expect(screen.getByText('search visible')).toBeTruthy();
});

test('App показывает результаты поиска и открывает заметку по UUID', async () => {
  searchQuery.set('alpha body');
  searchResults.set([{
    id: CLOUD_UUID_1,
    path: 'notes/Work/Alpha.md',
    name: 'Alpha',
    excerpt: 'alpha body and more text',
  }]);

  render(App);
  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());
  expect(screen.getByText('Work')).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));
  await waitFor(() => expect(window.location.pathname).toBe(`/notes/${CLOUD_UUID_1}`));
});

test('App восстанавливает глобальный поиск из URL после обновления страницы', async () => {
  window.history.pushState({}, '', '/?q=alpha%20body');
  window.dispatchEvent(new PopStateEvent('popstate'));
  render(App);

  await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
  expect(get(searchQuery)).toBe('alpha body');
  expect(fetch).toHaveBeenCalledWith('/api/cloud/search', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ query: 'alpha body', limit: 50, offset: 0 }),
  }));
});

test('App открывает экран настроек и навигацию из header', async () => {
  render(App);

  await fireEvent.click(screen.getByText('open settings'));
  await waitFor(() => expect(window.location.pathname).toBe('/settings'));
  await waitFor(() => expect(screen.getByTestId('settings-stub')).toBeTruthy());
  expect(screen.getByTestId('sidebar-shell')).toBeTruthy();
  expect(screen.getByTestId('header-stub')).toBeTruthy();

  await fireEvent.click(screen.getByText('open trash'));
  await waitFor(() => expect(window.location.pathname).toBe('/trash'));

  await fireEvent.click(screen.getByText('go home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  expect(screen.getByText('search visible')).toBeTruthy();
});

test('App сохраняет scroll дашборда при возврате из заметки', async () => {
  noteView.set('board');
  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  const boardScroll = document.querySelector('[data-board-scroll]');
  boardScroll.scrollTop = 420;
  await fireEvent.scroll(boardScroll);

  await fireEvent.click(screen.getByRole('button', { name: /Recent Note/ }));
  await waitFor(() => expect(window.location.pathname).toBe(`/notes/${CLOUD_UUID_1}`));
  const noteStub = await screen.findByTestId('note-page-stub');
  await fireEvent.click(within(noteStub).getByText('go home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  await waitFor(() => expect(document.querySelector('[data-board-scroll]').scrollTop).toBe(420));
});

test('App обновляет дашборд после фонового сохранения заметки', async () => {
  noteView.set('board');
  render(App);
  await boardLoaded();

  const callsBeforeSave = fetch.mock.calls.filter(([url]) => String(url).includes('/api/cloud/notes?limit=36')).length;
  noteSaveSignal.set({
    id: CLOUD_UUID_1,
    path: 'notes/Work/Alpha.md',
    modified: '2026-06-14T17:08:00.000Z',
    savedAt: Date.now(),
  });
  await waitFor(() => {
    const callsAfterSave = fetch.mock.calls.filter(([url]) => String(url).includes('/api/cloud/notes?limit=36')).length;
    expect(callsAfterSave).toBeGreaterThan(callsBeforeSave);
  });
});

test('App показывает дашборд на главной даже при list noteView', async () => {
  noteView.set('list');
  render(App);
  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  expect(screen.queryByText(uiText.app.emptyMobile)).toBeNull();
});

test('App позволяет открыть сайдбар в board view через кнопку Header', async () => {
  noteView.set('board');
  render(App);
  const sidebar = await waitFor(() => screen.getByTestId('sidebar-stub'));
  const sidebarShell = sidebar.parentElement;
  expect(sidebarShell.style.width).toBe('248px');

  await fireEvent.click(screen.getByText('toggle sidebar'));
  await waitFor(() => expect(sidebarShell.className).toContain('w-0'));

  await fireEvent.click(screen.getByText('toggle sidebar'));
  await waitFor(() => expect(sidebarShell.style.width).toBe('248px'));
});

test('App позволяет менять ширину сайдбара на desktop', async () => {
  render(App);
  const resizer = await waitFor(() => screen.getByRole('button', { name: uiText.app.resizeSidebar }));
  await fireEvent.keyDown(resizer, { key: 'ArrowRight' });
  expect(localStorage.getItem('sidebarWidth')).toBe('264');

  await fireEvent.keyDown(resizer, { key: 'Enter' });
  expect(localStorage.getItem('sidebarWidth')).toBe('304');
});

test('App: today note шлёт openIfExists неизменным и открывает существующую заметку', async () => {
  const createBodies = [];
  const defaultImpl = fetch.getMockImplementation();
  fetch.mockImplementation(async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.endsWith('/api/cloud/notes') && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      createBodies.push(body);
      return jsonResponse({
        note: cloudSummary({ id: CLOUD_UUID_TODAY, path: 'Daily/existing.md', name: 'existing' }),
      }, true, 200);
    }
    return defaultImpl(input, init);
  });

  render(App);
  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  await fireEvent.click(createNoteButtons()[0]);
  await waitFor(() => expect(screen.getByText(uiText.sidebar.modals.todayNote)).toBeTruthy());
  await fireEvent.click(screen.getByText(uiText.sidebar.modals.todayNote));

  await waitFor(() => expect(createBodies.length).toBe(1));
  expect(createBodies[0]).toMatchObject({ category: 'Daily', tags: [], content: '', openIfExists: true });
  await waitFor(() => expect(window.location.pathname).toBe(`/notes/${CLOUD_UUID_TODAY}`));
});

test('App показывает пустое состояние доски, когда заметок ещё нет', async () => {
  installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([]),
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
    'GET /api/cloud/tags': jsonResponse([]),
    'GET /api/cloud/preferences': jsonResponse({}),
    'PUT /api/cloud/preferences': jsonResponse({}),
    'GET /api/cloud/templates': jsonResponse({ customTemplates: [], hiddenLibraryTemplateIds: [] }),
  });
  homeRecentNotes.set([]);
  homeRecentError.set(null);
  noteView.set('board');

  render(App);
  await waitFor(() => expect(screen.getByText(uiText.app.welcome.cloudLead)).toBeTruthy());
  expect(screen.getByRole('button', { name: uiText.app.welcome.writeAction })).toBeTruthy();
  expect(screen.getByTestId('welcome-starter')).toBeTruthy();
  expect(screen.getByTestId('first-run-welcome')).toBeTruthy();
});

test('App: FirstRunWelcome создаёт 3 стартовых примера и обновляет доску', async () => {
  let created = [];
  installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': () => cloudListPage(created),
    'POST /api/cloud/notes': (init) => {
      const body = JSON.parse(init.body || '{}');
      const notePath = String(body.path || '');
      const parts = notePath.split('/');
      const name = (parts.pop() || '').replace(/\.md$/i, '');
      const category = parts.join('/');
      const note = cloudSummary({
        id: `123e4567-e89b-42d3-a456-42661417401${created.length + 1}`,
        path: notePath,
        name,
        category,
      });
      created = [...created, note];
      return jsonResponse({ note }, true, 201);
    },
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
    'GET /api/cloud/tags': jsonResponse([]),
    'GET /api/cloud/tags/stats': jsonResponse([]),
    'GET /api/cloud/preferences': jsonResponse({}),
    'PUT /api/cloud/preferences': jsonResponse({}),
    'GET /api/cloud/templates': jsonResponse({ customTemplates: [], hiddenLibraryTemplateIds: [] }),
  });
  homeRecentNotes.set([]);
  homeRecentLoaded.set(false);
  homeRecentError.set(null);
  noteView.set('board');

  render(App);
  await waitFor(() => expect(screen.getByTestId('welcome-starter-action')).toBeTruthy());
  await fireEvent.click(screen.getByTestId('welcome-starter-action'));
  await waitFor(() => expect(created.length).toBe(3));
  expect(created.map((n) => n.name)).toEqual(['Weekly Plan', 'Editor Guide', 'Welcome to Monos']);
  await waitFor(() => expect(screen.getByText('Welcome to Monos')).toBeTruthy());
});

test('App показывает ошибку загрузки доски с повтором вместо пустого состояния', async () => {
  const { mock } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': () => jsonResponse({ error: 'boom' }, false, 500),
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
    'GET /api/cloud/tags': jsonResponse([]),
    'GET /api/cloud/preferences': jsonResponse({}),
    'PUT /api/cloud/preferences': jsonResponse({}),
    'GET /api/cloud/templates': jsonResponse({ customTemplates: [], hiddenLibraryTemplateIds: [] }),
  });
  homeRecentNotes.set([]);
  homeRecentError.set('HTTP 500');
  noteView.set('board');

  render(App);
  await boardLoaded();
  await waitFor(() => expect(screen.getByText(uiText.app.board.loadFailed)).toBeTruthy());

  const retry = screen.getByRole('button', { name: uiText.app.board.retry });
  const callsBefore = mock.mock.calls.filter(([u]) => String(u).includes('/api/cloud/notes?limit=36')).length;
  await fireEvent.click(retry);
  await waitFor(() => {
    const callsAfter = mock.mock.calls.filter(([u]) => String(u).includes('/api/cloud/notes?limit=36')).length;
    expect(callsAfter).toBeGreaterThan(callsBefore);
  });
});

test('App говорит на языке интерфейса: язык документа следует за выбором', async () => {
  render(App);
  locale.set('ru');
  await tick();
  expect(document.documentElement.lang).toBe('ru');

  locale.set('en');
  await tick();
  expect(document.documentElement.lang).toBe('en');
});

// --- Cloud-only contracts ---

test('toNavRef: принимает только объекты с UUID identity', () => {
  expect(toNavRef({ path: 'notes/A.md', name: 'A' })).toBeNull();
  expect(toNavRef({ id: CLOUD_UUID_1, path: 'notes/A.md' })).toMatchObject({ id: CLOUD_UUID_1 });
  expect(toNavRef(null)).toBeNull();
  expect(toNavRef('notes/A.md')).toBeNull();
});

test('Cloud: доска показывает рефы через runtime, запросы только /api/cloud/*', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary()], { total: 1 }),
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
  });

  render(App, { embedded: true });

  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());
  expect(calls.map((call) => call.url)).toEqual([
    '/api/cloud/notes?limit=36&offset=0',
    '/api/cloud/notifications?limit=50',
  ]);
  expect(calls[0].init.credentials).toBe('same-origin');
  expect(screen.queryByTestId('sidebar-stub')).toBeNull();
  expect(screen.queryByText('search visible')).toBeNull();
  expect(screen.getByTestId('board-new-note')).toBeTruthy();
});

test('Cloud: создание возвращает UUID-ref и открывает его по identity', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([]),
    'POST /api/cloud/notes': jsonResponse({ note: cloudSummary({ id: CLOUD_UUID_2, path: 'Idea.md', name: 'Idea' }) }),
  });
  render(App, { embedded: true });

  await waitFor(() => expect(screen.getByText(uiText.app.welcome.cloudLead)).toBeTruthy());
  await fireEvent.click(createNoteButtons()[0]);
  const titleInput = await screen.findByLabelText(uiText.sidebar.modals.title);
  await fireEvent.input(titleInput, { target: { value: 'Idea' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.create }));

  await waitFor(() => expect(window.location.pathname).toBe(`/notes/${CLOUD_UUID_2}`));
  const create = calls.find((call) => call.method === 'POST');
  expect(create.url).toBe('/api/cloud/notes');
  const body = JSON.parse(create.init.body);
  expect(body.path).toBe('Idea.md');
  expect(body.content).toContain('title: "Idea"');
  expect(calls.every((call) => call.url.startsWith('/api/cloud/'))).toBe(true);
});

test('Cloud: dedupe и hydration идут по id, а не по отображаемому пути', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary()], { total: 2, hasMore: true }),
    'GET /api/cloud/notes?limit=36&offset=1': cloudListPage(
      [cloudSummary({ path: 'Renamed/Alpha.md' }), cloudSummary({ id: CLOUD_UUID_2, path: 'Beta.md', name: 'Beta' })],
      { total: 2, offset: 1 },
    ),
  });
  render(App, { embedded: true });
  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());

  await loadHomeRecentNotes({ append: true });

  const notes = get(homeRecentNotes);
  expect(notes.map((note) => note.id)).toEqual([CLOUD_UUID_1, CLOUD_UUID_2]);
  expect(notes[0].path).toBe('notes/Work/Alpha.md');
  expect(calls.every((call) => call.url.startsWith('/api/cloud/'))).toBe(true);
});

test('Cloud: startup грузит только список заметок — ни Local-запросов, ни bridge-вызовов', async () => {
  const setLocale = vi.fn();
  const setState = vi.fn();
  const onCommand = vi.fn(() => () => {});
  window.monosMenu = { setLocale, setState, onCommand, pathForFile: vi.fn(), openDroppedNote: vi.fn() };
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary()], { total: 1 }),
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
  });

  const { container } = render(App, { embedded: true });
  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());

  expect(calls.map((call) => call.url)).toEqual([
    '/api/cloud/notes?limit=36&offset=0',
    '/api/cloud/notifications?limit=50',
  ]);
  expect(setLocale).not.toHaveBeenCalled();
  expect(setState).not.toHaveBeenCalled();
  expect(onCommand).not.toHaveBeenCalled();
  expect(screen.queryByTestId('title-bar')).toBeNull();
  expect(container.firstElementChild.className).toContain('flex-1');
  expect(container.firstElementChild.className).not.toContain('h-screen');
});

test('Cloud: неподдерживаемый прямой URL показывает правдивое недоступное состояние', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([]),
  });
  window.history.pushState({}, '', '/settings');

  render(App, { embedded: true });

  await waitFor(() => expect(screen.getByTestId('route-unavailable')).toBeTruthy());
  expect(screen.getByTestId('route-unavailable').textContent).toContain(uiText.app.unavailable.title);
  expect(screen.queryByTestId('settings-stub')).toBeNull();
  expect(calls.every((call) => call.url.startsWith('/api/cloud/'))).toBe(true);

  await fireEvent.click(screen.getByTestId('route-unavailable-home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
});

test('real CloudRoot монтирует real App embedded после verified-сессии; всё остаётся в /api/cloud/*', async () => {
  const reloadSpy = vi.fn(() => {});
  configureCloudSessionReload(reloadSpy);
  consumeReturnTo();
  cloudSession.set({ status: 'loading', user: null });
  const { calls } = installCloudFetch({
    'GET /api/cloud/auth/me': jsonResponse({ user: cloudUser }),
    'GET /api/cloud/vault': jsonResponse({ vault: { id: 'vault-1' }, capabilities: CLOUD_CAPS }),
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary()], { total: 1 }),
  });

  render(CloudRoot, { reload: reloadSpy, loadApp: () => import('./App.svelte') });

  await waitFor(() => expect(screen.getByTestId('cloud-app-host')).toBeTruthy());
  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy(), { timeout: 10000 });

  expect(getVaultRuntime().mode).toBe('cloud');
  expect(screen.getByTestId('cloud-app-host')).toBeTruthy();
  expect(screen.getByTestId('header-stub')).toBeTruthy();
  const urls = calls.map((call) => call.url);
  expect(urls).toContain('/api/cloud/auth/me');
  expect(urls).toContain('/api/cloud/vault');
  expect(urls).toContain('/api/cloud/notes?limit=36&offset=0');
  expect(urls.every((url) => url.startsWith('/api/cloud/'))).toBe(true);
  expect(reloadSpy).not.toHaveBeenCalled();
});

test('Cloud: Linear inset-sheet и горячие клавиши [, c, g→i (и игнор внутри input)', async () => {
  const { sidebarOpen, setSidebarOpen } = await import('./lib/sidebar.js');
  installCloudRuntime([...CLOUD_CAPS, 'tree.read']);
  installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary()], { total: 1 }),
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
    'GET /api/cloud/notifications?limit=100': jsonResponse({ notifications: [], unreadCount: 0 }),
  });

  render(App, { embedded: true });
  await waitFor(() => expect(screen.getByTestId('cloud-inset-sheet')).toBeTruthy());
  setSidebarOpen(true);

  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  await fireEvent.keyDown(input, { key: '[', code: 'BracketLeft' });
  expect(get(sidebarOpen)).toBe(true);
  input.remove();

  await fireEvent.keyDown(window, { key: '[', code: 'BracketLeft' });
  expect(get(sidebarOpen)).toBe(false);
  await fireEvent.keyDown(window, { key: '[', code: 'BracketLeft' });
  expect(get(sidebarOpen)).toBe(true);

  await fireEvent.keyDown(window, { key: 'c', code: 'KeyC' });
  await waitFor(() => expect(screen.getByLabelText(uiText.sidebar.modals.title)).toBeTruthy());
  await fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.queryByLabelText(uiText.sidebar.modals.title)).toBeNull());

  await fireEvent.keyDown(window, { key: 'g', code: 'KeyG' });
  await fireEvent.keyDown(window, { key: 'i', code: 'KeyI' });
  await waitFor(() => expect(window.location.pathname).toBe('/inbox'));
});

test('board waits for initial load before showing welcome and never renders Searching text', async () => {
  let resolveList;
  const pending = new Promise((resolve) => { resolveList = resolve; });
  installCloudRuntime();
  installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': () => pending,
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
  });

  render(App, { embedded: false });
  await tick();

  expect(screen.queryByTestId('welcome-write-action')).toBeNull();
  expect(screen.queryByText(uiText.searchResults.searching)).toBeNull();

  resolveList(cloudListPage([cloudSummary()], { total: 1 }));
  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());
  expect(screen.queryByTestId('welcome-write-action')).toBeNull();
});

test('Cloud embedded boot curtain stays up until initial notes load settles and then lifts', async () => {
  let resolveList;
  const pending = new Promise((resolve) => { resolveList = resolve; });
  installCloudRuntime();
  installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': () => pending,
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
  });

  render(App, { embedded: true });
  await tick();

  expect(screen.getByTestId('app-boot-loader')).toBeTruthy();

  resolveList(cloudListPage([cloudSummary()], { total: 1 }));
  await waitFor(() => expect(screen.queryByTestId('app-boot-loader')).toBeNull());
  expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy();
});

test('when #boot-splash is present, CloudRoot keeps it across /me, /vault, loadApp, and App boot curtain without duplicates', async () => {
  const splash = document.createElement('div');
  splash.id = 'boot-splash';
  splash.innerHTML = '<svg data-testid="splash-svg"></svg>';
  document.body.appendChild(splash);

  let resolveMe;
  let resolveApp;
  let resolveList;
  const mePromise = new Promise((resolve) => { resolveMe = resolve; });
  const appPromise = new Promise((resolve) => { resolveApp = resolve; });
  const listPromise = new Promise((resolve) => { resolveList = resolve; });
  const reloadSpy = vi.fn();

  try {
    configureCloudSessionReload(reloadSpy);
    configureVaultRuntime(null);
    consumeReturnTo();
    cloudSession.set({ status: 'loading', user: null });
    homeRecentLoaded.set(false);
    homeRecentNotes.set([]);
    homeRecentError.set(null);
    installCloudFetch({
      'GET /api/cloud/auth/me': () => mePromise,
      'GET /api/cloud/vault': jsonResponse({ vault: { id: 'vault-1' }, capabilities: CLOUD_CAPS }),
      'GET /api/cloud/notes?limit=36&offset=0': () => listPromise,
      'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
    });

    const loadAppSpy = vi.fn(() => appPromise);
    render(CloudRoot, { reload: reloadSpy, loadApp: loadAppSpy });

    expect(document.getElementById('boot-splash')).toBe(splash);
    expect(screen.queryByTestId('cloud-loading')).toBeNull();
    expect(screen.queryByTestId('cloud-app-loading')).toBeNull();
    expect(screen.queryByTestId('app-boot-loader')).toBeNull();

    resolveMe(jsonResponse({ user: cloudUser }));
    await waitFor(() => expect(loadAppSpy).toHaveBeenCalledTimes(1));
    expect(document.getElementById('boot-splash')).toBe(splash);
    expect(screen.queryByTestId('cloud-app-loading')).toBeNull();

    resolveApp(await loadApp());
    await waitFor(() => expect(document.querySelector('main')).toBeTruthy());
    expect(document.getElementById('boot-splash')).toBe(splash);
    expect(screen.queryByTestId('app-boot-loader')).toBeNull();
    expect(screen.queryByTestId('cloud-app-loading')).toBeNull();

    resolveList(cloudListPage([cloudSummary()], { total: 1 }));
    await waitFor(() => expect(document.getElementById('boot-splash')).toBeNull());
    expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy();
  } finally {
    splash.remove();
  }
});

test('without #boot-splash, one single spinner SVG node persists across cloud-loading -> cloud-app-loading -> app-boot-loader', async () => {
  let resolveMe;
  let resolveApp;
  let resolveList;
  const mePromise = new Promise((resolve) => { resolveMe = resolve; });
  const appPromise = new Promise((resolve) => { resolveApp = resolve; });
  const listPromise = new Promise((resolve) => { resolveList = resolve; });
  const reloadSpy = vi.fn();

  configureCloudSessionReload(reloadSpy);
  configureVaultRuntime(null);
  consumeReturnTo();
  cloudSession.set({ status: 'loading', user: null });
  homeRecentLoaded.set(false);
  homeRecentNotes.set([]);
  homeRecentError.set(null);
  installCloudFetch({
    'GET /api/cloud/auth/me': () => mePromise,
    'GET /api/cloud/vault': jsonResponse({ vault: { id: 'vault-1' }, capabilities: CLOUD_CAPS }),
    'GET /api/cloud/notes?limit=36&offset=0': () => listPromise,
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
  });

  const loadAppSpy = vi.fn(() => appPromise);
  render(CloudRoot, { reload: reloadSpy, loadApp: loadAppSpy });

  const initialSvg = screen.getByTestId('cloud-loading').querySelector('svg');
  expect(Boolean(initialSvg)).toBe(true);

  resolveMe(jsonResponse({ user: cloudUser }));
  await waitFor(() => expect(loadAppSpy).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByTestId('cloud-app-loading')).toBeTruthy());
  expect(screen.getByTestId('cloud-app-loading').querySelector('svg') === initialSvg).toBe(true);

  resolveApp(await loadApp());
  await waitFor(() => expect(screen.getByTestId('app-boot-loader')).toBeTruthy());
  expect(screen.getByTestId('app-boot-loader').querySelector('svg') === initialSvg).toBe(true);

  resolveList(cloudListPage([cloudSummary()], { total: 1 }));
  await waitFor(() => expect(screen.queryByTestId('app-boot-loader')).toBeNull());
  expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy();
});

test('NoteTabBar скрывается на телефоне (max-width: 639px) даже при двух открытых вкладках', async () => {
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query) => ({
      matches: query === '(max-width: 639px)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  const { openTab, clearTabs } = await import('./lib/open-tabs.js');
  clearTabs();
  openTab({ id: CLOUD_UUID_1, path: 'notes/Work/Alpha.md', title: 'Alpha' });
  openTab({ id: CLOUD_UUID_2, path: 'notes/Work/Beta.md', title: 'Beta' });
  navigate(`/notes/${CLOUD_UUID_1}`, { replace: true });
  try {
    render(App);
    await waitFor(() => expect(screen.getByTestId('note-page-stub')).toBeTruthy());
    expect(screen.queryByTestId('note-tab-bar')).toBeNull();
    expect(document.querySelector('#main-content')?.getAttribute('data-has-tabs')).toBeNull();
  } finally {
    clearTabs();
    if (original) Object.defineProperty(window, 'matchMedia', original);
    else delete window.matchMedia;
  }
});
