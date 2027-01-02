import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NoteBoard from './NoteBoard.svelte';
import { locale, uiText } from '../lib/strings.js';
import { boardSort, boardTag, homeTags } from '../lib/dashboard.js';
import { boardColumns, boardBrowseFolders, boardGroupByColor, boardGroupByFolder } from '../stores.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from '../lib/vault/runtime.js';
import { CLOUD_PARITY_CAPABILITIES } from '../lib/vault/contract.js';

function jsonResponse(data, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    async json() { return data; },
    async text() { return JSON.stringify(data); },
  };
}

const UUID_ALPHA = '123e4567-e89b-42d3-a456-426614174011';
const UUID_BETA = '123e4567-e89b-42d3-a456-426614174012';
const notes = [
  {
    id: UUID_ALPHA,
    path: 'notes/Work/Alpha.md',
    name: 'Alpha',
    excerpt: 'Alpha excerpt',
    color: '#8ec07c',
    tags: ['work'],
    category: 'Work',
    lastOpened: '2026-06-03T10:20:00.000Z',
  },
  {
    id: UUID_BETA,
    path: 'notes/Work/Beta.md',
    name: 'Beta',
    excerpt: 'Beta excerpt',
    color: '#fabd2f',
    tags: [],
    category: 'Work',
    lastOpened: '2026-06-02T10:20:00.000Z',
  },
];

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 });
  locale.set('en');
  boardColumns.set('3');
  boardBrowseFolders.set(true);
  boardGroupByColor.set(false);
  boardGroupByFolder.set(false);
  boardSort.set('modified');
  getVaultRuntime().adapter.registerNoteRef({ id: UUID_ALPHA, path: 'notes/Work/Alpha.md' });
  getVaultRuntime().adapter.registerNoteRef({ id: UUID_BETA, path: 'notes/Work/Beta.md' });
  const fetchMock = vi.fn(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('/color')) return jsonResponse({ ok: true });
    if (url === '/api/cloud/search') return jsonResponse({ results: [{ ...notes[1], excerpt: 'Beta full text match' }], total: 1, hasMore: false });
    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('NoteBoard открывает карточку сразу в полную заметку', async () => {
  const openFull = vi.fn();
  render(NoteBoard, { props: { notes }, events: { openFull } });

  await fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));

  expect(openFull).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.objectContaining({ path: 'notes/Work/Alpha.md' }),
  }));
  expect(screen.queryByTestId('note-preview-body')).toBeNull();
});

test('NoteBoard context menu может перекрасить карточку', async () => {
  render(NoteBoard, { notes });

  await fireEvent.contextMenu(screen.getByRole('button', { name: /Beta/ }), { clientX: 20, clientY: 30 });
  expect(screen.queryByRole('menuitem', { name: /Bring to top/ })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: /Preview/ })).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor('#4d8f75') }));

  await waitFor(() => expect(fetch).toHaveBeenCalledWith(`/api/cloud/notes/${UUID_BETA}/color`, expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ color: '#4d8f75' }),
  })));
});

test('NoteBoard группирует board по цветам только после включения переключателя', async () => {
  render(NoteBoard, { notes });

  expect(screen.queryByText(uiText.app.board.colorGroup('#8ec07c'))).toBeNull();
  await fireEvent.click(screen.getByTestId('board-view-toggle'));
  await fireEvent.click(screen.getByTestId('board-group-color'));

  expect(screen.getByText(uiText.app.board.colorGroup('#8ec07c'))).toBeTruthy();
  expect(screen.getByText(uiText.app.board.colorGroup('#fabd2f'))).toBeTruthy();
});

test('NoteBoard показывает переключатель группировки по цветам на мобильном', async () => {
  render(NoteBoard, { notes, mobile: true });

  await fireEvent.click(screen.getByTestId('board-view-toggle'));
  await fireEvent.click(screen.getByTestId('board-group-color'));

  expect(screen.getByText(uiText.app.board.colorGroup('#8ec07c'))).toBeTruthy();
  expect(screen.getByText(uiText.app.board.colorGroup('#fabd2f'))).toBeTruthy();
});

// Which counts fit is worked out from the board's own width (lib/dashboard.js, fittingColumnCounts); jsdom has
// no layout, so here the board is as narrow as can be.
test('NoteBoard: где не влезают даже две колонки, цифр нет, а выбор не теряется', async () => {
  boardColumns.set('4');
  render(NoteBoard, { notes });

  await fireEvent.click(screen.getByTestId('board-view-toggle'));
  for (const count of [2, 3, 4]) {
    expect(screen.queryByRole('button', { name: uiText.app.board.columns(count) })).toBeNull();
  }
  expect(get(boardColumns)).toBe('4');
  expect(screen.getByTestId('board-group-color')).toBeTruthy();
});

test('NoteBoard показывает много тегов перед датой открытия в desktop карточке', () => {
  const taggedNote = {
    ...notes[0],
    tags: ['work', 'release', 'smoke', 'mobile', 'design', 'review', 'archive', 'later'],
  };

  render(NoteBoard, { notes: [taggedNote] });

  const card = screen.getByRole('button', { name: /Alpha/ });
  const text = card.textContent;
  expect(text).toContain('#work');
  expect(text).toContain('#smoke');
  expect(text).toContain('+5');
  expect(text).not.toContain('#review');
  const date = card.querySelector('time').textContent.trim();
  expect(text.indexOf('+5')).toBeLessThan(text.indexOf(date));
});

test('NoteBoard показывает путь под названием без имени файла', () => {
  const nestedNote = {
    path: 'notes/Projects/Archive/Idea.md',
    name: 'Idea Title',
    excerpt: 'Short body',
    tags: [],
    lastOpened: '2026-06-03T10:20:00.000Z',
  };

  render(NoteBoard, { notes: [nestedNote] });

  const card = screen.getByRole('button', { name: /Idea Title/ });
  const text = card.textContent;
  expect(text).toContain('Idea Title');
  expect(text).toContain('Projects/Archive');
  expect(text).not.toContain('Projects/Archive/Idea.md');
  expect(text.indexOf('Idea Title')).toBeLessThan(text.indexOf('Projects/Archive'));
});

test('NoteBoard показывает дату открытия на мобильной карточке коротким форматом', () => {
  locale.set('en');
  render(NoteBoard, {
    mobile: true,
    notes: [{
      path: 'notes/Daily/13-06-26-13-16-01.md',
      name: '13-06-26-13-16-01',
      excerpt: 'Приветик, как ты, как сам',
      tags: [],
      lastOpened: '2026-06-13T13:16:01.000Z',
    }],
  });

  const card = screen.getByRole('button', { name: /13-06-26-13-16-01/ });
  const text = card.textContent.replace(/\s+/g, ' ');
  expect(text).toContain('Daily');
  expect(text).not.toContain('Daily/13-06-26-13-16-01.md');
  // The card shows the day; what the date means and the exact moment are in the tooltip.
  const time = card.querySelector('time');
  expect(time.textContent.trim()).toMatch(/Jun 13|13 Jun/);
  expect(time.getAttribute('title')).toMatch(new RegExp(`^${uiText.app.board.opened} `));
});

test('NoteBoard показывает дату открытия в русском формате день-месяц', () => {
  locale.set('ru');
  render(NoteBoard, {
    mobile: true,
    notes: [{
      path: 'notes/Daily/13-06-26-13-16-01.md',
      name: '13-06-26-13-16-01',
      excerpt: 'Приветик, как ты, как сам',
      tags: [],
      lastOpened: '2026-06-13T13:16:01.000Z',
    }],
  });

  const card = screen.getByRole('button', { name: /13-06-26-13-16-01/ });
  const text = card.textContent.replace(/\s+/g, ' ');
  expect(card.querySelector('time').textContent.trim()).toMatch(/^13 июн/);
  expect(text).not.toContain('06/13');
});

test('NoteBoard показывает дату изменения, если она пришла с dashboard API', () => {
  render(NoteBoard, {
    notes: [{ ...notes[0], modified: '2026-06-04T12:00:00.000Z' }],
  });

  const card = screen.getByRole('button', { name: /Alpha/ });
  const time = card.querySelector('time');
  expect(time.getAttribute('title')).toMatch(new RegExp(`^${uiText.app.board.modified} `));
  // The word is not repeated on every card: the board is ordered by change, so the date speaks for itself.
  expect(card.textContent).not.toContain(uiText.app.board.modified);
  expect(card.textContent).not.toContain(uiText.app.board.opened);
});

test('NoteBoard показывает псевдо-карточку создания заметки первой', async () => {
  const createNote = vi.fn();
  render(NoteBoard, { props: { notes, showCreateCard: true }, events: { createNote } });

  const createCard = screen.getByTestId('board-create-card');
  const alphaCard = screen.getByRole('button', { name: /Alpha/ });
  expect(createCard.compareDocumentPosition(alphaCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await fireEvent.click(createCard);
  expect(createNote).toHaveBeenCalledTimes(1);
});

test('NoteBoard не рисует псевдо-карточку внутри группировки по папкам', () => {
  boardGroupByFolder.set(true);
  render(NoteBoard, { notes, showCreateCard: true });

  expect(screen.queryByTestId('board-create-card')).toBeNull();
  expect(screen.getAllByText('Work').length).toBeGreaterThan(0);
});

test('NoteBoard переносит карточку на папку, но ручной порядок не трогает', async () => {
  render(NoteBoard, { notes });
  const written = {};
  const dataTransfer = {
    effectAllowed: '',
    setData: (type, value) => { written[type] = value; },
    getData: (type) => written[type] ?? '',
  };

  expect(screen.getByRole('button', { name: /Alpha/ }).draggable).toBe(true);
  expect(screen.getByRole('button', { name: /Beta/ }).draggable).toBe(true);

  await fireEvent.dragStart(screen.getByRole('button', { name: /Beta/ }), { dataTransfer });

  // Карточка отдаёт тот же payload, что и строка дерева, иначе папка её не примет.
  expect(written['text/plain']).toBe('notes/Work/Beta.md');
  expect(JSON.parse(written['application/x-monos-note-paths'])).toEqual(['notes/Work/Beta.md']);

  // Порядок на доске по-прежнему считает сервер, а не перетаскивание.
  expect(fetch).not.toHaveBeenCalledWith('/api/notes/reorder', expect.anything());
  expect(fetch).not.toHaveBeenCalledWith('/api/notes/touch?path=notes%2FWork%2FBeta.md', expect.anything());
});

test('NoteBoard отключает перетаскивание в глобальных результатах поиска', () => {
  // highlight — это то, что ставит SearchResults: глобальный поиск. Обычная доска его не ставит.
  render(NoteBoard, { notes, query: 'alpha', highlight: true });

  expect(screen.getByRole('button', { name: /Alpha/ }).draggable).toBe(false);
  expect(screen.getByRole('button', { name: /Beta/ }).draggable).toBe(false);
});

test('NoteBoard подсвечивает совпадение в заголовке результата поиска', () => {
  render(NoteBoard, {
    notes: [{ ...notes[0], name: 'Предложение по демо-стенду' }],
    query: 'предложение по дем',
    highlight: true,
  });

  const card = screen.getByRole('button', { name: /Предложение/ });
  const mark = card.querySelector('mark');
  expect(mark?.textContent).toBe('Предложение по дем');
});

test('NoteBoard выбирает порядок тематическим меню, а не системной выпадашкой', async () => {
  render(NoteBoard, { notes });

  const trigger = screen.getByRole('button', {
    name: `${uiText.app.board.sortLabel}: ${uiText.app.board.sortModified}`,
  });
  await fireEvent.click(trigger);

  const menu = await screen.findByRole('menu', { name: uiText.app.board.sortLabel });
  // A native select would draw its own popup over the page, with the system's colours.
  expect(menu.querySelector('select')).toBeNull();
  expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(3);

  await fireEvent.click(within(menu).getByRole('menuitemradio', { name: uiText.app.board.sortTitle }));

  expect(get(boardSort)).toBe('title');
  // The panel leaves with the kit's exit motion, so it is still on the page for a moment after the choice. The
  // default second of `waitFor` was enough on a quiet machine and not on a loaded CI runner, where this test failed
  // once with the menu still in the page.
  await waitFor(
    () => expect(screen.queryByRole('menu', { name: uiText.app.board.sortLabel })).toBeNull(),
    { timeout: 3000 },
  );
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

// --- The Cloud board: refs in, Local-only controls and requests out ----------

const CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];
const CLOUD_UUID_1 = '123e4567-e89b-42d3-a456-426614174001';
const CLOUD_UUID_2 = '123e4567-e89b-42d3-a456-426614174002';

function cloudRef(overrides = {}) {
  return {
    id: CLOUD_UUID_1,
    path: 'notes/Work/Alpha.md',
    portablePath: 'Work/Alpha.md',
    name: 'Alpha',
    isDir: false,
    version: 'v1',
    modified: '2026-12-19T10:00:00.000Z',
    excerpt: 'alpha body',
    category: 'Work',
    tags: ['work'],
    pinned: false,
    ...overrides,
  };
}

function installCloudRuntime() {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
}

test('Cloud: доска скрывает Local-only контролы и не делает ни одного Local-запроса', async () => {
  installCloudRuntime();
  const fetchMock = vi.fn(async () => jsonResponse({}, false));
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(NoteBoard, {
    notes: [
      cloudRef(),
      cloudRef({ id: CLOUD_UUID_2, path: 'notes/Beta.md', portablePath: 'Beta.md', name: 'Beta', excerpt: '' }),
    ],
    showCreateCard: true,
  });

  // Order, grouping and tag filters are Local mechanics: absent, not dead.
  expect(document.querySelector('#board-sort')).toBeNull();
  expect(screen.queryByTestId('board-view-toggle')).toBeNull();
  expect(screen.queryByTestId('board-group-color')).toBeNull();
  expect(screen.queryByTestId('board-group-folder')).toBeNull();
  // Folder creation belongs to the tree; note creation is a granted capability.
  expect(screen.queryByTestId('board-new-folder')).toBeNull();
  expect(screen.getByTestId('board-new-note')).toBeTruthy();
  expect(screen.getByTestId('board-create-card')).toBeTruthy();
  // Drag-drop and context actions are Local surfaces.
  expect(screen.getByRole('button', { name: /Alpha/ }).draggable).toBe(false);
  await fireEvent.contextMenu(screen.getByRole('button', { name: /Alpha/ }), { clientX: 20, clientY: 30 });
  expect(screen.queryByRole('menu')).toBeNull();
  // No tag-stats load, no /api/file excerpt hydration: the Cloud DTO carries the excerpt.
  expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([]);
});

test('Cloud: доска показывает ref-поля и группу закреплённых из данных', () => {
  installCloudRuntime();
  globalThis.fetch = vi.fn(async () => jsonResponse({}, false));
  window.fetch = globalThis.fetch;

  render(NoteBoard, { notes: [cloudRef({ pinned: true })] });

  const card = screen.getByRole('button', { name: /Alpha/ });
  expect(card.textContent).toContain('Alpha');
  expect(card.textContent).toContain('Work');
  expect(card.textContent).toContain('#work');
  expect(card.textContent).toContain('alpha body');
  // The group heading and the card's own pin label both read "Pinned": assert presence, not uniqueness.
  expect(screen.getAllByText(uiText.app.board.pinnedGroup).length).toBeGreaterThan(0);
});

test('Cloud full parity: доска показывает сортировку, группировку, перетаскивание и меню карточки без Local-запросов', async () => {
  configureVaultRuntime(createCloudRuntime({
    user: { id: 'user-1' },
    vaultId: 'vault-1',
    capabilities: CLOUD_PARITY_CAPABILITIES,
  }));
  const fetchMock = vi.fn(async (input) => {
    const url = String(input);
    if (url.includes('/color')) return jsonResponse({ ok: true });
    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(NoteBoard, {
    notes: [cloudRef()],
    showCreateCard: true,
  });

  expect(document.querySelector('#board-sort')).toBeTruthy();
  await fireEvent.click(screen.getByTestId('board-view-toggle'));
  expect(screen.getByTestId('board-group-color')).toBeTruthy();
  expect(screen.getByTestId('board-group-folder')).toBeTruthy();

  const card = screen.getByRole('button', { name: /Alpha/ });
  expect(card.draggable).toBe(true);

  await fireEvent.contextMenu(card, { clientX: 20, clientY: 30 });
  expect(screen.getByTestId('card-pin-toggle')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor('#4d8f75') }));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    `/api/cloud/notes/${CLOUD_UUID_1}/color`,
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ color: '#4d8f75' }) }),
  ));
  expect(fetchMock.mock.calls.every(([url]) => String(url).startsWith('/api/cloud/'))).toBe(true);
});

test('NoteBoard рисует плитки папок перед заметками, хлебные крошки, пустую папку и переключатель папок', async () => {
  locale.set('ru');
  const openFolder = vi.fn();
  const sampleFolders = [{
    path: 'Обо мне',
    fullPath: 'notes/Обо мне',
    name: 'Обо мне',
    icon: 'briefcase',
    color: '#4d8f75',
    subfolderCount: 1,
    noteCount: 4,
    previewItems: ['Книга', 'Саша Блинов'],
  }];

  const { rerender } = render(NoteBoard, {
    props: {
      notes: [notes[0]],
      folders: sampleFolders,
      currentFolder: '',
      canBrowseFolders: true,
      mobile: true,
    },
    events: { openFolder },
  });

  const folderCard = screen.getByTestId('folder-card');
  const noteCard = screen.getByRole('button', { name: /Alpha/ });
  expect(folderCard.classList.contains('h-48')).toBe(true);
  expect(folderCard.compareDocumentPosition(noteCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await fireEvent.click(folderCard);
  expect(openFolder).toHaveBeenCalledWith(expect.objectContaining({ detail: 'Обо мне' }));

  await rerender({
    notes: [],
    folders: [],
    currentFolder: 'Обо мне/Книга',
    canBrowseFolders: true,
    mobile: true,
  });

  const breadcrumbs = screen.getByTestId('board-folder-breadcrumbs');
  expect(breadcrumbs.textContent).toContain('Все разделы');
  expect(breadcrumbs.textContent).toContain('Обо мне');
  expect(breadcrumbs.textContent).toContain('Книга');
  expect(screen.getByTestId('board-folder-empty')).toBeTruthy();

  await fireEvent.click(screen.getByTestId('board-folder-up'));
  expect(openFolder).toHaveBeenCalledWith(expect.objectContaining({ detail: 'Обо мне' }));

  await fireEvent.click(screen.getByTestId('board-view-toggle'));
  await fireEvent.click(screen.getByTestId('board-browse-folders'));
  expect(get(boardBrowseFolders)).toBe(false);
  expect(openFolder).toHaveBeenCalledWith(expect.objectContaining({ detail: '' }));
});

test('NoteBoard на телефоне держит полный путь и фильтры в одной строке с BottomSheet', async () => {
  const originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query) => ({
      matches: query === '(max-width: 639px)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });

  try {
    locale.set('ru');
    homeTags.set([
      { tag: 'книга', count: 5 },
      { tag: 'мысли', count: 2 },
    ]);
    boardTag.set('');
    boardSort.set('modified');
    boardBrowseFolders.set(true);
    boardGroupByColor.set(false);
    boardGroupByFolder.set(false);

    render(NoteBoard, {
      props: {
        notes,
        folders: [],
        currentFolder: 'Обо мне/Книга',
        canBrowseFolders: true,
        mobile: true,
      },
    });

    const toolbar = screen.getByTestId('board-toolbar');
    const breadcrumbs = within(toolbar).getByTestId('board-folder-breadcrumbs');
    expect(breadcrumbs.textContent).toContain('Все разделы');
    expect(breadcrumbs.textContent).toContain('Обо мне');
    expect(breadcrumbs.textContent).toContain('Книга');
    expect(breadcrumbs.querySelector('.truncate')).toBeNull();

    const trigger = within(toolbar).getByTestId('board-filters-trigger');
    expect(trigger.textContent).toContain('Фильтры');
    expect(screen.queryByTestId('board-view-toggle')).toBeNull();

    await fireEvent.click(trigger);
    const sheet = screen.getByTestId('board-filter-sheet');
    expect(sheet).toBeTruthy();

    await fireEvent.click(within(sheet).getByTestId('board-sort-title'));
    expect(get(boardSort)).toBe('title');
    expect(trigger.textContent).toContain('(1)');

    await fireEvent.click(within(sheet).getByText('#книга'));
    expect(get(boardTag)).toBe('книга');
    expect(trigger.textContent).toContain('(2)');

    await fireEvent.click(screen.getByTestId('board-filter-sheet-reset'));
    expect(get(boardSort)).toBe('modified');
    expect(get(boardTag)).toBe('');
    expect(get(boardBrowseFolders)).toBe(true);
    expect(trigger.textContent?.trim()).toBe('Фильтры');

    await fireEvent.click(screen.getByTestId('board-filter-sheet-done'));
    await waitFor(() => expect(screen.queryByTestId('board-filter-sheet')).toBeNull());
  } finally {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    homeTags.set([]);
    boardTag.set('');
  }
});

test('NoteBoard поддерживает множественный выбор и массовые действия через bulk-tag', async () => {
  const fetchMock = vi.fn(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === '/api/cloud/notes/bulk-tag') return jsonResponse({ ok: true, count: 2 });
    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  render(NoteBoard, { notes });

  await fireEvent.click(screen.getByTestId('board-select-toggle'));
  const bar = screen.getByTestId('board-bulk-bar');
  expect(bar.textContent).toContain('Selected: 0');

  await fireEvent.click(screen.getByRole('button', { name: /Alpha/ }));
  expect(bar.textContent).toContain('Selected: 1');

  await fireEvent.click(within(bar).getByRole('button', { name: 'All' }));
  expect(bar.textContent).toContain('Selected: 2');

  await fireEvent.click(within(bar).getByRole('button', { name: 'Tag' }));
  const input = within(bar).getByPlaceholderText('Tag name');
  await fireEvent.input(input, { target: { value: 'focus' } });
  await fireEvent.click(within(bar).getByRole('button', { name: 'Apply' }));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    '/api/cloud/notes/bulk-tag',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ ids: [UUID_ALPHA, UUID_BETA], paths: [], tag: 'focus', remove: false }),
    }),
  ));
});

test('NoteBoard: неудавшееся массовое действие называет причину и не снимает выбор', async () => {
  const fetchMock = vi.fn(async () => new Response(
    JSON.stringify({ detail: 'Folder is gone', code: 'not_found' }),
    { status: 404, headers: { 'content-type': 'application/json' } },
  ));
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  render(NoteBoard, { props: { notes } });

  await fireEvent.click(screen.getByTestId('board-select-toggle'));
  const bar = screen.getByTestId('board-bulk-bar');
  await fireEvent.click(within(bar).getByRole('button', { name: 'All' }));
  await fireEvent.click(within(bar).getByRole('button', { name: 'Trash' }));
  await fireEvent.click(within(bar).getByRole('button', { name: 'Confirm' }));

  const alert = await screen.findByTestId('board-bulk-error');
  expect(alert.getAttribute('role')).toBe('alert');
  expect(alert.textContent).toBe('Failed: 2 of 2 (Folder is gone)');
  expect(within(bar).getByText('Selected: 2')).toBeTruthy();
});

test('NoteBoard: отпущенный и отменённый жест не оставляют полосу обновления', async () => {
  for (const end of ['touchEnd', 'touchCancel']) {
    const view = render(NoteBoard, { props: { notes } });
    // App.svelte owns the scroll container the gesture measures.
    view.container.setAttribute('data-board-scroll', '');
    const card = screen.getByRole('button', { name: /Alpha/ });
    await fireEvent.touchStart(card, { touches: [{ clientY: 100 }] });
    await fireEvent.touchMove(card, { touches: [{ clientY: 150 }] });
    expect(screen.getByTestId('board-ptr-indicator')).toBeTruthy();
    await fireEvent[end](card, { touches: [] });
    expect(screen.queryByTestId('board-ptr-indicator')).toBeNull();
    view.unmount();
  }
});

test('NoteBoard применяет массовый цвет из списка строк без падения', async () => {
  const fetchMock = vi.fn(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === '/api/cloud/notes/bulk-action') return jsonResponse({ ok: true, count: 2 });
    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  render(NoteBoard, { notes });

  await fireEvent.click(screen.getByTestId('board-select-toggle'));
  const bar = screen.getByTestId('board-bulk-bar');
  await fireEvent.click(within(bar).getByRole('button', { name: 'All' }));
  await fireEvent.click(within(bar).getByRole('button', { name: 'Color' }));
  await fireEvent.click(within(bar).getByRole('button', { name: uiText.app.board.applyColor('#4d8f75') }));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    '/api/cloud/notes/bulk-action',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ ids: [UUID_ALPHA, UUID_BETA], action: 'color', color: '#4d8f75' }),
    }),
  ));
});
