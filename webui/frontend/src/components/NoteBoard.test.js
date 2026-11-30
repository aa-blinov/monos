import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NoteBoard from './NoteBoard.svelte';
import { conflictedNotes } from '../lib/git-conflicts.js';
import { locale, uiText } from '../lib/strings.js';
import { boardSort } from '../lib/dashboard.js';
import { boardColumns, boardGroupByColor, boardGroupByFolder } from '../stores.js';

function jsonResponse(data, ok = true) {
  return {
    ok,
    async json() {
      return data;
    },
  };
}

const notes = [
  {
    path: 'notes/Work/Alpha.md',
    name: 'Alpha',
    excerpt: 'Alpha excerpt',
    color: '#8ec07c',
    tags: ['work'],
    category: 'Work',
    lastOpened: '2026-06-03T10:20:00.000Z',
  },
  {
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
  boardGroupByColor.set(false);
  boardGroupByFolder.set(false);
  boardSort.set('modified');
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = init.method || 'GET';

    if (url === '/api/file?path=notes%2FWork%2FAlpha.md') {
      return jsonResponse({ content: '---\ntitle: Alpha\ntags: []\n---\n\n## Alpha heading\n\nAlpha body preview' });
    }

    if (url === '/api/file?path=notes%2FWork%2FBeta.md') {
      return jsonResponse({ content: '---\ntitle: Beta\ntags: []\n---\n\nBeta body start for the board card.' });
    }

    if (url === '/api/directory/icon?path=notes%2FWork%2FBeta.md' && method === 'POST') {
      return jsonResponse({ message: 'Icon updated' });
    }

    if (url === '/api/search' && method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.query === 'beta' && body.search_content === true) {
        return jsonResponse([{ ...notes[1], excerpt: 'Beta full text match' }]);
      }
      return jsonResponse([]);
    }

    return jsonResponse({}, false);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('NoteBoard открывает карточку сразу в полную заметку', async () => {
  const { component } = render(NoteBoard, { notes });
  const openFull = vi.fn();
  component.$on('openFull', openFull);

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
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor('#8ec07c') }));

  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/directory/icon?path=notes%2FWork%2FBeta.md', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ color: '#8ec07c' }),
  })));
});

test('NoteBoard группирует board по цветам только после включения переключателя', async () => {
  render(NoteBoard, { notes });

  expect(screen.queryByText(uiText.app.board.colorGroup('#8ec07c'))).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.groupByColor }));

  expect(screen.getByText(uiText.app.board.colorGroup('#8ec07c'))).toBeTruthy();
  expect(screen.getByText(uiText.app.board.colorGroup('#fabd2f'))).toBeTruthy();
});

test('NoteBoard показывает переключатель группировки по цветам на мобильном', async () => {
  render(NoteBoard, { notes, mobile: true });

  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.groupByColor }));

  expect(screen.getByText(uiText.app.board.colorGroup('#8ec07c'))).toBeTruthy();
  expect(screen.getByText(uiText.app.board.colorGroup('#fabd2f'))).toBeTruthy();
});

// Which counts fit is worked out from the board's own width (lib/dashboard.js, fittingColumnCounts); jsdom has
// no layout, so here the board is as narrow as can be.
test('NoteBoard: где не влезают даже две колонки, цифр нет, а выбор не теряется', () => {
  boardColumns.set('4');
  render(NoteBoard, { notes });

  for (const count of [2, 3, 4]) {
    expect(screen.queryByRole('button', { name: uiText.app.board.columns(count) })).toBeNull();
  }
  expect(get(boardColumns)).toBe('4');
  expect(screen.getByRole('button', { name: uiText.app.board.groupByColor })).toBeTruthy();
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
  const { component } = render(NoteBoard, { notes, showCreateCard: true });
  const createNote = vi.fn();
  component.$on('createNote', createNote);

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

test('NoteBoard догружает начало контента, если recent excerpt служебный', async () => {
  render(NoteBoard, {
    notes: [{ ...notes[1], excerpt: 'Last opened: 20260603T13:10' }],
  });

  expect(screen.queryByText(/Last opened/)).toBeNull();
  await waitFor(() => expect(screen.getByText(/Beta body start for the board card/)).toBeTruthy());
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

test('NoteBoard помечает заметку с конфликтом синхронизации', () => {
  conflictedNotes.set(new Set(['notes/Work/Alpha.md']));
  try {
    render(NoteBoard, { notes });
    const alpha = screen.getByRole('button', { name: /Alpha/ });
    const beta = screen.getByRole('button', { name: /Beta/ });
    expect(alpha.textContent).toContain(uiText.app.board.conflict);
    expect(beta.textContent).not.toContain(uiText.app.board.conflict);
  } finally {
    conflictedNotes.set(new Set());
  }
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
