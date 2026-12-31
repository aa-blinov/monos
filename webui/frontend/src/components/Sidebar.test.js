import { get } from 'svelte/store';
import { trashedNotice } from '../lib/trash-undo.js';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, test, expect, vi } from 'vitest';
import Sidebar from './Sidebar.svelte';
import { locale, translations, uiText } from '../lib/strings.js';
import { editorState } from '../stores.js';
import { markPinned } from '../lib/sidebar-pinned.js';



async function flushPromises() { await tick(); await tick(); }

// The sidebar loads the tree when it mounts; a test acts only after that load has landed.
async function treeLoaded() {
  await waitFor(() => expect(globalThis.fetch.mock.calls.some(([url]) => String(url).startsWith('/api/tree'))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await tick();
}

function jsonResponse(data, ok = true) {
  return {
    ok,
    async json() {
      return data;
    },
  };
}

function createTree() {
  return {
    path: 'notes',
    name: 'notes',
    is_dir: true,
    children: [
      {
        path: 'notes/Work',
        name: 'Work',
        is_dir: true,
        children: [
          {
            path: 'notes/Work/Alpha.md',
            name: 'Alpha.md',
            is_dir: false,
            children: [],
            metadata: { title: 'Alpha Note', category: 'Work', tags: ['alpha'] },
          },
          {
            path: 'notes/Work/Nested',
            name: 'Nested',
            is_dir: true,
            children: [],
          },
        ],
      },
    ],
  };
}

/** Найти заметку в дереве по пути — нужно, чтобы замоканное закрепление возвращалось. */
function treeNoteByPath(node, target) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = treeNoteByPath(child, target);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  if (node.path === target && node.is_dir === false) return node;
  return treeNoteByPath(node.children, target);
}

function treeNodeByPath(node, target) {
  if (!node || typeof node !== 'object') return null;
  if (node.path === target) return node;
  for (const child of node.children || []) {
    const found = treeNodeByPath(child, target);
    if (found) return found;
  }
  return null;
}

function countTreeNotes(node) {
  if (!node) return 0;
  let count = node.is_dir ? 0 : 1;
  for (const child of node.children || []) count += countTreeNotes(child);
  return count;
}

function treePage(tree, parentPath) {
  const node = treeNodeByPath(tree, parentPath) || tree;
  const children = [...(node.children || [])]
    .sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name))
    .map((child) => child.is_dir
      ? { ...child, children: [], children_loaded: false, children_loading: false, children_has_more: false, children_total: 0 }
      : child);
  const page = {
    ...node,
    children,
    children_loaded: true,
    children_loading: false,
    children_has_more: false,
    children_total: children.length,
    limit: 200,
    offset: 0,
  };
  if (parentPath === 'notes') {
    page.total_notes = countTreeNotes(tree);
    page.pinned = [];
    const walk = (current) => {
      if (!current) return;
      if (!current.is_dir && current.metadata?.pinned) page.pinned.push({ path: current.path, name: current.metadata.title || current.name });
      for (const child of current.children || []) walk(child);
    };
    walk(tree);
  }
  return page;
}

function createFetchMock(external = null) {
  let treeVersion = 0;
  let currentTree = null;
  let alphaPath = 'notes/Work/Alpha.md';
  let alphaName = 'Alpha.md';
  let deletedAlpha = false;
  let alphaFavorite = false;

  function buildTree() {
    const tree = createTree();
    // Закрепление теперь приезжает вместе с деревом — из шапки заметки.
    for (const child of tree.children[0]?.children || []) {
      if (typeof child.pinned === 'boolean') child.metadata = { ...child.metadata, pinned: child.pinned };
    }
    if (alphaPath === 'notes/Alpha.md') {
      tree.children[0].children = tree.children[0].children.slice(1);
      tree.children.push({
        path: alphaPath,
        name: alphaName,
        is_dir: false,
        children: [],
        metadata: { title: 'Alpha Note', category: '', tags: ['alpha'] },
      });
    } else {
      tree.children[0].children[0].path = alphaPath;
      tree.children[0].children[0].name = alphaName;
    }
    if (external?.deletedAlpha ?? deletedAlpha) tree.children[0].children = [];
    if (treeVersion > 0) {
      tree.children[0].children.push({
        path: 'notes/Inbox.md',
        name: 'Inbox.md',
        is_dir: false,
        children: [],
        metadata: { title: 'Inbox', category: '', tags: [] },
      });
    }
    return tree;
  }

  return vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = init.method || 'GET';

    if (url.startsWith('/api/file/metadata') && method === 'PUT') {
      const target = decodeURIComponent(url.split('path=')[1] || '');
      const body = JSON.parse(init.body || '{}');
      const node = treeNoteByPath(createTree(), target);
      if (node) node.pinned = Boolean(body.pinned);
      return { ok: true, status: 200, json: async () => ({}) };
    }

    if (url.startsWith('/api/file-info') && method === 'GET') {
      return jsonResponse({
        properties: alphaFavorite ? [{ key: 'monos-favorite', type: 'checkbox', value: true }] : [],
      });
    }

    if (url.startsWith('/api/file/property') && method === 'PUT') {
      const body = JSON.parse(init.body || '{}');
      alphaFavorite = body.remove ? false : body.value === true;
      return jsonResponse({ message: 'Saved' });
    }

    if (url.startsWith('/api/tree/children')) {
      const requestUrl = new URL(url, 'http://localhost');
      const parentPath = requestUrl.searchParams.get('path') || 'notes';
      if (parentPath === 'notes') {
        currentTree = buildTree();
        treeVersion += 1;
      } else {
        currentTree ||= buildTree();
      }
      return jsonResponse(treePage(currentTree, parentPath));
    }

    if (url === '/api/notes/recent?limit=5') {
      return jsonResponse([
        { path: 'notes/Work/Alpha.md', name: 'Alpha Note' },
      ]);
    }

    if (url === '/api/tags') {
      return jsonResponse(['alpha', 'beta']);
    }

    if (url === '/api/directories') {
      return jsonResponse(['', 'Work', 'Work/Nested']);
    }

    if (url === '/api/notes/create' && method === 'POST') {
      const body = JSON.parse(init.body);
      return jsonResponse({
        path: body.category ? `notes/${body.category}/${body.title}.md` : `notes/${body.title}.md`,
        name: `${body.title}.md`,
      });
    }

    if (url.startsWith('/api/attachments?notePath=') && method === 'POST') {
      return jsonResponse({
        path: 'notes/Quick Notes/_attachments/image.webp',
        relativePath: '_attachments/image.webp',
        name: 'image.webp',
        mime: 'image/webp',
      });
    }

    if (url.startsWith('/api/file?path=notes%2FQuick%20Notes%2F') && method === 'GET') {
      return jsonResponse({ content: '---\ntitle: "Quick"\ntags: []\n---\n' });
    }

    if (url.startsWith('/api/file?path=notes%2FQuick%20Notes%2F') && method === 'POST') {
      return jsonResponse({ message: 'Saved' });
    }

    if (url === '/api/git/sync' && method === 'POST') {
      return jsonResponse({ message: 'Synced', conflicts: false });
    }

    if (url === '/api/git/status') {
      return jsonResponse({ initialized: true });
    }

    if (url === '/api/file/rename?path=notes%2FWork%2FAlpha.md' && method === 'POST') {
      const body = JSON.parse(init.body);
      alphaName = body.new_name;
      alphaPath = `notes/Work/${alphaName}`;
      return jsonResponse({ path: alphaPath, name: alphaName });
    }

    if (url === '/api/file/move?source=notes%2FWork%2FAlpha.md&target=notes' && method === 'POST') {
      alphaPath = 'notes/Alpha.md';
      return jsonResponse({ message: 'Moved' });
    }

    if (url === '/api/file?path=notes%2FWork%2FAlpha.md' && method === 'DELETE') {
      deletedAlpha = true;
      return jsonResponse({ message: 'Deleted' });
    }

    return jsonResponse({}, false);
  });
}

beforeEach(() => {
  localStorage.clear();
  locale.set('en');
  globalThis.confirm = vi.fn(() => true);
  editorState.set({ path: null, dirty: false, saving: false });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: undefined,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

test('Sidebar загружает дерево и открывает заметку из дерева', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const navigateHandler = vi.fn();
  render(Sidebar, { events: { navigate: navigateHandler } });
  await treeLoaded();

  await waitFor(() => expect(screen.getByText(uiText.sidebar.knowledgeTree)).toBeTruthy());
  expect(screen.getByText(uiText.sidebar.knowledgeTree)).toBeTruthy();
  expect(screen.getByText((_, node) => node?.textContent === uiText.sidebar.notes(1))).toBeTruthy();
  expect(screen.queryByText(uiText.sidebar.recentThoughts)).toBeNull();
  expect(screen.queryByText('Alpha')).toBeNull();

  await fireEvent.click(screen.getByText('Work'));
  const noteButton = await waitFor(() => screen.getByText('Alpha').closest('button'));
  await fireEvent.click(noteButton);

  expect(navigateHandler).toHaveBeenCalled();
  expect(navigateHandler.mock.calls[0][0].detail).toEqual({
    path: 'notes/Work/Alpha.md',
    name: 'Alpha.md',
    isDir: false,
  });
});

test('Sidebar диспатчит openCreateNote при клике на тихий значок New note', async () => {
  const handler = vi.fn();
  render(Sidebar, { events: { openCreateNote: handler } });
  await treeLoaded();

  await waitFor(() => expect(screen.getByText(uiText.sidebar.knowledgeTree)).toBeTruthy());
  await fireEvent.click(screen.getByTestId('tree-new-note'));
  expect(handler).toHaveBeenCalled();
});

test('Sidebar передает выбранную вложенную папку при создании заметки из context menu', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const handler = vi.fn();
  render(Sidebar, { events: { openCreateNote: handler } });
  await treeLoaded();

  await fireEvent.click(screen.getByText('Work'));
  const nestedButton = await waitFor(() => screen.getByText('Nested').closest('button'));
  await fireEvent.contextMenu(nestedButton);
  await fireEvent.click(screen.getByText(uiText.sidebar.context.newNote));

  expect(handler).toHaveBeenCalledWith(expect.objectContaining({
    detail: { category: 'Work/Nested' },
  }));
});

test('Sidebar закрепляет заметку в Pinned через контекстное меню', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const navigateHandler = vi.fn();
  render(Sidebar, { events: { navigate: navigateHandler } });
  await treeLoaded();

  await fireEvent.click(screen.getByText('Work'));
  await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
  await fireEvent.contextMenu(screen.getByText('Alpha').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.pin));

  expect(screen.getByText(uiText.sidebar.pinned)).toBeTruthy();
  // Пишется в заметку, а не в браузер: иначе закрепление не переедет на другое
  // устройство и не попадёт в git.
  const pinCall = fetchMock.mock.calls.find(([url, init]) => (
    typeof url === 'string'
      && url.startsWith('/api/file/metadata')
      && (init?.method || 'GET') === 'PUT'
      && String(init?.body || '').includes('"pinned":true')
  ));
  expect(pinCall).toBeTruthy();
  expect(decodeURIComponent(pinCall[0].split('path=')[1])).toContain('Alpha.md');
  expect(localStorage.getItem('pinnedNotes')).toBeNull();

  const pinnedButton = screen.getAllByText('Alpha')[0].closest('button');
  await fireEvent.click(pinnedButton);
  expect(navigateHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: { path: 'notes/Work/Alpha.md', name: 'Alpha', isDir: false },
  }));

  await fireEvent.contextMenu(screen.getAllByText('Alpha').at(-1).closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.unpin));
  expect(screen.queryByText(uiText.sidebar.pinned)).toBeNull();
  const unpinCall = fetchMock.mock.calls.find(([url, init]) => (
    typeof url === 'string'
      && url.startsWith('/api/file/metadata')
      && String(init?.body || '').includes('"pinned":false')
  ));
  expect(unpinCall).toBeTruthy();
});

test('Sidebar добавляет заметку в избранное через контекстное меню и убирает оттуда', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar);
  await treeLoaded();
  await fireEvent.click(screen.getByText('Work'));
  await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());

  await fireEvent.contextMenu(screen.getByText('Alpha').closest('button'));
  const add = await screen.findByTestId('context-favorite');
  await waitFor(() => expect(add.textContent.trim()).toBe(uiText.editor.favoriteAdd));
  await fireEvent.click(add);

  // The mark is the note's own property, so it travels with the file, exactly like a pin.
  const addCall = fetchMock.mock.calls.find(([url, init]) => (
    typeof url === 'string'
      && url.startsWith('/api/file/property')
      && (init?.method || 'GET') === 'PUT'
      && String(init?.body || '').includes('"value":true')
  ));
  expect(addCall).toBeTruthy();
  expect(decodeURIComponent(addCall[0].split('path=')[1])).toContain('Alpha.md');

  // The menu reads the note again when it opens, so a favourite offers to take the mark off.
  await fireEvent.contextMenu(screen.getByText('Alpha').closest('button'));
  await waitFor(() => expect(screen.getByTestId('context-favorite').textContent.trim()).toBe(uiText.editor.favoriteRemove));
  await fireEvent.click(screen.getByTestId('context-favorite'));

  const removeCall = fetchMock.mock.calls.find(([url, init]) => (
    typeof url === 'string'
      && url.startsWith('/api/file/property')
      && String(init?.body || '').includes('"remove":true')
  ));
  expect(removeCall).toBeTruthy();
});

test('Sidebar не предлагает папки в иконках заметки, а папке предлагает', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar);
  await treeLoaded();
  await fireEvent.click(screen.getByText('Work'));
  await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());

  await fireEvent.contextMenu(screen.getByText('Alpha').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.editIcon));
  let dialog = await screen.findByRole('dialog');
  expect(within(dialog).queryByRole('button', { name: 'folder' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'folder open' })).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'file text' })).toBeTruthy();
  await fireEvent.click(within(dialog).getByText(uiText.sidebar.modals.cancel));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  // A folder keeps the folder glyphs: they say what the row is.
  await fireEvent.contextMenu(screen.getByText('Work').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.editIcon));
  dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('button', { name: 'folder' })).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'folder open' })).toBeTruthy();
});

test('Sidebar создаёт quick note из буфера обмена в Quick Notes', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 5, 2, 19, 36, 39));
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      readText: vi.fn(async () => 'Captured from clipboard'),
    },
  });

  const savedHandler = vi.fn();
  const { component } = render(Sidebar, { events: { quickNoteSaved: savedHandler } });
  await treeLoaded();

  await component.createQuickNoteFromClipboard();
  vi.useRealTimers();

  const createCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/notes/create' && init.method === 'POST');
  expect(JSON.parse(createCall[1].body)).toEqual({
    title: '2026-06-02 19-36-39',
    category: 'Quick Notes',
    tags: [],
    content: 'Captured from clipboard',
  });
  await waitFor(() => expect(savedHandler).toHaveBeenCalled());
  expect(savedHandler.mock.calls.at(-1)[0].detail).toEqual({
    path: 'notes/Quick Notes/2026-06-02 19-36-39.md',
    name: '2026-06-02 19-36-39',
    isDir: false,
  });
});

test('Sidebar создаёт quick note из изображения в буфере обмена', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 5, 2, 19, 36, 39));
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      read: vi.fn(async () => [{
        types: ['image/png'],
        getType: vi.fn(async () => new Blob(['image'], { type: 'image/png' })),
      }]),
      readText: vi.fn(async () => ''),
    },
  });

  const savedHandler = vi.fn();
  const { component } = render(Sidebar, { events: { quickNoteSaved: savedHandler } });
  await treeLoaded();

  await component.createQuickNoteFromClipboard();
  vi.useRealTimers();

  const createCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/notes/create' && init.method === 'POST');
  expect(JSON.parse(createCall[1].body)).toEqual({
    title: '2026-06-02 19-36-39',
    category: 'Quick Notes',
    tags: [],
    content: '',
  });
  expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/attachments?notePath=notes%2FQuick%20Notes%2F2026-06-02%2019-36-39.md'))).toBe(true);

  const saveCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/file?path=notes%2FQuick%20Notes%2F2026-06-02%2019-36-39.md' && init?.method === 'POST');
  expect(JSON.parse(saveCall[1].body).content).toContain('![image](_attachments/image.webp)');
  await waitFor(() => expect(savedHandler).toHaveBeenCalled());
});

test('Sidebar создаёт quick note из base64 image data URL в тексте буфера обмена', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 5, 2, 19, 36, 39));
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      readText: vi.fn(async () => 'data:image/png;base64,aW1hZ2U='),
    },
  });

  const savedHandler = vi.fn();
  const { component } = render(Sidebar, { events: { quickNoteSaved: savedHandler } });
  await treeLoaded();

  await component.createQuickNoteFromClipboard();
  vi.useRealTimers();

  const createCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/notes/create' && init.method === 'POST');
  expect(JSON.parse(createCall[1].body)).toEqual({
    title: '2026-06-02 19-36-39',
    category: 'Quick Notes',
    tags: [],
    content: '',
  });
  expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/attachments?notePath=notes%2FQuick%20Notes%2F2026-06-02%2019-36-39.md'))).toBe(true);

  const saveCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/file?path=notes%2FQuick%20Notes%2F2026-06-02%2019-36-39.md' && init?.method === 'POST');
  expect(JSON.parse(saveCall[1].body).content).toContain('![image](_attachments/image.webp)');
  await waitFor(() => expect(savedHandler).toHaveBeenCalled());
});

test('Sidebar показывает подсказку, если quick note нельзя создать из пустого буфера', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      readText: vi.fn(async () => '   '),
    },
  });

  const issueHandler = vi.fn();
  const { component } = render(Sidebar, { events: { quickNoteIssue: issueHandler } });
  await treeLoaded();

  await component.createQuickNoteFromClipboard();

  expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/notes/create' && init?.method === 'POST')).toBe(false);
  await waitFor(() => expect(issueHandler).toHaveBeenCalled());
  expect(issueHandler.mock.calls.at(-1)[0].detail).toBe(uiText.sidebar.modals.quickNoteClipboardEmptyHint);
});

test('Sidebar mobile sheet не показывает крупный quick switcher CTA', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar);

  expect(screen.queryByText(uiText.commandPalette.quickSwitcher)).toBeNull();
});

test('Sidebar не дублирует quick note action из navbar', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();

  expect(screen.queryByRole('button', { name: uiText.sidebar.quickNoteFromClipboard })).toBeNull();
});

test('Sidebar после sync заново загружает дерево и директории', async () => {
  vi.useRealTimers();
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar, { gitConfigured: true });
  await treeLoaded();
  await tick();

  await waitFor(() => expect(screen.getByText((_, node) => node?.textContent === uiText.sidebar.notes(1))).toBeTruthy());
  const treeCallsBeforeSync = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/tree/children')).length;

  const syncButton = await waitFor(() => screen.getByRole('button', { name: uiText.sidebar.syncWithGit }));
  await fireEvent.click(syncButton);

  await waitFor(() => expect(screen.getByText((_, node) => node?.textContent === uiText.sidebar.notes(2))).toBeTruthy());

  const treeCallsAfterSync = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/tree/children')).length;

  expect(fetchMock).toHaveBeenCalledWith('/api/git/sync', expect.objectContaining({ method: 'POST' }));
  expect(treeCallsAfterSync).toBeGreaterThan(treeCallsBeforeSync);
});

test('Sidebar блокирует sync при несохранённой текущей заметке', async () => {
  vi.useRealTimers();
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  editorState.set({ path: 'notes/Work/Alpha.md', dirty: true, saving: false });

  const { component } = render(Sidebar, { gitConfigured: true });
  await treeLoaded();
  await tick();

  const syncButton = await waitFor(() => screen.getByRole('button', { name: uiText.sidebar.saveBeforeSync }));
  expect(syncButton.disabled).toBe(true);
  await fireEvent.click(syncButton);

  expect(fetchMock).not.toHaveBeenCalledWith('/api/git/sync', expect.objectContaining({ method: 'POST' }));
});

test('Sidebar после rename открытой заметки навигирует на новый путь', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const navigateHandler = vi.fn();
  const { component } = render(Sidebar, { events: { navigate: navigateHandler } });
  await treeLoaded();
  component.setSelected('notes/Work/Alpha.md');

  await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
  await fireEvent.contextMenu(screen.getByText('Alpha').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.rename));
  await fireEvent.input(screen.getByLabelText(uiText.sidebar.modals.newName), { target: { value: 'Alpha Renamed.md' } });
  await fireEvent.click(screen.getByRole('button', { name: uiText.sidebar.modals.rename }));

  await waitFor(() => expect(navigateHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: { path: 'notes/Work/Alpha Renamed.md', name: 'Alpha Renamed.md', isDir: false },
  })));
  await waitFor(() => expect(screen.queryByLabelText(uiText.sidebar.modals.newName)).toBeNull());
});

test('Sidebar после удаления открытой заметки сбрасывает активный файл', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const deletedHandler = vi.fn();
  const { component } = render(Sidebar, { events: { fileDeleted: deletedHandler } });
  await treeLoaded();
  component.setSelected('notes/Work/Alpha.md');

  await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
  await fireEvent.contextMenu(screen.getByText('Alpha').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.delete));

  // One note goes to the trash without a question; the notice offers to undo it.
  await waitFor(() => expect(deletedHandler).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledWith('/api/file?path=notes%2FWork%2FAlpha.md', expect.objectContaining({ method: 'DELETE' }));
  expect(screen.queryByRole('button', { name: uiText.modal.confirm })).toBeNull();
  await waitFor(() => expect(get(trashedNotice)?.notes[0].path).toBe('notes/Work/Alpha.md'));
  trashedNotice.set(null);
});

test('Sidebar после перемещения заметки открывает ее и выделяет новый путь', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const navigateHandler = vi.fn();
  render(Sidebar, { events: { navigate: navigateHandler } });
  await treeLoaded();

  await fireEvent.click(screen.getByText('Work').closest('button'));
  const alphaButton = await waitFor(() => screen.getByText('Alpha').closest('button'));
  const rootDrop = screen.getByTestId('tree-drop-zone');
  const dataTransfer = {
    getData: vi.fn(() => 'notes/Work/Alpha.md'),
    setData: vi.fn(),
    effectAllowed: '',
    dropEffect: '',
  };

  await fireEvent.dragStart(alphaButton, { dataTransfer });
  await fireEvent.dragOver(rootDrop, { dataTransfer });
  await fireEvent.drop(rootDrop, { dataTransfer });

  await waitFor(() => expect(navigateHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: { path: 'notes/Alpha.md', name: 'Alpha.md', isDir: false },
  })));
  // The selected row is marked for assistive tech and set in bold; DESIGN.md forbids a fill or bar.
  await waitFor(() => expect(screen.getByText('Alpha').closest('button').getAttribute('aria-current')).toBe('page'));
});

test('Sidebar newest selection intent during a move refresh suppresses stale move navigation', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children')) {
      const parentPath = new URL(url, 'http://localhost').searchParams.get('path') || 'notes';
      if (parentPath === 'notes') {
        rootCalls += 1;
        if (rootCalls === 2) await rootGate;
      }
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const navigateHandler = vi.fn();
  render(Sidebar, { events: { navigate: navigateHandler } });
  await treeLoaded();
  await fireEvent.click(screen.getByText('Work').closest('button'));
  const alpha = await screen.findByText('Alpha');
  const dataTransfer = {
    getData: vi.fn(() => 'notes/Work/Alpha.md'),
    setData: vi.fn(),
    effectAllowed: '',
    dropEffect: '',
  };

  await fireEvent.dragStart(alpha.closest('button'), { dataTransfer });
  await fireEvent.dragOver(screen.getByTestId('tree-drop-zone'), { dataTransfer });
  await fireEvent.drop(screen.getByTestId('tree-drop-zone'), { dataTransfer });
  await waitFor(() => expect(rootCalls).toBe(2));

  // The old row is still usable while the move draft is in flight. This click is the newer intent and already
  // owns the one navigation; the older move must not navigate again when its request settles.
  await fireEvent.click(screen.getByText('Alpha').closest('button'));
  expect(navigateHandler).toHaveBeenCalledTimes(1);
  expect(navigateHandler.mock.calls[0][0].detail.path).toBe('notes/Work/Alpha.md');
  releaseRoot();

  await waitFor(() => expect(rootCalls).toBeGreaterThan(2));
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(navigateHandler).toHaveBeenCalledTimes(1);
});

test('Sidebar при открытии заметки не пересоздаёт дерево', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const navigateHandler = vi.fn();
  render(Sidebar, { events: { navigate: navigateHandler } });
  await treeLoaded();

  // Lazy-loading заменяет ветку данными, но не пересоздаёт строку папки: иначе второй Enter теряет фокус.
  const workRow = screen.getByText('Work').closest('button');
  await fireEvent.click(workRow);
  const alpha = await waitFor(() => screen.getByText('Alpha').closest('button'));
  expect(screen.getByText('Work').closest('button')).toBe(workRow);
  expect(workRow.getAttribute('aria-expanded')).toBe('true');
  await fireEvent.click(alpha);
  await flushPromises();

  // Открытие заметки не меняет дерево и не пересоздаёт уже загруженные строки.
  const rowBefore = screen.getByText('Alpha').closest('button');
  const nestedBefore = screen.getByText('Nested');
  navigateHandler.mockClear();

  await fireEvent.click(rowBefore);
  await flushPromises();

  expect(screen.getByText('Alpha').closest('button')).toBe(rowBefore);
  expect(screen.getByText('Nested')).toBe(nestedBefore);
});

test('Sidebar refresh keeps expanded children visible while their fresh page is in flight', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let folderCalls = 0;
  let releaseRoot;
  let releaseFolder;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const folderGate = new Promise((resolve) => { releaseFolder = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children')) {
      const parentPath = new URL(url, 'http://localhost').searchParams.get('path') || 'notes';
      if (parentPath === 'notes') {
        rootCalls += 1;
        if (rootCalls === 2) await rootGate;
      }
      if (parentPath === 'notes/Work') {
        folderCalls += 1;
        if (folderCalls === 2) await folderGate;
      }
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();
  const work = await screen.findByText('Work');
  await fireEvent.click(work.closest('button'));
  expect(await screen.findByText('Alpha')).toBeTruthy();

  const workRow = work.closest('button');
  const alphaRow = screen.getByText('Alpha').closest('button');
  const refresh = component.loadTree();
  await waitFor(() => expect(rootCalls).toBe(2));
  releaseRoot();
  await waitFor(() => expect(folderCalls).toBe(2));
  try {
    // The old rows remain usable while the replacement page is in flight.
    expect(screen.getByText('Alpha')).toBeTruthy();
  } finally {
    releaseFolder();
  }

  // Keeping the old rows must not turn the refresh into a stale-only cache.
  await refresh;
  expect(await screen.findByText('Inbox')).toBeTruthy();
  expect(screen.getByText('Work').closest('button')).toBe(workRow);
  expect(screen.getByText('Alpha').closest('button')).toBe(alphaRow);
});

test('Sidebar a nested refresh failure commits neither the fresh root nor a partial folder', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let folderCalls = 0;
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children')) {
      const parentPath = new URL(url, 'http://localhost').searchParams.get('path') || 'notes';
      if (parentPath === 'notes') {
        rootCalls += 1;
        const response = await baseFetch(input, init);
        if (rootCalls === 2) {
          const page = await response.json();
          return jsonResponse({
            ...page,
            children: [...page.children, {
              path: 'notes/Fresh.md', name: 'Fresh.md', is_dir: false, children: [], metadata: { title: 'Fresh', tags: [] },
            }],
          });
        }
        return response;
      }
      if (parentPath === 'notes/Work') {
        folderCalls += 1;
        if (folderCalls === 2) {
          return { ok: false, status: 500, json: async () => ({ detail: 'boom', code: 'internal' }) };
        }
      }
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();
  await fireEvent.click(screen.getByText('Work').closest('button'));
  const alpha = await screen.findByText('Alpha');
  const workRow = screen.getByText('Work').closest('button');
  const alphaRow = alpha.closest('button');

  const result = await component.loadTree();

  expect(result.ok).toBe(false);
  expect(screen.queryByText('Fresh')).toBeNull();
  expect(screen.getByText('Alpha').closest('button')).toBe(alphaRow);
  expect(screen.getByText('Work').closest('button')).toBe(workRow);
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('Sidebar overlapping loadTree calls share one queued rerun', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let active = 0;
  let maxActive = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children') && (new URL(url, 'http://localhost').searchParams.get('path') || 'notes') === 'notes') {
      rootCalls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (rootCalls === 2) await rootGate;
      const response = await baseFetch(input, init);
      active -= 1;
      return response;
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();
  const first = component.loadTree();
  await waitFor(() => expect(rootCalls).toBe(2));
  const second = component.loadTree();
  const third = component.loadTree();
  expect(third).toBe(second);
  releaseRoot();
  await Promise.all([first, second, third]);

  expect(rootCalls).toBe(3);
  expect(maxActive).toBe(1);
});

test('Sidebar load more uses the raw next cursor without an offset', async () => {
  const baseFetch = createFetchMock();
  let initialRoot = true;
  const appends = [];
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children')) {
      const requestUrl = new URL(url, 'http://localhost');
      const parentPath = requestUrl.searchParams.get('path') || 'notes';
      const cursor = requestUrl.searchParams.get('cursor');
      if (parentPath === 'notes' && initialRoot && !cursor) {
        initialRoot = false;
        const response = await baseFetch(input, init);
        const page = await response.json();
        return jsonResponse({ ...page, children_has_more: true, children_total: 2, next_cursor: 'cursor-1' });
      }
      if (parentPath === 'notes' && cursor) {
        appends.push(requestUrl);
        const response = await baseFetch(input, init);
        const page = await response.json();
        return jsonResponse({
          ...page,
          children: [{ path: 'notes/RootNote.md', name: 'RootNote.md', is_dir: false, children: [], metadata: { title: 'RootNote', tags: [] } }],
          children_has_more: false,
          children_total: 2,
          next_cursor: null,
          total_notes: 2,
          pinned: [],
        });
      }
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar);
  await treeLoaded();
  const more = await waitFor(() => screen.getByTestId('tree-root-more'));
  await fireEvent.click(more);
  await waitFor(() => expect(screen.getByText('RootNote')).toBeTruthy());

  expect(appends).toHaveLength(1);
  expect(appends[0].searchParams.get('cursor')).toBe('cursor-1');
  expect(appends[0].searchParams.get('offset')).toBeNull();
});

test('Sidebar setSelected pages a root target beyond the first page into view', async () => {
  const baseFetch = createFetchMock();
  const requests = [];
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children')) {
      const requestUrl = new URL(url, 'http://localhost');
      if ((requestUrl.searchParams.get('path') || 'notes') === 'notes') {
        requests.push(requestUrl);
        const response = await baseFetch(input, init);
        const page = await response.json();
        if (requests.length === 1) {
          return jsonResponse({
            ...page,
            children: [{ path: 'notes/First.md', name: 'First.md', is_dir: false, children: [], metadata: { title: 'First', tags: [] } }],
            children_has_more: true,
            children_total: 2,
            next_cursor: 'target-cursor',
            pinned: [],
          });
        }
        return jsonResponse({
          ...page,
          children: [{ path: 'notes/Target.md', name: 'Target.md', is_dir: false, children: [], metadata: { title: 'Target', tags: [] } }],
          children_has_more: false,
          children_total: 2,
          next_cursor: null,
          pinned: [],
        });
      }
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();
  expect(screen.getByTestId('tree-root-more')).toBeTruthy();
  const selected = await component.setSelected('notes/Target.md');
  expect(selected).toBe(true);

  expect(requests).toHaveLength(2);
  expect(requests[1].searchParams.get('cursor')).toBe('target-cursor');
  expect(requests[1].searchParams.get('offset')).toBeNull();
  expect(screen.getByText('Target').closest('button').getAttribute('aria-current')).toBe('page');
});

test('Sidebar destruction cancels the draft before another nested page', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let folderCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children')) {
      const parentPath = new URL(url, 'http://localhost').searchParams.get('path') || 'notes';
      if (parentPath === 'notes') {
        rootCalls += 1;
        if (rootCalls === 2) await rootGate;
      }
      if (parentPath === 'notes/Work') folderCalls += 1;
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component, unmount } = render(Sidebar);
  await treeLoaded();
  await fireEvent.click(screen.getByText('Work').closest('button'));
  await screen.findByText('Alpha');
  expect(folderCalls).toBe(1);

  const refresh = component.loadTree();
  await waitFor(() => expect(rootCalls).toBe(2));
  unmount();
  releaseRoot();
  const result = await refresh;

  expect(result.cancelled).toBe(true);
  expect(folderCalls).toBe(1);
});

test('Sidebar называет упавшую фоновую синхронизацию', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar, {
    autoPullState: { conflicts: false, received: 0, error: { reason: 'token-rejected', detail: 'GitHub did not accept the token' } },
  });
  await treeLoaded();

  const row = await screen.findByRole('button', { name: uiText.sidebar.syncFailed });
  expect(row).toBeTruthy();
  // The reason waits in the tooltip: the row itself stays short.
  await fireEvent.mouseEnter(row);
  await waitFor(() => expect(screen.getByText(uiText.settings.gitReasons['token-rejected'])).toBeTruthy());
});

test('Sidebar refresh commit clears multi-select when it applies the selection intent', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children') && (new URL(url, 'http://localhost').searchParams.get('path') || 'notes') === 'notes') {
      rootCalls += 1;
      if (rootCalls === 2) await rootGate;
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();
  await fireEvent.click(screen.getByText('Work').closest('button'));
  const alpha = await screen.findByText('Alpha');
  await fireEvent.click(alpha.closest('button'), { ctrlKey: true });
  const selectedText = () => screen.queryByText((_, node) => node?.textContent === uiText.sidebar.selectedNotes(1));
  await waitFor(() => expect(selectedText()).toBeTruthy());

  const refresh = component.loadTree();
  await waitFor(() => expect(rootCalls).toBe(2));
  const selection = component.setSelected('notes/Work/Alpha.md');
  releaseRoot();
  await Promise.all([refresh, selection]);

  expect(selectedText()).toBeNull();
});

test('Sidebar a pin changed during the build wins over the older root list', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children') && (new URL(url, 'http://localhost').searchParams.get('path') || 'notes') === 'notes') {
      rootCalls += 1;
      if (rootCalls === 2) await rootGate;
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  markPinned('notes/Work/Alpha.md', false, 'Alpha');

  const { component } = render(Sidebar);
  await treeLoaded();
  const refresh = component.loadTree();
  await waitFor(() => expect(rootCalls).toBe(2));
  markPinned('notes/Work/Alpha.md', true, 'Alpha');
  releaseRoot();

  try {
    await refresh;
    expect(screen.getByText(uiText.sidebar.pinned)).toBeTruthy();
    expect(screen.getByText('Alpha')).toBeTruthy();
  } finally {
    markPinned('notes/Work/Alpha.md', false, 'Alpha');
  }
});

test('Sidebar expand during a refresh starts loading only after the fresh root commits', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let folderCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const events = [];
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree/children')) {
      const parentPath = new URL(url, 'http://localhost').searchParams.get('path') || 'notes';
      if (parentPath === 'notes') {
        rootCalls += 1;
        if (rootCalls === 2) await rootGate;
        const response = await baseFetch(input, init);
        if (rootCalls === 2) events.push('root-response');
        return response;
      }
      if (parentPath === 'notes/Work') {
        folderCalls += 1;
        events.push('folder-request');
      }
    }
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();
  const refresh = component.loadTree();
  await waitFor(() => expect(rootCalls).toBe(2));
  await fireEvent.click(screen.getByText('Work').closest('button'));
  expect(folderCalls).toBe(0);
  releaseRoot();

  await refresh;
  expect(await screen.findByText('Alpha')).toBeTruthy();
  expect(await screen.findByText('Inbox')).toBeTruthy();
  expect(folderCalls).toBe(1);
  expect(events).toEqual(['root-response', 'folder-request']);
  expect(screen.getByText('Work').closest('button').getAttribute('aria-expanded')).toBe('true');
});

test('Sidebar a deleted selection stays cleared when the same path reappears', async () => {
  const external = { deletedAlpha: false };
  const fetchMock = createFetchMock(external);
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar);
  await treeLoaded();
  await fireEvent.click(screen.getByText('Work').closest('button'));
  const treeZone = () => within(screen.getByTestId('tree-drop-zone'));
  await treeZone().findByText('Alpha');
  await component.setSelected('notes/Work/Alpha.md');
  await waitFor(() => expect(treeZone().getByText('Alpha').closest('button').getAttribute('aria-current')).toBe('page'));

  external.deletedAlpha = true;
  await component.loadTree();
  await waitFor(() => expect(treeZone().queryByText('Alpha')).toBeNull());

  external.deletedAlpha = false;
  await component.loadTree();
  const recreated = await treeZone().findByText('Alpha');
  expect(recreated.closest('button').getAttribute('aria-current')).not.toBe('page');
});

test('Sidebar an older tags answer cannot overwrite the newest tags state', async () => {
  const baseFetch = createFetchMock();
  const tagRequests = [];
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === '/api/tags') return new Promise((resolve) => tagRequests.push(resolve));
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar, { mobile: true });
  await treeLoaded();
  await waitFor(() => expect(tagRequests).toHaveLength(2));
  tagRequests[1](jsonResponse(['new']));
  await flushPromises();
  tagRequests[0](jsonResponse([]));
  await flushPromises();

  await fireEvent.click(screen.getByTestId('open-more'));
  expect(screen.getByTestId('open-tags')).toBeTruthy();
});

test('Sidebar an older property-presence answer cannot resurrect a hidden section', async () => {
  const baseFetch = createFetchMock();
  const propertyRequests = [];
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/notes/table')) return new Promise((resolve) => propertyRequests.push(resolve));
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar, { mobile: true });
  await waitFor(() => expect(propertyRequests).toHaveLength(1));
  const refresh = component.loadTree();
  await waitFor(() => expect(propertyRequests).toHaveLength(2));
  await refresh;
  propertyRequests[1](jsonResponse({ keys: [] }));
  await flushPromises();
  propertyRequests[0](jsonResponse({ keys: ['stale'] }));
  await flushPromises();

  await fireEvent.click(screen.getByTestId('open-more'));
  expect(screen.queryByTestId('open-properties')).toBeNull();
});

test('Sidebar не держит справку внизу: она живёт последним разделом в настройках', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar);
  await treeLoaded();

  expect(screen.queryByTestId('open-help')).toBeNull();
  expect(screen.getByRole('button', { name: uiText.sidebar.settings })).toBeTruthy();
  expect(screen.queryByTestId('sidebar-empty-hint')).toBeNull();
});

test('Sidebar показывает подсказку и кнопку создания первой заметки при пустом дереве', async () => {
  const emptyTree = {
    path: 'notes',
    name: 'notes',
    is_dir: true,
    children: [],
    children_loaded: true,
    children_loading: false,
    children_has_more: false,
    children_total: 0,
    total_notes: 0,
    pinned: [],
  };
  const fetchMock = vi.fn(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/tree')) return jsonResponse(emptyTree);
    if (url === '/api/directories') return jsonResponse([]);
    if (url === '/api/tags') return jsonResponse([]);
    if (url === '/api/saved-searches') return jsonResponse([]);
    if (url.startsWith('/api/notes/table')) return jsonResponse({ keys: [] });
    return jsonResponse({});
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const onCreateNote = vi.fn();
  render(Sidebar, { events: { openCreateNote: onCreateNote } });

  await waitFor(() => expect(screen.getByTestId('sidebar-empty-hint')).toBeTruthy());
  expect(screen.getByText(uiText.sidebar.emptyTitle)).toBeTruthy();
  expect(screen.getByText(uiText.sidebar.emptyHint)).toBeTruthy();

  await fireEvent.click(screen.getByTestId('sidebar-empty-create'));
  expect(onCreateNote).toHaveBeenCalledTimes(1);
});
