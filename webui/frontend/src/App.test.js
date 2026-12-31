import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { tick } from 'svelte';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { navigate } from './lib/router.js';
import { locale, uiText } from './lib/strings.js';
import { activeTheme, themeMode, isSearching, noteSaveSignal, noteView, searchQuery, searchResults, searchHasMore, searchTotal, searchLoadingMore, editorAction } from './stores.js';
import { homeRecentNotes, homeRecentError, homeRecentLoading, loadHomeRecentNotes } from './lib/dashboard.js';
import NotePageStub from './components/__mocks__/NotePageStub.svelte';
import CloudRoot from './components/CloudRoot.svelte';
import { cloudSession, configureCloudSessionReload, consumeReturnTo } from './lib/cloud/session.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from './lib/vault/runtime.js';
import { noteLinkRequest, terminalOpen } from './lib/terminal.js';

// The board loads its notes when the app opens. A load already running ignores a second one and its answer
// replaces the board, so a test acts on the board only after that first load has landed.
async function boardLoaded() {
  await waitFor(() => {
    expect(globalThis.fetch.mock.calls.some(([url]) => String(url).includes('/api/notes/recent'))).toBe(true);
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

vi.mock('./components/Settings.svelte', async () => ({
  default: (await import('./components/__mocks__/SettingsStub.svelte')).default,
}));

vi.mock('./components/TrashView.svelte', async () => ({
  default: (await import('./components/__mocks__/TrashViewStub.svelte')).default,
}));

vi.mock('./components/TemplateManager.svelte', async () => ({
  default: (await import('./components/__mocks__/TemplateManagerStub.svelte')).default,
}));

// The terminal panel pulls xterm; no test mounts it, and the Cloud bridge test
// asserts it never mounts. Reuse the existing stub so a regression shows up as
// a visible note-page-stub instead of pulling xterm into jsdom.
vi.mock('./components/TerminalPanel.svelte', async () => ({
  default: (await import('./components/__mocks__/NotePageStub.svelte')).default,
}));

// A phone carries the way to write in the header, a wider window in the board's bar, and one of the two can linger
// from an earlier width in the module's state; a test only needs one way in, whichever is on screen.
function createNoteButtons() {
  return screen.queryAllByRole('button', { name: /^(\+ )?(New note|Note)$/ });
}

let appModulePromise;
let App;
let toNavRef;
function loadApp() {
  // Keep the component mocks effective: a static import evaluates App before Vitest applies them.
  appModulePromise ||= import('./App.svelte');
  return appModulePromise;
}

beforeAll(async () => {
  const module = await loadApp();
  App = module.default;
  toNavRef = module.toNavRef;
}, 30000);

function jsonResponse(data, ok = true) {
  return {
    ok,
    async json() {
      return data;
    },
  };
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

  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.endsWith('/api/search') && init.method === 'POST') {
      return jsonResponse([
        { path: 'notes/Work/Alpha.md', name: 'Alpha', excerpt: 'alpha body and more text' },
      ]);
    }
    if (url.endsWith('/api/settings')) {
      return jsonResponse({ theme: 'washi' });
    }
    if (url.endsWith('/api/tree')) {
      return jsonResponse({
        path: 'notes',
        name: 'notes',
        is_dir: true,
        children: [
          {
            path: 'notes/Work/Alpha.md',
            name: 'Alpha.md',
            is_dir: false,
            children: [],
            metadata: { title: 'Alpha Note' },
          },
        ],
      });
    }
    if (url.endsWith('/api/notes/recent?limit=36&offset=0&sort=modified')) {
      return jsonResponse([
        { path: 'notes/Work/Recent.md', name: 'Recent Note', excerpt: 'Recent excerpt' },
      ]);
    }
    if (url.endsWith('/api/file?path=notes%2FWork%2FRecent.md')) {
      return jsonResponse({ content: 'Recent body' });
    }
    if (url.endsWith('/api/notes/create') && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      const fileName = (body.title || 'Untitled').replace(/[/\\?%*:|"<>]/g, '_') + '.md';
      const dirPath = body.category ? `${body.category}` : '';
      const fullPath = dirPath ? `${dirPath}/${fileName}` : fileName;
      return jsonResponse({ path: `notes/${fullPath}`, name: fileName, isDir: false });
    }
    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
});

afterEach(() => {
  cleanup();
  delete window.monosMenu;
  delete window.monosTerminal;
  noteLinkRequest.set(null);
  terminalOpen.set(false);
  // Session-module hygiene for the Cloud tests below: no verified session or
  // reload handler leaks into the next test (setup.js reinstalls the Local
  // runtime before every test).
  cloudSession.set({ status: 'loading', user: null });
  consumeReturnTo();
  configureCloudSessionReload(() => {});
});

test('App открывает заметку, брошенную в окно', async () => {
  const openDroppedNote = vi.fn(async () => ({ ok: true, path: 'notes/Work/Alpha.md' }));
  window.monosMenu = {
    setLocale: vi.fn(),
    setState: vi.fn(),
    onCommand: () => () => {},
    pathForFile: (file) => `/notes/${file.name}`,
    openDroppedNote,
  };
  const { container } = render(App);

  await fireEvent.drop(container.firstElementChild, {
    dataTransfer: { files: [{ name: 'Alpha.md' }], types: ['Files'] },
  });

  await waitFor(() => expect(openDroppedNote).toHaveBeenCalledWith('/notes/Alpha.md'));
  await waitFor(() => expect(window.location.pathname).toBe('/notes/Work/Alpha.md'));
}, 20000);

test('App говорит, что брошенный файл не в папке заметок', async () => {
  const openDroppedNote = vi.fn(async () => ({ ok: false, code: 'outside-notes' }));
  window.monosMenu = {
    setLocale: vi.fn(),
    setState: vi.fn(),
    onCommand: () => () => {},
    pathForFile: () => '/elsewhere/Alpha.md',
    openDroppedNote,
  };
  const { container } = render(App);

  await fireEvent.drop(container.firstElementChild, {
    dataTransfer: { files: [{ name: 'Alpha.md' }], types: ['Files'] },
  });

  await waitFor(() => expect(screen.getByText('This file is not in the notes folder')).toBeTruthy());
  expect(window.location.pathname).toBe('/');
}, 20000);

test('App не трогает дроп, который уже взял редактор', async () => {
  const openDroppedNote = vi.fn(async () => ({ ok: true, path: 'notes/Work/Alpha.md' }));
  window.monosMenu = {
    setLocale: vi.fn(),
    setState: vi.fn(),
    onCommand: () => () => {},
    pathForFile: () => '/notes/Alpha.md',
    openDroppedNote,
  };
  const { container } = render(App);

  const event = createEvent.drop(container.firstElementChild, {
    dataTransfer: { files: [{ name: 'Alpha.md' }], types: ['Files'] },
  });
  event.preventDefault();
  await fireEvent(container.firstElementChild, event);

  expect(openDroppedNote).not.toHaveBeenCalled();
}, 20000);

test('App открывает доску, когда оболочка зовёт по клику на уведомление', async () => {
  let command = null;
  window.monosMenu = { setLocale: vi.fn(), setState: vi.fn(), onCommand: (cb) => { command = cb; return () => {}; } };
  render(App);

  await waitFor(() => expect(typeof command).toBe('function'));
  command('open-recent', { path: 'notes/Work/Alpha.md', name: 'Alpha' });
  await waitFor(() => expect(window.location.pathname).toContain('Work/Alpha'));
  command('open-board');
  await waitFor(() => expect(window.location.pathname).toBe('/'));
}, 20000);

test('App выполняет команду меню «Сохранить»', async () => {
  let command = null;
  window.monosMenu = { setLocale: vi.fn(), setState: vi.fn(), onCommand: (cb) => { command = cb; return () => {}; } };
  render(App);

  await waitFor(() => expect(typeof command).toBe('function'));
  command('save');
  await waitFor(() => expect(get(editorAction)).toBe('save'));
}, 20000);

test('App закрывает заметку по ⌘W и открывает недавнюю из меню', async () => {
  let command = null;
  window.monosMenu = { setLocale: vi.fn(), setState: vi.fn(), onCommand: (cb) => { command = cb; return () => {}; } };
  render(App);

  await waitFor(() => expect(typeof command).toBe('function'));
  command('open-recent', { path: 'notes/Work/Alpha.md', name: 'Alpha' });
  await waitFor(() => expect(window.location.pathname).toContain('Work/Alpha'));

  command('close-note');
  await waitFor(() => expect(window.location.pathname).toBe('/'));
}, 20000);

test('App открывает настройки экраном по ⌘, и возвращает с них на доску по ⌘W', async () => {
  let command = null;
  const openSettingsWindow = vi.fn();
  window.monosMenu = {
    setLocale: vi.fn(),
    setState: vi.fn(),
    onCommand: (cb) => { command = cb; return () => {}; },
    // Оставлено нарочно: оболочка больше не умеет открывать окно настроек, и страница не должна её об этом просить.
    openSettings: openSettingsWindow,
  };
  render(App);

  await waitFor(() => expect(typeof command).toBe('function'));
  command('settings');
  await waitFor(() => expect(window.location.pathname).toBe('/settings'));
  await waitFor(() => expect(screen.getByTestId('settings-stub')).toBeTruthy());
  expect(openSettingsWindow).not.toHaveBeenCalled();

  // ⌘W закрывает то, что открыто: с экрана настроек — сами настройки.
  command('close-note');
  await waitFor(() => expect(window.location.pathname).toBe('/'));
}, 20000);

test('App сообщает оболочке, что показывает окно: меню рисует по этому состоянию', async () => {
  const setState = vi.fn();
  window.monosMenu = { setLocale: vi.fn(), setState, onCommand: () => () => {} };
  render(App);

  await waitFor(() => expect(setState).toHaveBeenCalled());
  const state = setState.mock.calls.at(-1)[0];
  expect(state).toMatchObject({ hasNote: false, focus: false, outline: false });
  expect(state).toHaveProperty('sidebar');
  expect(state).toHaveProperty('terminal');
}, 20000);

test('App загружает shell главной страницы', async () => {
  render(App);

  expect(screen.getByTestId("header-stub")).toBeTruthy();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
}, 20000);

// Behaviour changed on purpose (QA J13): an unknown address used to be swapped silently for the last page.
test('App shows a Not found page for an unknown address and keeps the address', async () => {
  window.history.pushState({}, '', '/Users/justcomex/Documents/obsidian/base.zip');
  navigate('/Users/justcomex/Documents/obsidian/base.zip', { replace: true });
  render(App);

  await waitFor(() => expect(screen.getByTestId('not-found')).toBeTruthy());
  expect(window.location.pathname).toBe('/Users/justcomex/Documents/obsidian/base.zip');
});

test('the Not found page leads home', async () => {
  window.history.pushState({}, '', '/nowhere');
  navigate('/nowhere', { replace: true });
  render(App);

  await fireEvent.click(await screen.findByTestId('not-found-home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  expect(screen.getByText('search visible')).toBeTruthy();
});

test('a note address with a percent sign or a hash in its name is a known address', async () => {
  window.history.pushState({}, '', '/notes/100%25%20done.md');
  navigate('/notes/100%25%20done.md', { replace: true });
  render(App);

  expect(screen.queryByTestId('not-found')).toBeNull();
});

test('App показывает результаты поиска и открывает заметку по клику', async () => {
  searchQuery.set('alpha body');
  searchResults.set([
    {
      path: 'notes/Work/Alpha.md',
      name: 'Alpha',
      excerpt: 'alpha body and more text',
    },
  ]);

  render(App);

  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());
  expect(screen.getByText('Work')).toBeTruthy();
  expect(screen.queryByText('Work/Alpha.md')).toBeNull();

  await fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));
  await waitFor(() => expect(window.location.pathname).toBe('/notes/Work/Alpha.md'));
  expect(window.location.pathname).toBe('/notes/Work/Alpha.md');
  expect(screen.queryAllByText('Alpha')).toHaveLength(0);
});

test('App восстанавливает глобальный поиск из URL после обновления страницы', async () => {
  window.history.pushState({}, '', '/?q=alpha%20body');
  window.dispatchEvent(new PopStateEvent('popstate'));

  render(App);

  await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
  expect(get(searchQuery)).toBe('alpha body');
  expect(fetch).toHaveBeenCalledWith('/api/search', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ query: 'alpha body', search_content: true, limit: 50, offset: 0 }),
  }));
  expect(new URLSearchParams(window.location.search).get('q')).toBe('alpha body');
});

test('App открывает экран настроек и заметку из сайдбара', async () => {
  render(App);

  await fireEvent.click(screen.getByText('open settings'));
  await waitFor(() => expect(window.location.pathname).toBe('/settings'));

  await fireEvent.click(screen.getByText('sidebar navigate'));
  await waitFor(() => expect(window.location.pathname).toBe('/notes/FromSidebar.md'));
});

test('App показывает поиск только на dashboard и общую стрелку назад вне dashboard', async () => {
  render(App);

  await waitFor(() => expect(screen.getByText('search visible')).toBeTruthy());
  expect(screen.queryByText('back visible')).toBeNull();

  await fireEvent.click(screen.getByText('open trash'));
  await waitFor(() => expect(window.location.pathname).toBe('/trash'));
  expect(screen.getByText('back visible')).toBeTruthy();
  expect(screen.queryByText('search visible')).toBeNull();
  expect(screen.getByText('sidebar open')).toBeTruthy();

  await waitFor(() => expect(screen.getByText('go home')).toBeTruthy());
  await fireEvent.click(screen.getByText('go home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  expect(screen.getByText('sidebar open')).toBeTruthy();
  expect(screen.getByText('search visible')).toBeTruthy();

  await fireEvent.click(screen.getByText('open settings'));
  await waitFor(() => expect(window.location.pathname).toBe('/settings'));
  expect(screen.getByText('back visible')).toBeTruthy();
  expect(screen.queryByText('search visible')).toBeNull();

  await fireEvent.click(screen.getByText('open templates'));
  await waitFor(() => expect(window.location.pathname).toBe('/templates'));
  expect(screen.getByText('back visible')).toBeTruthy();
  expect(screen.queryByText('search visible')).toBeNull();
});

test('App возвращается на главную по клику на логотип', async () => {
  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  await tick();
  await fireEvent.click(screen.getByText('sidebar navigate'));
  await waitFor(() => expect(window.location.pathname).toBe('/notes/FromSidebar.md'));

  await screen.findByTestId('note-page-stub', {}, { timeout: 5000 });
  await fireEvent.click(screen.getByText('go home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  expect(createNoteButtons().length).toBeGreaterThan(0);
}, 10000);

test('App сохраняет scroll дашборда при возврате кнопкой назад из заметки', async () => {
  noteView.set('board');
  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  const boardScroll = document.querySelector('[data-board-scroll]');
  boardScroll.scrollTop = 420;
  await fireEvent.scroll(boardScroll);

  await fireEvent.click(screen.getByText('sidebar navigate'));
  await waitFor(() => expect(window.location.pathname).toBe('/notes/FromSidebar.md'));

  await waitFor(() => expect(screen.getByText('go home')).toBeTruthy());
  await fireEvent.click(screen.getByText('go home'));

  await waitFor(() => expect(window.location.pathname).toBe('/'));
  await waitFor(() => expect(document.querySelector('[data-board-scroll]').scrollTop).toBe(420));
});

test('App обновляет дашборд после фонового сохранения заметки', async () => {
  noteView.set('board');
  render(App);

  // The board may still show the previous test's notes: act only once this
  // render's own first load has landed, or the save below can hit the
  // loading guard and refresh nothing.
  await boardLoaded();
  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  const boardScroll = document.querySelector('[data-board-scroll]');
  boardScroll.scrollTop = 420;
  await fireEvent.scroll(boardScroll);
  const recentUrl = '/api/notes/recent?limit=36&offset=0&sort=modified';
  const callsBeforeSave = fetch.mock.calls.filter(([url]) => url === recentUrl).length;

  noteSaveSignal.set({
    path: 'notes/FromSidebar.md',
    modified: '2026-06-14T17:08:00.000Z',
    savedAt: Date.now(),
  });
  await waitFor(() => {
    const callsAfterSave = fetch.mock.calls.filter(([url]) => url === recentUrl).length;
    expect(callsAfterSave).toBeGreaterThan(callsBeforeSave);
  });
  await waitFor(() => expect(document.querySelector('[data-board-scroll]').scrollTop).toBe(420));
});

test('App показывает дашборд на главной даже при list noteView', async () => {
  noteView.set('list');

  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  expect(screen.queryByText(uiText.app.emptyMobile)).toBeNull();
  expect(screen.queryByText(uiText.app.welcome.lead)).toBeNull();
  expect(screen.queryByRole('heading', { name: uiText.app.board.title })).toBeNull();
  expect(screen.queryByText(uiText.app.board.hint)).toBeNull();
});

test('App скрывает заголовок dashboard на tablet ширине', async () => {
  window.innerWidth = 900;
  noteView.set('board');

  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  expect(screen.queryByRole('heading', { name: uiText.app.board.title })).toBeNull();
  expect(screen.queryByText(uiText.app.board.hint)).toBeNull();
});

test('App после удаления открытой заметки возвращается в dashboard-состояние', async () => {
  window.history.pushState({}, '', '/notes/FromSidebar.md');
  window.dispatchEvent(new PopStateEvent('popstate'));
  navigate('/notes/FromSidebar.md', { replace: true });
  noteView.set('list');

  render(App);

  const sidebar = await waitFor(() => screen.getByTestId('sidebar-stub'));
  const sidebarShell = sidebar.parentElement;
  expect(sidebarShell.className).not.toContain('w-0');
  await waitFor(() => expect(screen.getByTestId('note-page-stub')).toBeTruthy());
  await fireEvent.click(screen.getByText('delete current note'));

  await waitFor(() => expect(window.location.pathname).toBe('/'));
  expect(get(noteView)).toBe('board');
  expect(sidebarShell.className).not.toContain('w-0');
});

test('App раскрывает сайдбар и подсвечивает заметку по revealInTree', async () => {
  window.history.pushState({}, '', '/notes/FromSidebar.md');
  window.dispatchEvent(new PopStateEvent('popstate'));
  navigate('/notes/FromSidebar.md', { replace: true });

  render(App);

  await waitFor(() => expect(screen.getByTestId('note-page-stub')).toBeTruthy());
  await fireEvent.click(screen.getByText('close sidebar'));

  await fireEvent.click(screen.getByText('reveal in tree'));

  await waitFor(() => expect(screen.getByText('selected:notes/FromSidebar.md')).toBeTruthy());
});

test('App позволяет открыть сайдбар в board view через кнопку Header', async () => {
  noteView.set('board');

  render(App);

  const sidebar = await waitFor(() => screen.getByTestId('sidebar-stub'));
  const sidebarShell = sidebar.parentElement;
  expect(sidebarShell.style.width).toBe('304px');

  await fireEvent.click(screen.getByText('toggle sidebar'));
  await waitFor(() => expect(sidebarShell.className).toContain('w-0'));

  await fireEvent.click(screen.getByText('toggle sidebar'));
  await waitFor(() => expect(sidebarShell.style.width).toBe('304px'));
});

test('App не открывает закрытый sidebar при открытии заметки', async () => {
  render(App);

  const sidebar = await waitFor(() => screen.getByTestId('sidebar-stub'));
  const sidebarShell = sidebar.parentElement;
  await fireEvent.click(screen.getByText('toggle sidebar'));
  await waitFor(() => expect(sidebarShell.className).toContain('w-0'));

  await fireEvent.keyDown(window, { key: 'o', metaKey: true });
  await waitFor(() => expect(screen.getByPlaceholderText(uiText.commandPalette.quickSwitcherPlaceholder)).toBeTruthy());
  await waitFor(() => expect(screen.getByText('Alpha Note')).toBeTruthy());
  await fireEvent.click(screen.getByText('Alpha Note'));

  await waitFor(() => expect(window.location.pathname).toBe('/notes/Work/Alpha.md'));
  expect(sidebarShell.className).toContain('w-0');
});

test('App открывает command palette и quick switcher по типовым shortcuts', async () => {
  render(App);

  await waitFor(() => expect(screen.getByTestId('header-stub')).toBeTruthy());
  await fireEvent.keyDown(window, { key: 'k', metaKey: true });
  await waitFor(() => expect(screen.getByPlaceholderText(uiText.commandPalette.placeholder)).toBeTruthy());
  await fireEvent.click(screen.getByText(uiText.commandPalette.commands.openSettings));
  await waitFor(() => expect(window.location.pathname).toBe('/settings'));

  await fireEvent.keyDown(window, { key: 'o', metaKey: true });
  await waitFor(() => expect(screen.getByPlaceholderText(uiText.commandPalette.quickSwitcherPlaceholder)).toBeTruthy());
  await waitFor(() => expect(screen.getByText('Alpha Note')).toBeTruthy());
  await fireEvent.click(screen.getByText('Alpha Note'));

  await waitFor(() => expect(window.location.pathname).toBe('/notes/Work/Alpha.md'));
});

test('App открывает создание заметки из карточки на главной', async () => {
  noteView.set('board');
  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  expect(screen.queryByText(uiText.app.homeActions.today)).toBeNull();

  await fireEvent.click(createNoteButtons()[0]);
  await waitFor(() => expect(screen.getByLabelText(uiText.sidebar.modals.title)).toBeTruthy());
});

test('App запускает quick note из navbar', async () => {
  noteView.set('board');
  render(App);

  await waitFor(() => expect(screen.getByText('quick note')).toBeTruthy());
  await fireEvent.click(screen.getByText('quick note'));

  await waitFor(() => expect(screen.getByText(uiText.sidebar.modals.quickNoteSaved)).toBeTruthy());
  // Quick note появляется и в модалке, и на доске — проверим именно модалку
  expect(screen.getByText(uiText.sidebar.modals.openNote)).toBeTruthy();
});

test('App добавляет quick note в homeRecentNotes, чтобы дашборд сразу её видел', async () => {
  homeRecentNotes.set([]);
  noteView.set('board');
  render(App);
  await boardLoaded();

  await waitFor(() => expect(screen.getByText('quick note')).toBeTruthy());
  await fireEvent.click(screen.getByText('quick note'));

  // Сразу после создания quick note новая заметка должна оказаться
  // в homeRecentNotes — дашборд подхватывает её без отдельного refresh.
  await waitFor(() => {
    const notes = get(homeRecentNotes);
    const hasQuick = notes.some((note) => note.path === 'notes/Quick Notes/Quick.md');
    expect(hasQuick).toBe(true);
  });
});

test('App создаёт today note из центрального действия', async () => {
  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  await fireEvent.click(createNoteButtons()[0]);
  await waitFor(() => expect(screen.getByText(uiText.sidebar.modals.todayNote)).toBeTruthy());
  await fireEvent.click(screen.getByText(uiText.sidebar.modals.todayNote));

  await waitFor(() => expect(window.location.pathname).toMatch(/^\/notes\/Daily\/\d{4}-\d{2}-\d{2}\.md$/));
});

test('App: today note шлёт openIfExists неизменным и открывает существующую заметку по 200, без 409', async () => {
  // Backend contract (routes/notes.js, note-service.js): with openIfExists the
  // create answers the existing note 200; without it, a 409 exists with path.
  const createBodies = [];
  const defaultImpl = fetch.getMockImplementation();
  fetch.mockImplementation(async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.endsWith('/api/notes/create') && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      createBodies.push(body);
      if (!body.openIfExists) {
        return { ok: false, status: 409, json: async () => ({ detail: 'taken', code: 'exists', path: 'notes/Daily/existing.md' }) };
      }
      return jsonResponse({ path: 'notes/Daily/existing.md', name: 'existing.md', isDir: false, existing: true });
    }
    return defaultImpl(input, init);
  });

  render(App);

  await waitFor(() => expect(createNoteButtons().length).toBeGreaterThan(0));
  await fireEvent.click(createNoteButtons()[0]);
  await waitFor(() => expect(screen.getByText(uiText.sidebar.modals.todayNote)).toBeTruthy());
  await fireEvent.click(screen.getByText(uiText.sidebar.modals.todayNote));

  await waitFor(() => expect(createBodies.length).toBe(1));
  expect(createBodies[0]).toEqual(expect.objectContaining({
    category: 'Daily',
    tags: [],
    content: '',
    openIfExists: true,
  }), 'the create request carries the caller’s full payload, openIfExists included');
  expect(typeof createBodies[0].title).toBe('string');
  await waitFor(() => expect(window.location.pathname, 'the 200 existing answer opens the existing note').toBe('/notes/Daily/existing.md'));
});

test('App создает заметку в папке из дерева и сразу открывает ее', async () => {
  render(App);

  await fireEvent.click(screen.getByText('create in nested folder'));
  const titleInput = await waitFor(() => screen.getByLabelText(uiText.sidebar.modals.title));
  await fireEvent.input(titleInput, { target: { value: 'Nested Note' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.create }));

  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/notes/create', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ title: 'Nested Note', category: 'Work/Nested', tags: [], content: '' }),
  })));
  await waitFor(() => expect(decodeURIComponent(window.location.pathname)).toBe('/notes/Work/Nested/Nested Note.md'));
  expect(decodeURIComponent(window.location.pathname)).not.toContain('/notes/notes/');
  expect(get(noteView)).toBe('list');
  expect(screen.getByText('selected:notes/Work/Nested/Nested Note.md')).toBeTruthy();
});

test('App позволяет менять ширину сайдбара на desktop', async () => {
  render(App);

  const resizer = await waitFor(() => screen.getByRole('button', {
    name: uiText.app.resizeSidebar,
  }));

  expect(localStorage.getItem('sidebarWidth')).toBeNull();

  await fireEvent.keyDown(resizer, { key: 'ArrowRight' });
  expect(localStorage.getItem('sidebarWidth')).toBe('320');

  await fireEvent.keyDown(resizer, { key: 'Enter' });
  expect(localStorage.getItem('sidebarWidth')).toBe('304');
});

test('App открывает заметку по прямой ссылке, даже если запомнена доска', async () => {
  noteView.set('board');
  window.history.pushState({}, '', '/notes/Alpha.md');
  render(App);

  await waitFor(() => expect(get(noteView)).toBe('list'));
  expect(window.location.pathname).toBe('/notes/Alpha.md');
}, 20000);

test('App на широком окне возвращает сайдбар, если приложение открылось на узком', async () => {
  let width = 800;
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => width });
  try {
    render(App);
    await waitFor(() => expect(screen.getByText('toggle sidebar')).toBeTruthy());
    expect(screen.queryByText('sidebar open')).toBeNull();

    width = 1300;
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(screen.getByText('sidebar open')).toBeTruthy());

    // A sidebar the person closed on the wide window stays closed after a narrow spell.
    await fireEvent.click(screen.getByText('toggle sidebar'));
    await waitFor(() => expect(screen.queryByText('sidebar open')).toBeNull());
    width = 800;
    window.dispatchEvent(new Event('resize'));
    width = 1300;
    window.dispatchEvent(new Event('resize'));
    await tick();
    expect(screen.queryByText('sidebar open')).toBeNull();
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => 1300 });
  }
}, 20000);

test('App показывает пустое состояние доски, когда заметок ещё нет', async () => {
  const emptyFetch = vi.fn(async (url) => {
    if (url.endsWith('/api/notes/recent?limit=36&offset=0&sort=modified')) return jsonResponse([]);
    return jsonResponse({}, false);
  });
  globalThis.fetch = emptyFetch;
  window.fetch = emptyFetch;
  homeRecentNotes.set([]);
  homeRecentError.set(null);
  noteView.set('board');

  render(App);

  // First launch: three ways in — write, bring the notes you have, sync — not a blank page.
  await waitFor(() => expect(screen.getByRole('heading', { name: uiText.app.welcome.title })).toBeTruthy());
  expect(screen.getByText(uiText.app.welcome.lead)).toBeTruthy();
  expect(screen.getByRole('button', { name: uiText.app.welcome.writeAction })).toBeTruthy();
  expect(screen.getByRole('button', { name: uiText.app.welcome.folderAction })).toBeTruthy();
  expect(screen.getByRole('button', { name: uiText.app.welcome.syncAction })).toBeTruthy();
  // "Continue" is deliberately absent here: this state only renders when there
  // are no notes at all, so there is nothing to continue into.
  expect(screen.queryByRole('button', { name: uiText.app.homeActions.continueWork })).toBeNull();
  expect(screen.getByRole('button', { name: uiText.app.welcome.importAction })).toBeTruthy();
}, 20000);

test('App показывает ошибку загрузки доски с повтором вместо пустого состояния', async () => {
  const failingFetch = vi.fn(async (url) => {
    if (url.endsWith('/api/notes/recent?limit=36&offset=0&sort=modified')) {
      return { ok: false, status: 500, async json() { return { error: 'boom' }; } };
    }
    return jsonResponse({}, false);
  });
  globalThis.fetch = failingFetch;
  window.fetch = failingFetch;
  homeRecentNotes.set([]);
  homeRecentError.set('HTTP 500');
  noteView.set('board');

  render(App);

  await boardLoaded();
  await waitFor(() => expect(screen.getByText(uiText.app.board.loadFailed)).toBeTruthy());
  expect(screen.getByText(uiText.app.board.loadFailedHint)).toBeTruthy();
  expect(screen.queryByText(uiText.app.welcome.lead)).toBeNull();

  const retry = screen.getByRole('button', { name: uiText.app.board.retry });
  const callsBefore = failingFetch.mock.calls.filter(([u]) => u.includes('/api/notes/recent')).length;
  await fireEvent.click(retry);
  await waitFor(() => {
    const callsAfter = failingFetch.mock.calls.filter(([u]) => u.includes('/api/notes/recent')).length;
    expect(callsAfter).toBeGreaterThan(callsBefore);
  });
}, 20000);

test('App говорит на языке интерфейса: язык документа следует за выбором', async () => {
  render(App);

  locale.set('ru');
  await tick();
  expect(document.documentElement.lang).toBe('ru');

  locale.set('en');
  await tick();
  expect(document.documentElement.lang).toBe('en');
});

test('Настройки — экран того же окна: боковая панель и верхняя панель на месте', async () => {
  // Отдельного окна настроек больше нет: это страница приложения, как доска и корзина.
  window.history.pushState({}, '', '/settings');
  render(App);
  // Маршрут читается по событию браузера: сообщаем приложению, что адрес сменился.
  window.dispatchEvent(new PopStateEvent('popstate'));

  await waitFor(() => expect(screen.getByTestId('settings-stub')).toBeTruthy());
  expect(screen.getByTestId('sidebar-shell')).toBeTruthy();
  expect(screen.getByTestId('header-stub')).toBeTruthy();
});

// --- Task 5: the Cloud workspace ------------------------------------------------
// The Cloud runtime carries only the four note capabilities plus cloud.session.
// Everything Local-only must be absent or truthfully unavailable, and every
// request must stay inside /api/cloud/.

const CLOUD_CAPS = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];
const CLOUD_UUID_1 = '123e4567-e89b-42d3-a456-426614174001';
const CLOUD_UUID_2 = '123e4567-e89b-42d3-a456-426614174002';
const cloudUser = { id: 'user-1', email: 'owner@example.com', role: 'owner', verifiedAt: 1737000000000 };

function installCloudRuntime(capabilities = CLOUD_CAPS) {
  configureVaultRuntime(createCloudRuntime({ user: cloudUser, vaultId: 'vault-1', capabilities, onUnauthorized: vi.fn() }));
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

// Routes keyed by "METHOD /url" (or bare url); every call is recorded so the
// allow-list assertions name the exact requests that happened.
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

test('toNavRef: Cloud отклоняет path-only событие до навигации, Local остаётся совместимым', () => {
  expect(toNavRef({ path: 'notes/A.md', name: 'A' }, false), 'Cloud: no identity, no navigation').toBeNull();
  expect(toNavRef({ path: 'notes/A.md', name: 'A' }, true)).toMatchObject({ id: 'notes/A.md', path: 'notes/A.md' });
  expect(toNavRef({ id: CLOUD_UUID_1, path: 'notes/A.md' }, false)).toMatchObject({ id: CLOUD_UUID_1 });
  expect(toNavRef(null, true)).toBeNull();
  expect(toNavRef('notes/A.md', true)).toBeNull();
});

test('Cloud: доска показывает рефы через runtime, запросы только /api/cloud/*', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary()], { total: 1 }),
    'GET /api/cloud/notifications?limit=50': jsonResponse({ notifications: [], unreadCount: 0 }),
  });

  render(App, { embedded: true });

  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());
  const urls = calls.map((call) => call.url);
  expect(urls, 'only note list and notifications load in Cloud').toEqual([
    '/api/cloud/notes?limit=36&offset=0',
    '/api/cloud/notifications?limit=50',
  ]);
  expect(calls[0].init.credentials).toBe('same-origin');
  // Local-only UI is absent, not dead.
  expect(screen.queryByTestId('sidebar-stub'), 'no sidebar without tree.read').toBeNull();
  expect(screen.queryByText('search visible'), 'no search without the capability').toBeNull();
  expect(document.querySelector('#board-sort'), 'no Local order menu').toBeNull();
  expect(screen.queryByTestId('board-new-folder')).toBeNull();
  expect(screen.getByTestId('board-new-note'), 'note creation is granted').toBeTruthy();
});

test('Cloud: создание возвращает UUID-ref и открывает его по identity', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([]),
    'POST /api/cloud/notes': jsonResponse({ note: cloudSummary({ id: CLOUD_UUID_2, path: 'Idea.md', name: 'Idea' }) }),
  });
  render(App, { embedded: true });

  // The empty Cloud board offers only writing, never a Local fallback.
  await waitFor(() => expect(screen.getByText(uiText.app.welcome.cloudLead)).toBeTruthy());
  expect(screen.queryByRole('button', { name: uiText.app.welcome.folderAction })).toBeNull();
  expect(screen.queryByRole('button', { name: uiText.app.welcome.syncAction })).toBeNull();

  await fireEvent.click(createNoteButtons()[0]);
  const titleInput = await screen.findByLabelText(uiText.sidebar.modals.title);
  expect(screen.queryByText(uiText.sidebar.modals.fromTemplate), 'no template choice in Cloud').toBeNull();
  await fireEvent.input(titleInput, { target: { value: 'Idea' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.create }));

  await waitFor(() => expect(window.location.pathname, 'the created UUID ref opens by identity').toBe(`/notes/${CLOUD_UUID_2}`));
  const create = calls.find((call) => call.method === 'POST');
  expect(create.url).toBe('/api/cloud/notes');
  const body = JSON.parse(create.init.body);
  expect(body.path, 'the Cloud create names the portable path').toBe('Idea.md');
  // The Cloud adapter writes the frontmatter through upsertFrontmatter, which quotes the title.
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
  expect(notes.map((note) => note.id), 'the renamed duplicate is dropped by id').toEqual([CLOUD_UUID_1, CLOUD_UUID_2]);
  expect(notes[0].path, 'the first answer keeps its display path').toBe('notes/Work/Alpha.md');
  expect(calls.every((call) => call.url.startsWith('/api/cloud/'))).toBe(true);
  expect(calls.some((call) => call.url.includes('/api/file')), 'no Local excerpt hydration in Cloud').toBe(false);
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

  const urls = calls.map((call) => call.url);
  expect(urls, 'only note list and notifications load on startup').toEqual([
    '/api/cloud/notes?limit=36&offset=0',
    '/api/cloud/notifications?limit=50',
  ]);
  for (const local of ['/api/notes/recent', '/api/file', '/api/git', '/api/settings', '/api/events', '/api/tags', '/api/directories', '/api/search', '/api/tree', '/api/templates', '/api/attachments']) {
    expect(urls.some((url) => url.startsWith(local)), `no ${local} request`).toBe(false);
  }
  expect(setLocale, 'no Electron bridge call in Cloud').not.toHaveBeenCalled();
  expect(setState).not.toHaveBeenCalled();
  expect(onCommand).not.toHaveBeenCalled();
  // The embedded layout drops the desktop title bar and fills the host column.
  expect(screen.queryByTestId('title-bar')).toBeNull();
  const root = container.firstElementChild;
  expect(root.className).toContain('flex-1');
  expect(root.className).not.toContain('h-screen');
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
  expect(screen.queryByTestId('settings-stub'), 'the Local screen never mounts').toBeNull();
  expect(calls.every((call) => call.url.startsWith('/api/cloud/'))).toBe(true);

  await fireEvent.click(screen.getByTestId('route-unavailable-home'));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
});

test('Cloud: установленный monosTerminal не даёт Local-запросов, подписок, hotkey или панели', async () => {
  // The same threat model as the menu bridge: a shell object may exist while the
  // runtime is Cloud, and nothing Local may run because of it.
  const bridge = { write: vi.fn(), resize: vi.fn(), kill: vi.fn(), openShell: vi.fn() };
  window.monosTerminal = bridge;
  installCloudRuntime();
  const { calls } = installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary()], { total: 1 }),
  });

  render(App, { embedded: true });
  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());

  // No Local request — agent review included — even with the bridge present.
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every((call) => call.url.startsWith('/api/cloud/')), JSON.stringify(calls.map((call) => call.url))).toBe(true);

  // The note-link subscription is not active: the request is not consumed.
  const link = { path: 'notes/Alpha.md' };
  noteLinkRequest.set(link);
  await tick();
  expect(get(noteLinkRequest), 'no subscriber consumes a terminal link under Cloud').toBe(link);

  // The terminal hotkey is inert: not prevented, no terminal state, no panel.
  const notPrevented = await fireEvent.keyDown(window, { key: 'j', metaKey: true });
  await tick();
  expect(notPrevented, '⌘J is not handled under Cloud').toBe(true);
  expect(get(terminalOpen)).toBe(false);
  expect(screen.queryByTestId('note-page-stub'), 'no terminal panel mounts (TerminalPanel is stubbed)').toBeNull();

  for (const spy of Object.values(bridge)) expect(spy).not.toHaveBeenCalled();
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

  // The real embedded path: real App board mounted directly (Header is stubbed here; Header.test.js covers the account menu).
  expect(getVaultRuntime().mode).toBe('cloud');
  expect(screen.queryByTestId('cloud-mode')).toBeNull();
  expect(screen.getByTestId('cloud-app-host')).toBeTruthy();
  expect(screen.getByTestId('header-stub')).toBeTruthy();
  expect(screen.queryByTestId('title-bar'), 'embedded: no desktop title bar').toBeNull();
  expect(screen.queryByTestId('sidebar-stub')).toBeNull();
  expect(screen.queryByText('search visible')).toBeNull();
  expect(document.querySelector('#board-sort')).toBeNull();
  // Every request through the whole real path stayed inside the Cloud API.
  const urls = calls.map((call) => call.url);
  expect(urls).toContain('/api/cloud/auth/me');
  expect(urls).toContain('/api/cloud/vault');
  expect(urls).toContain('/api/cloud/notes?limit=36&offset=0');
  expect(urls.every((url) => url.startsWith('/api/cloud/')), urls.join(', ')).toBe(true);
  expect(reloadSpy).not.toHaveBeenCalled();
});

test('Cloud: syncBoardPins не переписывает Cloud refs из Local pin-состояния', async () => {
  installCloudRuntime();
  installCloudFetch({
    'GET /api/cloud/notes?limit=36&offset=0': cloudListPage([cloudSummary({ pinned: false })], { total: 1 }),
  });
  render(App, { embedded: true });
  await waitFor(() => expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy());
  const before = get(homeRecentNotes).map((note) => ({ id: note.id, pinned: Boolean(note.pinned) }));
  expect(before).toEqual([{ id: CLOUD_UUID_1, pinned: false }]);

  // The persisted Local pin list arrives late and names the same display path as pinned.
  const { pinnedNotes, pinsKnown } = await import('./lib/sidebar-pinned.js');
  pinsKnown.set(true);
  pinnedNotes.set([{ path: 'notes/Work/Alpha.md', name: 'Alpha' }]);
  await tick();
  await tick();

  const after = get(homeRecentNotes).map((note) => ({ id: note.id, pinned: Boolean(note.pinned) }));
  expect(after, 'persisted Local pins never rewrite Cloud board refs').toEqual(before);
  // Cleanup so a later Local test does not inherit the pin state.
  pinsKnown.set(false);
  pinnedNotes.set([]);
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

  // Typing target ignores single-key [ shortcut.
  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  await fireEvent.keyDown(input, { key: '[', code: 'BracketLeft' });
  expect(get(sidebarOpen)).toBe(true);
  input.remove();

  // Outside typing target: [ toggles sidebar.
  await fireEvent.keyDown(window, { key: '[', code: 'BracketLeft' });
  expect(get(sidebarOpen)).toBe(false);
  await fireEvent.keyDown(window, { key: '[', code: 'BracketLeft' });
  expect(get(sidebarOpen)).toBe(true);

  // c opens create note modal.
  await fireEvent.keyDown(window, { key: 'c', code: 'KeyC' });
  await waitFor(() => expect(screen.getByLabelText(uiText.sidebar.modals.title)).toBeTruthy());
  await fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.queryByLabelText(uiText.sidebar.modals.title)).toBeNull());

  // g → i navigates to /inbox.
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
  });

  render(App, { embedded: true });
  await tick();

  expect(screen.getByTestId('app-boot-loader')).toBeTruthy();

  resolveList(cloudListPage([cloudSummary()], { total: 1 }));
  await waitFor(() => expect(screen.queryByTestId('app-boot-loader')).toBeNull());
  expect(screen.getByRole('button', { name: /Alpha/ })).toBeTruthy();
});
