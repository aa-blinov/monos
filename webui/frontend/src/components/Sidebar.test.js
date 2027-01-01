import { get } from 'svelte/store';
import { trashedNotice } from '../lib/trash-undo.js';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, test, expect, vi } from 'vitest';
import Sidebar from './Sidebar.svelte';
import { locale, uiText } from '../lib/strings.js';
import { editorState } from '../stores.js';
import { markPinned } from '../lib/sidebar-pinned.js';

const ALPHA_ID = '11111111-1111-4111-8111-111111111111';
const INBOX_ID = '22222222-2222-4222-8222-222222222222';
const QUICK_ID = '33333333-3333-4333-8333-333333333333';
const FRESH_ID = '44444444-4444-4444-8444-444444444444';
const ROOT_NOTE_ID = '55555555-5555-4555-8555-555555555555';
const TARGET_ID = '66666666-6666-4666-8666-666666666666';
const FIRST_ID = '77777777-7777-4777-8777-777777777777';

async function flushPromises() { await tick(); await tick(); }

// The sidebar loads the tree when it mounts; a test acts only after that load has landed.
async function treeLoaded() {
  await waitFor(() => expect(globalThis.fetch.mock.calls.some(([url]) => String(url).startsWith('/api/cloud/tree'))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await tick();
}

function jsonResponse(data, ok = true, status = ok ? 200 : 404) {
  return {
    ok,
    status,
    async json() { return data; },
    async text() { return JSON.stringify(data); },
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
            id: ALPHA_ID,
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
      if (!current.is_dir && current.metadata?.pinned) {
        page.pinned.push({ id: current.id, path: current.path, name: current.metadata.title || current.name });
      }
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
  let alphaPinned = false;
  let deletedAlpha = false;
  let alphaFavorite = false;

  function buildTree() {
    const tree = createTree();
    if (alphaPath === 'notes/Alpha.md') {
      tree.children[0].children = tree.children[0].children.slice(1);
      tree.children.push({
        id: ALPHA_ID,
        path: alphaPath,
        name: alphaName,
        is_dir: false,
        children: [],
        metadata: { title: 'Alpha Note', category: '', tags: ['alpha'], pinned: alphaPinned },
      });
    } else {
      const node = tree.children[0].children[0];
      node.path = alphaPath;
      node.name = alphaName;
      node.metadata = { ...node.metadata, pinned: alphaPinned };
    }
    if (external?.deletedAlpha ?? deletedAlpha) tree.children[0].children = [];
    if (treeVersion > 0) {
      tree.children[0].children.push({
        id: INBOX_ID,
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

    if (url === `/api/cloud/notes/${ALPHA_ID}/metadata` && method === 'PUT') {
      const body = JSON.parse(init.body || '{}');
      alphaPinned = Boolean(body.pinned);
      const node = treeNoteByPath(createTree(), alphaPath);
      if (node) node.pinned = alphaPinned;
      return jsonResponse({});
    }

    if (url === `/api/cloud/notes/${ALPHA_ID}` && method === 'GET') {
      return jsonResponse({
        note: {
          id: ALPHA_ID,
          path: alphaPath.replace(/^notes\//, ''),
          name: alphaName.replace(/\.md$/, ''),
          version: 'v1',
          content: 'Alpha body',
          properties: alphaFavorite ? [{ key: 'monos-favorite', type: 'checkbox', value: true }] : [],
        },
      });
    }

    if (url === `/api/cloud/notes/${ALPHA_ID}/property` && method === 'PUT') {
      const body = JSON.parse(init.body || '{}');
      alphaFavorite = body.remove ? false : body.value === true;
      return jsonResponse({ message: 'Saved' });
    }

    if (url.startsWith('/api/cloud/tree/children')) {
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

    if (url.startsWith('/api/cloud/notes?limit=5')) {
      return jsonResponse({
        notes: [{ id: ALPHA_ID, path: 'Work/Alpha.md', name: 'Alpha Note' }],
      });
    }

    if (url === '/api/cloud/tags') {
      return jsonResponse(['alpha', 'beta']);
    }

    if (url === '/api/cloud/directories') {
      return jsonResponse(['', 'Work', 'Work/Nested']);
    }

    if (url === '/api/cloud/notes/table') {
      return jsonResponse({ keys: [] });
    }

    if (url.startsWith('/api/cloud/notes/table?')) {
      return jsonResponse({ keys: [] });
    }

    if (url === '/api/cloud/saved-searches') {
      return jsonResponse([]);
    }

    if (url === '/api/cloud/shares/folders') return jsonResponse({ incoming: [], outgoing: [] });
    if (url === '/api/cloud/shares/notes') return jsonResponse({ incoming: [], outgoing: [] });
    if (url === '/api/cloud/shares/public-folders') return jsonResponse({ shares: [] });

    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(init.body);
      const portable = body.path || (body.category ? `${body.category}/${body.title}.md` : `${body.title}.md`);
      return jsonResponse({
        note: {
          id: QUICK_ID,
          path: portable,
          name: portable.split('/').pop().replace(/\.md$/, ''),
          version: 'v1',
          content: body.content || '',
        },
      }, true, 201);
    }

    if (url.startsWith(`/api/cloud/attachments?noteId=${QUICK_ID}`) && method === 'POST') {
      return jsonResponse({
        path: 'notes/Quick Notes/_attachments/image.webp',
        relativePath: '_attachments/image.webp',
        name: 'image.webp',
        mime: 'image/webp',
      });
    }

    if (url === `/api/cloud/notes/${QUICK_ID}` && method === 'GET') {
      return jsonResponse({
        note: {
          id: QUICK_ID,
          path: 'Quick Notes/2026-06-02 19-36-39.md',
          name: '2026-06-02 19-36-39',
          version: 'v1',
          content: '---\ntitle: "Quick"\ntags: []\n---\n',
        },
      });
    }

    if (url === `/api/cloud/notes/${QUICK_ID}` && method === 'PUT') {
      return jsonResponse({
        note: {
          id: QUICK_ID,
          path: 'Quick Notes/2026-06-02 19-36-39.md',
          name: '2026-06-02 19-36-39',
          version: 'v2',
          content: JSON.parse(init.body).content,
        },
      });
    }

    if (url === `/api/cloud/notes/${ALPHA_ID}/rename` && method === 'POST') {
      const body = JSON.parse(init.body);
      alphaName = body.newName;
      alphaPath = `notes/Work/${alphaName}`;
      return jsonResponse({
        note: { id: ALPHA_ID, path: `Work/${alphaName}`, name: alphaName.replace(/\.md$/, ''), version: 'v2' },
        updatedLinks: 0,
      });
    }

    if (url === `/api/cloud/notes/${ALPHA_ID}/move` && method === 'POST') {
      alphaPath = 'notes/Alpha.md';
      return jsonResponse({
        note: { id: ALPHA_ID, path: 'Alpha.md', name: alphaName.replace(/\.md$/, ''), version: 'v2' },
        updatedLinks: 0,
      });
    }

    if (url === `/api/cloud/notes/${ALPHA_ID}` && method === 'DELETE') {
      deletedAlpha = true;
      return jsonResponse({ deleted: true, id: ALPHA_ID });
    }

    return jsonResponse({}, false);
  });
}

beforeEach(() => {
  localStorage.clear();
  locale.set('en');
  globalThis.confirm = vi.fn(() => true);
  editorState.set({ path: null, dirty: false, saving: false });
  trashedNotice.set(null);
  markPinned('notes/Work/Alpha.md', false, 'Alpha');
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

  await waitFor(() => expect(screen.getByTestId('tree-drop-zone')).toBeTruthy());
  expect(screen.queryByText(uiText.sidebar.recentThoughts)).toBeNull();
  expect(within(screen.getByTestId('tree-drop-zone')).queryByText('Alpha')).toBeNull();

  await fireEvent.click(screen.getByText('Work'));
  const noteButton = await waitFor(() => screen.getByText('Alpha').closest('button'));
  await fireEvent.click(noteButton);

  expect(navigateHandler).toHaveBeenCalled();
  expect(navigateHandler.mock.calls[0][0].detail).toMatchObject({
    path: 'notes/Work/Alpha.md',
    name: 'Alpha.md',
    isDir: false,
  });
});

test('Sidebar диспатчит openCreateNote при клике на тихий значок New note', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  const handler = vi.fn();
  render(Sidebar, { events: { openCreateNote: handler } });
  await treeLoaded();

  await waitFor(() => expect(screen.getByTestId('tree-new-note')).toBeTruthy());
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
  const pinCall = fetchMock.mock.calls.find(([url, init]) => (
    url === `/api/cloud/notes/${ALPHA_ID}/metadata`
      && (init?.method || 'GET') === 'PUT'
      && String(init?.body || '').includes('"pinned":true')
  ));
  expect(pinCall).toBeTruthy();
  expect(localStorage.getItem('pinnedNotes')).toBeNull();

  const pinnedButton = screen.getAllByText('Alpha')[0].closest('button');
  await fireEvent.click(pinnedButton);
  expect(navigateHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.objectContaining({ path: 'notes/Work/Alpha.md', name: 'Alpha', isDir: false }),
  }));

  await fireEvent.contextMenu(screen.getAllByText('Alpha').at(-1).closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.unpin));
  expect(screen.queryByText(uiText.sidebar.pinned)).toBeNull();
  const unpinCall = fetchMock.mock.calls.find(([url, init]) => (
    url === `/api/cloud/notes/${ALPHA_ID}/metadata`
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

  const addCall = fetchMock.mock.calls.find(([url, init]) => (
    url === `/api/cloud/notes/${ALPHA_ID}/property`
      && (init?.method || 'GET') === 'PUT'
      && String(init?.body || '').includes('"value":true')
  ));
  expect(addCall).toBeTruthy();

  await fireEvent.contextMenu(screen.getByText('Alpha').closest('button'));
  await waitFor(() => expect(screen.getByTestId('context-favorite').textContent.trim()).toBe(uiText.editor.favoriteRemove));
  await fireEvent.click(screen.getByTestId('context-favorite'));

  const removeCall = fetchMock.mock.calls.find(([url, init]) => (
    url === `/api/cloud/notes/${ALPHA_ID}/property`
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

  await fireEvent.contextMenu(screen.getByText('Work').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.editIcon));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('button', { name: 'folder' })).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'folder open' })).toBeTruthy();
  await fireEvent.click(within(dialog).getByText(uiText.sidebar.modals.cancel));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('Sidebar сохраняет эмодзи раздела, подставляет текущие значения и сбрасывает иконку и цвет', async () => {
  const baseFetch = createFetchMock();
  const iconPosts = [];
  let folderIcon = 'rocket';
  let folderColor = '#d14b3e';
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = init.method || 'GET';
    if (url === '/api/cloud/folders/icon' && method === 'POST') {
      const body = JSON.parse(init.body || '{}');
      iconPosts.push(body);
      if ('icon' in body) folderIcon = body.icon;
      if ('color' in body) folderColor = body.color;
      return jsonResponse({ path: body.path, icon: folderIcon, color: folderColor });
    }
    const res = await baseFetch(input, init);
    if (url.startsWith('/api/cloud/tree/children')) {
      const requestUrl = new URL(url, 'http://localhost');
      if ((requestUrl.searchParams.get('path') || 'notes') === 'notes') {
        const data = await res.json();
        data.children = data.children.map((child) => (
          child.path === 'notes/Work' ? { ...child, icon: folderIcon, color: folderColor } : child
        ));
        return jsonResponse(data);
      }
    }
    return res;
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar);
  await treeLoaded();

  await fireEvent.contextMenu(screen.getByText('Work').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.editIcon));
  let dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('button', { name: 'rocket' }).getAttribute('aria-pressed')).toBe('true');

  // Clear color first, then pick an emoji
  await fireEvent.click(within(dialog).getByTestId('icon-picker-color-default'));
  await waitFor(() => expect(iconPosts.at(-1)).toEqual({ path: 'notes/Work', color: null }));

  await fireEvent.click(within(dialog).getByTestId('icon-picker-tab-emoji'));
  await fireEvent.click(within(dialog).getByRole('button', { name: '🚀' }));
  await waitFor(() => expect(iconPosts.at(-1)).toEqual({ path: 'notes/Work', icon: '🚀', color: null }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  // Reopen picker: emoji tab should be preselected, reset clears both icon and color
  await fireEvent.contextMenu(screen.getByText('Work').closest('button'));
  await fireEvent.click(screen.getByText(uiText.sidebar.context.editIcon));
  dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByTestId('icon-picker-tab-emoji').getAttribute('aria-selected')).toBe('true');

  await fireEvent.click(within(dialog).getByTestId('icon-picker-reset'));
  await waitFor(() => expect(iconPosts.at(-1)).toEqual({ path: 'notes/Work', icon: null, color: null }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('Sidebar создаёт quick note из буфера обмена в Quick Notes', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 5, 2, 19, 36, 39));
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: vi.fn(async () => 'Captured from clipboard') },
  });

  const savedHandler = vi.fn();
  const { component } = render(Sidebar, { events: { quickNoteSaved: savedHandler } });
  await treeLoaded();

  await component.createQuickNoteFromClipboard();
  vi.useRealTimers();

  const createCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/cloud/notes' && init.method === 'POST');
  expect(JSON.parse(createCall[1].body)).toMatchObject({
    path: 'Quick Notes/2026-06-02 19-36-39.md',
  });
  expect(JSON.parse(createCall[1].body).content).toContain('Captured from clipboard');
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

  expect(fetchMock.mock.calls.some(([url]) => url.startsWith(`/api/cloud/attachments?noteId=${QUICK_ID}`))).toBe(true);
  const saveCall = fetchMock.mock.calls.find(([url, init]) => url === `/api/cloud/notes/${QUICK_ID}` && init?.method === 'PUT');
  expect(JSON.parse(saveCall[1].body).content).toContain('![image](_attachments/image.webp)');
  expect(JSON.parse(saveCall[1].body).baseVersion).toBe('v1');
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
    value: { readText: vi.fn(async () => 'data:image/png;base64,aW1hZ2U=') },
  });

  const savedHandler = vi.fn();
  const { component } = render(Sidebar, { events: { quickNoteSaved: savedHandler } });
  await treeLoaded();

  await component.createQuickNoteFromClipboard();
  vi.useRealTimers();

  expect(fetchMock.mock.calls.some(([url]) => url.startsWith(`/api/cloud/attachments?noteId=${QUICK_ID}`))).toBe(true);
  const saveCall = fetchMock.mock.calls.find(([url, init]) => url === `/api/cloud/notes/${QUICK_ID}` && init?.method === 'PUT');
  expect(JSON.parse(saveCall[1].body).content).toContain('![image](_attachments/image.webp)');
  await waitFor(() => expect(savedHandler).toHaveBeenCalled());
});

test('Sidebar показывает подсказку, если quick note нельзя создать из пустого буфера', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: vi.fn(async () => '   ') },
  });

  const issueHandler = vi.fn();
  const { component } = render(Sidebar, { events: { quickNoteIssue: issueHandler } });
  await treeLoaded();

  await component.createQuickNoteFromClipboard();

  expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/cloud/notes' && init?.method === 'POST')).toBe(false);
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

  render(Sidebar);
  await treeLoaded();
  expect(screen.queryByRole('button', { name: uiText.sidebar.quickNoteFromClipboard })).toBeNull();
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
    detail: expect.objectContaining({ path: 'notes/Work/Alpha Renamed.md', name: 'Alpha Renamed.md', isDir: false }),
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

  await waitFor(() => expect(deletedHandler).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledWith(`/api/cloud/notes/${ALPHA_ID}`, expect.objectContaining({ method: 'DELETE' }));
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
    detail: expect.objectContaining({ path: 'notes/Alpha.md', name: 'Alpha.md', isDir: false }),
  })));
  await waitFor(() => expect(screen.getByText('Alpha').closest('button').getAttribute('aria-current')).toBe('page'));
});

test('Sidebar newest selection intent during a move refresh suppresses stale move navigation', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/cloud/tree/children')) {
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

  const workRow = screen.getByText('Work').closest('button');
  await fireEvent.click(workRow);
  const alpha = await waitFor(() => screen.getByText('Alpha').closest('button'));
  expect(screen.getByText('Work').closest('button')).toBe(workRow);
  expect(workRow.getAttribute('aria-expanded')).toBe('true');
  await fireEvent.click(alpha);
  await flushPromises();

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
    if (url.startsWith('/api/cloud/tree/children')) {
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
    expect(screen.getByText('Alpha')).toBeTruthy();
  } finally {
    releaseFolder();
  }

  await refresh;
  expect(await within(screen.getByTestId('tree-drop-zone')).findByText('Inbox')).toBeTruthy();
  expect(screen.getByText('Work').closest('button')).toBe(workRow);
  expect(screen.getByText('Alpha').closest('button')).toBe(alphaRow);
});

test('Sidebar a nested refresh failure commits neither the fresh root nor a partial folder', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let folderCalls = 0;
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/cloud/tree/children')) {
      const parentPath = new URL(url, 'http://localhost').searchParams.get('path') || 'notes';
      if (parentPath === 'notes') {
        rootCalls += 1;
        const response = await baseFetch(input, init);
        if (rootCalls === 2) {
          const page = await response.json();
          return jsonResponse({
            ...page,
            children: [...page.children, {
              id: FRESH_ID, path: 'notes/Fresh.md', name: 'Fresh.md', is_dir: false, children: [], metadata: { title: 'Fresh', tags: [] },
            }],
          });
        }
        return response;
      }
      if (parentPath === 'notes/Work') {
        folderCalls += 1;
        if (folderCalls === 2) {
          return jsonResponse({ detail: 'boom', code: 'internal' }, false, 500);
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
    if (url.startsWith('/api/cloud/tree/children') && (new URL(url, 'http://localhost').searchParams.get('path') || 'notes') === 'notes') {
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
    if (url.startsWith('/api/cloud/tree/children')) {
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
          children: [{ id: ROOT_NOTE_ID, path: 'notes/RootNote.md', name: 'RootNote.md', is_dir: false, children: [], metadata: { title: 'RootNote', tags: [] } }],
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
    if (url.startsWith('/api/cloud/tree/children')) {
      const requestUrl = new URL(url, 'http://localhost');
      if ((requestUrl.searchParams.get('path') || 'notes') === 'notes') {
        requests.push(requestUrl);
        const response = await baseFetch(input, init);
        const page = await response.json();
        if (requests.length === 1) {
          return jsonResponse({
            ...page,
            children: [{ id: FIRST_ID, path: 'notes/First.md', name: 'First.md', is_dir: false, children: [], metadata: { title: 'First', tags: [] } }],
            children_has_more: true,
            children_total: 2,
            next_cursor: 'target-cursor',
            pinned: [],
          });
        }
        return jsonResponse({
          ...page,
          children: [{ id: TARGET_ID, path: 'notes/Target.md', name: 'Target.md', is_dir: false, children: [], metadata: { title: 'Target', tags: [] } }],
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
    if (url.startsWith('/api/cloud/tree/children')) {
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

test('Sidebar refresh commit clears multi-select when it applies the selection intent', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/cloud/tree/children') && (new URL(url, 'http://localhost').searchParams.get('path') || 'notes') === 'notes') {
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
  await flushPromises();

  const refresh = component.loadTree();
  await waitFor(() => expect(rootCalls).toBe(2));
  const selection = component.setSelected('notes/Work/Alpha.md');
  releaseRoot();
  await Promise.all([refresh, selection]);

  expect(within(screen.getByTestId('tree-drop-zone')).getByText('Alpha').closest('button').getAttribute('aria-current')).toBe('page');
});

test('Sidebar a pin changed during the build wins over the older root list', async () => {
  const baseFetch = createFetchMock();
  let rootCalls = 0;
  let releaseRoot;
  const rootGate = new Promise((resolve) => { releaseRoot = resolve; });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/cloud/tree/children') && (new URL(url, 'http://localhost').searchParams.get('path') || 'notes') === 'notes') {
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
    if (url.startsWith('/api/cloud/tree/children')) {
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
  expect(await within(screen.getByTestId('tree-drop-zone')).findByText('Alpha')).toBeTruthy();
  expect(await within(screen.getByTestId('tree-drop-zone')).findByText('Inbox')).toBeTruthy();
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
    if (url === '/api/cloud/tags') return new Promise((resolve) => tagRequests.push(resolve));
    return baseFetch(input, init);
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Sidebar, { mobile: true });
  await treeLoaded();
  const refresh = component.loadTree();
  await waitFor(() => expect(tagRequests).toHaveLength(2));
  await refresh;
  tagRequests[1](jsonResponse(['new']));
  await flushPromises();
  tagRequests[0](jsonResponse([]));
  await flushPromises();

  await fireEvent.click(screen.getByTestId('cloud-workspace-more'));
  expect(screen.getByTestId('open-tags')).toBeTruthy();
});

test('Sidebar an older property-presence answer cannot resurrect a hidden section', async () => {
  const baseFetch = createFetchMock();
  const propertyRequests = [];
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/cloud/notes/table')) return new Promise((resolve) => propertyRequests.push(resolve));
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

  expect(screen.queryByTestId('open-properties')).toBeNull();
});

test('Sidebar не держит справку внизу: она живёт последним разделом в настройках', async () => {
  const fetchMock = createFetchMock();
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Sidebar, { mobile: true });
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
    if (url.startsWith('/api/cloud/tree')) return jsonResponse(emptyTree);
    if (url === '/api/cloud/directories') return jsonResponse([]);
    if (url === '/api/cloud/tags') return jsonResponse([]);
    if (url === '/api/cloud/saved-searches') return jsonResponse([]);
    if (url.startsWith('/api/cloud/notes/table')) return jsonResponse({ keys: [] });
    if (url === '/api/cloud/shares/folders') return jsonResponse({ incoming: [], outgoing: [] });
    if (url === '/api/cloud/shares/notes') return jsonResponse({ incoming: [], outgoing: [] });
    if (url === '/api/cloud/shares/public-folders') return jsonResponse({ shares: [] });
    return jsonResponse({});
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const onCreateNote = vi.fn();
  render(Sidebar, { events: { openCreateNote: onCreateNote } });

  await waitFor(() => expect(screen.getByTestId('sidebar-empty-hint')).toBeTruthy());
  expect(screen.getByTestId('sidebar-empty-hint').textContent).toContain(uiText.sidebar.emptyTitle);
  expect(screen.queryByTestId('sidebar-empty-create')).toBeNull();

  await fireEvent.click(screen.getByTestId('tree-new-note'));
  expect(onCreateNote).toHaveBeenCalledTimes(1);
});
