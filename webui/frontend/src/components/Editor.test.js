import { get } from 'svelte/store';
import { trashedNotice } from '../lib/trash-undo.js';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { editorAction, outlineHidden, menuState, quietMode } from '../stores.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Editor from './Editor.svelte';
import { locale, uiText } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';

vi.mock('./RichEditor.svelte', async () => ({
  default: (await import('./__mocks__/RichEditorStub.svelte')).default,
}));

function jsonResponse(data, ok = true, status = ok ? 200 : 404) {
  return {
    ok,
    status,
    async json() {
      return data;
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function createDefaultResponses(path, overrides = {}) {
  const encodedPath = encodeURIComponent(path);
  return {
    [`/api/file?path=${encodedPath}`]: jsonResponse({ content: 'Body with [[Alpha]]' }),
    [`/api/file-info?path=${encodedPath}`]: jsonResponse({
      created: '2026-05-07T10:00:00.000Z',
      modified: '2026-05-07T12:00:00.000Z',
      metadata: { title: 'Inbox', tags: ['alpha'] },
    }),
    [`/api/notes/backlinks?path=${encodedPath}`]: jsonResponse([
      { name: 'Beta', path: 'notes/Beta.md', type: 'backlink' },
      { name: 'Gamma', path: 'notes/Gamma.md', type: 'mention' },
    ]),
    ...overrides,
  };
}

function installFetchMock(responses) {
  const fetchMock = vi.fn(async (url, init = {}) => {
    const key = init.method ? `${init.method} ${url}` : url;
    if (key in responses) return responses[key];
    if (url in responses) return responses[url];
    return jsonResponse({ message: `Unhandled request: ${key}` }, false);
  });

  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;
  return fetchMock;
}

beforeEach(() => {
  locale.set('en');
  // «Только текст» is a saved setting now, so one test that turns it on would leave every later test in a note with
  // no footer and no toolbars.
  quietMode.set(false);
  globalThis.alert = vi.fn();
  globalThis.confirm = vi.fn(() => true);
  Object.defineProperty(globalThis.navigator, 'sendBeacon', {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('Editor загружает заметку, показывает теги и связанные заметки', async () => {
  installFetchMock(createDefaultResponses('notes/Work/Alpha.md', {
    '/api/file?path=notes%2FWork%2FAlpha.md': jsonResponse({ content: 'Alpha body' }),
    '/api/file-info?path=notes%2FWork%2FAlpha.md': jsonResponse({
      created: '2026-05-07T10:00:00.000Z',
      modified: '2026-05-07T12:00:00.000Z',
      metadata: { title: 'Alpha Note', tags: ['alpha'] },
    }),
  }));

  const { component } = render(Editor, {
    currentFile: { path: 'notes/Work/Alpha.md', name: 'Alpha.md', isDir: false },
  });
  const fileOpenedHandler = vi.fn();
  const componentNavigateHandler = vi.fn();
  component.$on('fileOpened', fileOpenedHandler);
  component.$on('navigate', componentNavigateHandler);

  await waitFor(() => expect(screen.getByDisplayValue('Alpha Note')).toBeTruthy());
  await waitFor(() => expect(screen.queryByText(uiText.editor.gatheringThoughts)).toBeNull());
  expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body');
  // Теги названы на кнопке нижней панели, связанные заметки — в окошке по её кнопке.
  expect(screen.getByTestId('property-tags-button').getAttribute('aria-label')).toContain('#alpha');
  await fireEvent.click(screen.getByTestId('property-related-button'));
  const related = screen.getByTestId('property-panel');
  expect(within(related).getByText(uiText.editor.localNavigation)).toBeTruthy();
  expect(within(related).getByText('Beta')).toBeTruthy();
  expect(within(related).getByText('Gamma')).toBeTruthy();
  await fireEvent.click(within(related).getByRole('button', { name: /Beta/ }));
  expect(componentNavigateHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: { path: 'notes/Beta.md', name: 'Beta', isDir: false },
  }));
  expect(fileOpenedHandler).toHaveBeenCalledWith(
    expect.objectContaining({ detail: 'notes/Work/Alpha.md' })
  );
});

test('Editor сообщает меню, что показывает: заметка открыта и режим фокуса включён', async () => {
  installFetchMock(createDefaultResponses('notes/Work/Alpha.md', {
    '/api/file?path=notes%2FWork%2FAlpha.md': jsonResponse({ content: 'Alpha body' }),
  }));

  const { component } = render(Editor, {
    currentFile: { path: 'notes/Work/Alpha.md', name: 'Alpha.md', isDir: false },
    editorCommand: null,
  });

  await waitFor(() => expect(get(menuState).hasNote).toBe(true));
  await component.$set({ editorCommand: { kind: 'focus', id: 1 } });
  await waitFor(() => expect(get(menuState).focus).toBe(true));
});

test('Editor показывает breadcrumb без отдельного reveal/tag toolbar', async () => {
  installFetchMock(createDefaultResponses('notes/Work/Alpha.md', {
    '/api/file?path=notes%2FWork%2FAlpha.md': jsonResponse({ content: 'Alpha body' }),
    '/api/file-info?path=notes%2FWork%2FAlpha.md': jsonResponse({
      created: '2026-05-07T10:00:00.000Z',
      modified: '2026-05-07T12:00:00.000Z',
      metadata: { title: 'Alpha Note', tags: ['release'] },
    }),
  }));

  render(Editor, {
    currentFile: { path: 'notes/Work/Alpha.md', name: 'Alpha.md', isDir: false },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha Note')).toBeTruthy());
  // The bottom bar names the folder; the note's own name is the title above and is not repeated in the path.
  const folderButton = screen.getByTestId('property-category-button');
  expect(folderButton.textContent).toContain('Work');
  expect(folderButton.textContent).not.toContain('Alpha');
  expect(folderButton.getAttribute('aria-label')).toContain(`${uiText.editor.propertyCategory}: Work`);
  expect(screen.queryByText(uiText.editorHeader.revealInTree)).toBeNull();
  expect(screen.queryByPlaceholderText(uiText.editorHeader.tagPlaceholder)).toBeNull();
  expect(screen.getByTestId('property-tags-button').getAttribute('aria-label')).toContain('#release');
});

test('Editor выполняет команду вида из нативного меню', async () => {
  installFetchMock(createDefaultResponses('notes/Work/Alpha.md'));
  const { component } = render(Editor, {
    currentFile: { path: 'notes/Work/Alpha.md', name: 'Alpha.md', isDir: false },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Inbox')).toBeTruthy());
  // Меню «Вид» просит заметку сменить вид: режим фокуса и колонка структуры.
  component.$set({ editorCommand: { kind: 'focus', id: 1 } });
  await waitFor(() => expect(screen.getByTestId('exit-focus')).toBeTruthy());
});

test('Editor позволяет перекрасить открытую заметку из нижней палитры', async () => {
  const fetchMock = installFetchMock(createDefaultResponses('notes/Inbox.md', {
    '/api/file-info?path=notes%2FInbox.md': jsonResponse({
      created: '2026-05-07T10:00:00.000Z',
      modified: '2026-05-07T12:00:00.000Z',
      color: '#fabd2f',
      metadata: { title: 'Inbox', tags: [] },
    }),
    'POST /api/directory/icon?path=notes%2FInbox.md': jsonResponse({ message: 'Icon updated' }),
  }));
  const { component } = render(Editor, {
    currentFile: { path: 'notes/Inbox.md', name: 'Inbox.md', isDir: false },
  });
  const colorChangedHandler = vi.fn();
  component.$on('noteColorChanged', colorChangedHandler);

  await waitFor(() => expect(screen.getByDisplayValue('Inbox')).toBeTruthy());
  await waitFor(() => expect(screen.queryByText(uiText.editor.gatheringThoughts)).toBeNull());
  expect(screen.getByTestId('editor-shell').getAttribute('style')).toContain('--note-accent: #fabd2f');
  await fireEvent.click(screen.getByRole('button', { name: uiText.editor.moreActions }));
  await fireEvent.click(screen.getByRole('menuitem', { name: uiText.editor.noteColor }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor('#8ec07c') }));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/directory/icon?path=notes%2FInbox.md', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ color: '#8ec07c' }),
  })));
  expect(colorChangedHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: { path: 'notes/Inbox.md', color: '#8ec07c' },
  }));
  await waitFor(() => expect(screen.getByTestId('editor-shell').getAttribute('style')).toContain('--note-accent: #8ec07c'));
});

test('Editor сохраняет текущую поверхность при переходе на другую заметку', async () => {
  let resolveBetaContent;
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';

    if (url === '/api/file?path=notes%2FAlpha.md' && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Alpha body' }));
    }

    if (url === '/api/file-info?path=notes%2FAlpha.md') {
      return Promise.resolve(jsonResponse({
        created: '2026-05-07T10:00:00.000Z',
        modified: '2026-05-07T12:00:00.000Z',
        metadata: { title: 'Alpha', tags: [] },
      }));
    }

    if (url === '/api/notes/backlinks?path=notes%2FAlpha.md') {
      return Promise.resolve(jsonResponse([]));
    }

    if (url === '/api/file?path=notes%2FBeta.md' && method === 'GET') {
      return new Promise((resolve) => {
        resolveBetaContent = () => resolve(jsonResponse({ content: 'Beta body' }));
      });
    }

    if (url === '/api/file-info?path=notes%2FBeta.md') {
      return Promise.resolve(jsonResponse({
        created: '2026-05-08T10:00:00.000Z',
        modified: '2026-05-08T12:00:00.000Z',
        metadata: { title: 'Beta', tags: [] },
      }));
    }

    if (url === '/api/notes/backlinks?path=notes%2FBeta.md') {
      return Promise.resolve(jsonResponse([]));
    }

    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Editor, {
    currentFile: { path: 'notes/Alpha.md', name: 'Alpha.md', isDir: false },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');
  expect(editorInput.value).toBe('Alpha body');

  component.$set({ currentFile: { path: 'notes/Beta.md', name: 'Beta.md', isDir: false } });
  await tick();
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/file?path=notes%2FBeta.md')).toBe(true));

  expect(screen.queryByText(uiText.editor.gatheringThoughts)).toBeNull();
  expect(editorInput.value).toBe('Alpha body');
  expect(editorInput.getAttribute('placeholder')).toBe('');

  resolveBetaContent();
  await waitFor(() => expect(editorInput.value).toBe('Beta body'));
  await waitFor(() => expect(screen.getByDisplayValue('Beta')).toBeTruthy());
});

test('Editor не пересоздаёт панели при переходе на другую заметку и блокирует их на время загрузки', async () => {
  let resolveBetaContent;
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';

    if (url === '/api/file?path=notes%2FAlpha.md' && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Alpha body' }));
    }
    if (url === '/api/file-info?path=notes%2FAlpha.md') {
      return Promise.resolve(jsonResponse({
        created: '2026-05-07T10:00:00.000Z',
        modified: '2026-05-07T12:00:00.000Z',
        metadata: { title: 'Alpha', tags: [] },
      }));
    }
    if (url === '/api/notes/backlinks?path=notes%2FAlpha.md') {
      return Promise.resolve(jsonResponse([{ name: 'Gamma', path: 'notes/Gamma.md', type: 'backlink' }]));
    }
    if (url === '/api/file?path=notes%2FBeta.md' && method === 'GET') {
      return new Promise((resolve) => {
        resolveBetaContent = () => resolve(jsonResponse({ content: 'Beta body' }));
      });
    }
    if (url === '/api/file-info?path=notes%2FBeta.md') {
      return Promise.resolve(jsonResponse({
        created: '2026-05-08T10:00:00.000Z',
        modified: '2026-05-08T12:00:00.000Z',
        metadata: { title: 'Beta', tags: [] },
      }));
    }
    if (url === '/api/notes/backlinks?path=notes%2FBeta.md') {
      return Promise.resolve(jsonResponse([]));
    }

    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Editor, {
    currentFile: { path: 'notes/Alpha.md', name: 'Alpha.md', isDir: false },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const properties = screen.getByTestId('note-properties');
  const footer = screen.getByTestId('editor-footer');

  component.$set({ currentFile: { path: 'notes/Beta.md', name: 'Beta.md', isDir: false } });
  await tick();
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/file?path=notes%2FBeta.md')).toBe(true));

  // Пока грузится Beta, панели остаются теми же узлами. Моргание было в том,
  // что {#if !isLoading} выбрасывал их из DOM и тут же возвращал на место.
  expect(screen.getByTestId('note-properties')).toBe(properties);
  expect(screen.getByTestId('editor-footer')).toBe(footer);
  // Но свойства и нижняя панель действуют на запрошенную заметку (currentFile),
  // а текст в редакторе ещё от прежней. Без inert правка свойств записала бы
  // старое содержимое в файл, который ещё не открыт.
  expect(properties.inert).toBe(true);
  expect(footer.inert).toBe(true);

  resolveBetaContent();
  await waitFor(() => expect(screen.getByDisplayValue('Beta')).toBeTruthy());
  expect(screen.getByTestId('note-properties')).toBe(properties);
  expect(screen.getByTestId('editor-footer')).toBe(footer);
  expect(properties.inert).toBe(false);
  expect(footer.inert).toBe(false);
});

test('Editor не показывает панели свойств и подвала до загрузки первой заметки', async () => {
  const body = deferred();
  installFetchMock(createDefaultResponses('notes/Alpha.md', {
    '/api/file?path=notes%2FAlpha.md': body.promise,
  }));

  render(Editor, {
    currentFile: { path: 'notes/Alpha.md', name: 'Alpha.md', isDir: false },
  });

  expect(screen.queryByTestId('note-properties')).toBeNull();
  expect(screen.queryByTestId('editor-footer')).toBeNull();

  body.resolve(jsonResponse({ content: 'Alpha body' }));
  await waitFor(() => expect(screen.getByTestId('note-properties')).toBeTruthy());
  expect(screen.getByTestId('editor-footer')).toBeTruthy();
});

test('Editor открывает заметку снова после возврата на текущую, пока та грузилась', async () => {
  let betaRequests = 0;
  let resolveFirstBeta;
  const fileInfo = (title) => jsonResponse({
    created: '2026-05-07T10:00:00.000Z',
    modified: '2026-05-07T12:00:00.000Z',
    metadata: { title, tags: [] },
  });
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';

    if (url === '/api/file?path=notes%2FAlpha.md' && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Alpha body' }));
    }
    if (url === '/api/file-info?path=notes%2FAlpha.md') return Promise.resolve(fileInfo('Alpha'));
    if (url === '/api/notes/backlinks?path=notes%2FAlpha.md') return Promise.resolve(jsonResponse([]));

    if (url === '/api/file?path=notes%2FBeta.md' && method === 'GET') {
      betaRequests += 1;
      if (betaRequests === 1) {
        return new Promise((resolve) => {
          resolveFirstBeta = () => resolve(jsonResponse({ content: 'Beta body' }));
        });
      }
      return Promise.resolve(jsonResponse({ content: 'Beta body' }));
    }
    if (url === '/api/file-info?path=notes%2FBeta.md') return Promise.resolve(fileInfo('Beta'));
    if (url === '/api/notes/backlinks?path=notes%2FBeta.md') return Promise.resolve(jsonResponse([]));

    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Editor, {
    currentFile: { path: 'notes/Alpha.md', name: 'Alpha.md', isDir: false },
  });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

  component.$set({ currentFile: { path: 'notes/Beta.md', name: 'Beta.md', isDir: false } });
  await tick();
  await waitFor(() => expect(betaRequests).toBe(1));

  // Вернулись на уже открытую Alpha, пока Beta ещё грузится: новой загрузки нет.
  component.$set({ currentFile: { path: 'notes/Alpha.md', name: 'Alpha.md', isDir: false } });
  await tick();

  // Ответ на Beta приходит после возврата и отбрасывается, но загрузка завершается.
  resolveFirstBeta();
  await waitFor(() => expect(screen.getByTestId('editor-footer').inert).toBe(false));

  // Теперь Beta снова выбрана: она должна загрузиться, а не остаться на Alpha.
  component.$set({ currentFile: { path: 'notes/Beta.md', name: 'Beta.md', isDir: false } });
  await tick();
  await waitFor(() => expect(betaRequests).toBe(2));
  await waitFor(() => expect(screen.getByDisplayValue('Beta')).toBeTruthy());
});

function wideWindowMedia() {
  const original = window.matchMedia;
  const wide = (query) => ({
    matches: query.includes('min-width: 1024px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: wide });
  return () => Object.defineProperty(window, 'matchMedia', { configurable: true, value: original });
}

function outlineNote(content) {
  installFetchMock(createDefaultResponses('notes/Work/Alpha.md', {
    '/api/file?path=notes%2FWork%2FAlpha.md': jsonResponse({ content }),
    '/api/file-info?path=notes%2FWork%2FAlpha.md': jsonResponse({
      created: '2026-05-07T10:00:00.000Z',
      modified: '2026-05-07T12:00:00.000Z',
      metadata: { title: 'Alpha', tags: [] },
    }),
  }));
  render(Editor, {
    currentFile: { path: 'notes/Work/Alpha.md', name: 'Alpha.md', isDir: false },
  });
}

test('Editor показывает структуру сама от трёх заголовков; один переключатель прячет её и помнит выбор', async () => {
  const restore = wideWindowMedia();
  try {
    outlineNote('# Alpha\n\n## One\n\n## Two\n\nBody');
    await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
    const toggle = screen.getByTestId('outline-toggle');
    await waitFor(() => expect(screen.getByTestId('outline-panel').className).toContain('lg:block'));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.click(toggle);
    expect(screen.getByTestId('outline-panel').className).toContain('lg:hidden');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('outlineHidden')).toBe('true');

    await fireEvent.click(toggle);
    expect(screen.getByTestId('outline-panel').className).toContain('lg:block');
    expect(localStorage.getItem('outlineHidden')).toBe('false');
  } finally {
    restore();
    outlineHidden.set(false);
  }
});

test('Editor не дублирует заголовки короткой заметки колонкой, но открывает её по кнопке', async () => {
  const restore = wideWindowMedia();
  try {
    outlineNote('# Alpha\n\nBody');
    await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
    expect(screen.getByTestId('outline-panel').className).toContain('lg:hidden');

    await fireEvent.click(screen.getByTestId('outline-toggle'));
    expect(screen.getByTestId('outline-panel').className).toContain('lg:block');
  } finally {
    restore();
    outlineHidden.set(false);
  }
});

test('Editor переименовывает вложение и обновляет markdown-ссылку', async () => {
  const fetchMock = installFetchMock(createDefaultResponses('notes/Inbox.md', {
    '/api/file?path=notes%2FInbox.md': jsonResponse({ content: '![old](_attachments/old.webp)' }),
    'POST /api/attachments/rename': jsonResponse({
      path: 'notes/_attachments/new.webp',
      relativePath: '_attachments/new.webp',
      name: 'new.webp',
      oldPath: 'notes/_attachments/old.webp',
      oldRelativePath: '_attachments/old.webp',
    }),
    'POST /api/file?path=notes%2FInbox.md': jsonResponse({ message: 'Saved' }),
  }));

  render(Editor, {
    currentFile: { path: 'notes/Inbox.md', name: 'Inbox.md', isDir: false },
  });

  const image = await waitFor(() => {
    const node = document.querySelector('img[data-attachment-path]');
    expect(node).toBeTruthy();
    return node;
  });
  await fireEvent.click(image);
  const input = await waitFor(() => screen.getByDisplayValue('old.webp'));
  await fireEvent.input(input, { target: { value: 'new.webp' } });
  await fireEvent.click(screen.getByText(uiText.editor.renameImage));

  expect(fetchMock).toHaveBeenCalledWith('/api/attachments/rename', expect.objectContaining({
    method: 'POST',
  }));
  const renameCall = fetchMock.mock.calls.find(([url]) => url === '/api/attachments/rename');
  expect(JSON.parse(renameCall[1].body)).toEqual({
    notePath: 'notes/Inbox.md',
    path: 'notes/_attachments/old.webp',
    newName: 'new.webp',
  });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toContain('![new](_attachments/new.webp)'));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/file?path=notes%2FInbox.md', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ content: '![new](_attachments/new.webp)' }),
  })));
});

test('Editor удаляет заметку', async () => {
  const fetchMock = installFetchMock(createDefaultResponses('notes/Inbox.md', {
    'DELETE /api/file?path=notes%2FInbox.md': jsonResponse({ message: 'Deleted' }),
  }));

  const { component } = render(Editor, {
    currentFile: { path: 'notes/Inbox.md', name: 'Inbox.md', isDir: false },
  });
  const deletedHandler = vi.fn();
  component.$on('fileDeleted', deletedHandler);

  await waitFor(() => expect(screen.getByDisplayValue('Inbox')).toBeTruthy());

  // The trash is reversible, so the note goes at once and the app offers to undo it.
  editorAction.set('delete');
  await tick();

  await waitFor(() => expect(deletedHandler).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledWith('/api/file?path=notes%2FInbox.md', { method: 'DELETE' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(get(trashedNotice).notes).toEqual([{ path: 'notes/Inbox.md', name: 'Inbox', pinned: false }]);
  trashedNotice.set(null);
});

test('Editor не перетирает новые правки после завершения autosave', async () => {
  const path = 'notes/Inbox.md';
  const encodedPath = encodeURIComponent(path);
  let saveResolve;
  let fileLoadCount = 0;
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';

    if (url === `/api/file?path=${encodedPath}` && method === 'GET') {
      fileLoadCount += 1;
      return Promise.resolve(jsonResponse({
        content: fileLoadCount === 1 ? 'Initial body' : 'Server copy after save',
      }));
    }

    if (url === `/api/file-info?path=${encodedPath}`) {
      return Promise.resolve(jsonResponse({
        created: '2026-05-07T10:00:00.000Z',
        modified: '2026-05-07T12:00:00.000Z',
        metadata: { title: 'Inbox', tags: [] },
      }));
    }

    if (url === `/api/notes/backlinks?path=${encodedPath}`) {
      return Promise.resolve(jsonResponse([]));
    }

    if (url === `/api/file?path=${encodedPath}` && method === 'POST') {
      return new Promise((resolve) => {
        saveResolve = () => resolve(jsonResponse({ message: 'Saved' }));
      });
    }

    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  render(Editor, {
    currentFile: { path, name: 'Inbox.md', isDir: false },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Inbox')).toBeTruthy());
  await waitFor(() => expect(screen.queryByText(uiText.editor.gatheringThoughts)).toBeNull());
  const editorInput = screen.getByTestId('rich-editor-input');
  expect(editorInput.value).toBe('Initial body');

  vi.useFakeTimers();
  await fireEvent.input(editorInput, { target: { value: 'First edit' } });
  await vi.advanceTimersByTimeAsync(1500);

  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/file?path=${encodedPath}`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ content: 'First edit' }),
      })
    );
  });

  await fireEvent.input(editorInput, { target: { value: 'Second edit' } });
  saveResolve();
  await tick();
  await Promise.resolve();
  await tick();

  expect(editorInput.value).toBe('Second edit');
  expect(fileLoadCount).toBe(1);
});

test('Editor сохраняет последнюю правку по интервалу даже при непрерывном вводе', async () => {
  const path = 'notes/Inbox.md';
  const encodedPath = encodeURIComponent(path);
  const fetchMock = installFetchMock(createDefaultResponses(path, {
    [`/api/file?path=${encodedPath}`]: jsonResponse({ content: 'Initial body' }),
    [`POST /api/file?path=${encodedPath}`]: jsonResponse({
      message: 'Saved',
      modified: '2026-05-07T12:01:30.000Z',
    }),
  }));

  render(Editor, {
    currentFile: { path, name: 'Inbox.md', isDir: false },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Inbox')).toBeTruthy());
  await waitFor(() => expect(screen.queryByText(uiText.editor.gatheringThoughts)).toBeNull());
  const editorInput = screen.getByTestId('rich-editor-input');

  vi.useFakeTimers();
  await fireEvent.input(editorInput, { target: { value: 'First edit' } });
  await vi.advanceTimersByTimeAsync(800);
  await fireEvent.input(editorInput, { target: { value: 'Second edit' } });
  await vi.advanceTimersByTimeAsync(700);

  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/file?path=${encodedPath}`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ content: 'Second edit' }),
      })
    );
  });
});

test('Editor сохраняет старую заметку при быстром переключении во время autosave', async () => {
  const alphaPath = 'notes/Alpha.md';
  const betaPath = 'notes/Beta.md';
  const saveAlpha = deferred();
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';

    if (url === `/api/file?path=${encodeURIComponent(alphaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Alpha initial' }));
    }
    if (url === `/api/file-info?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse({
        created: '2026-05-07T10:00:00.000Z',
        modified: '2026-05-07T12:00:00.000Z',
        metadata: { title: 'Alpha', tags: [] },
      }));
    }
    if (url === `/api/notes/backlinks?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse([]));
    }
    if (url === `/api/file?path=${encodeURIComponent(alphaPath)}` && method === 'POST') {
      return saveAlpha.promise;
    }

    if (url === `/api/file?path=${encodeURIComponent(betaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Beta body' }));
    }
    if (url === `/api/file-info?path=${encodeURIComponent(betaPath)}`) {
      return Promise.resolve(jsonResponse({
        created: '2026-05-08T10:00:00.000Z',
        modified: '2026-05-08T12:00:00.000Z',
        metadata: { title: 'Beta', tags: [] },
      }));
    }
    if (url === `/api/notes/backlinks?path=${encodeURIComponent(betaPath)}`) {
      return Promise.resolve(jsonResponse([]));
    }

    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Editor, {
    currentFile: { path: alphaPath, name: 'Alpha.md', isDir: false },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');

  await fireEvent.input(editorInput, { target: { value: 'Alpha edit before switch' } });
  await fireEvent.keyDown(editorInput, { key: 's', ctrlKey: true });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    `/api/file?path=${encodeURIComponent(alphaPath)}`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ content: 'Alpha edit before switch' }),
    })
  ));

  component.$set({ currentFile: { path: betaPath, name: 'Beta.md', isDir: false } });
  await tick();
  expect(editorInput.value).toBe('Alpha edit before switch');

  saveAlpha.resolve(jsonResponse({ message: 'Saved' }));
  await waitFor(() => expect(editorInput.value).toBe('Beta body'));

  expect(editorInput.value).toBe('Beta body');
  expect(fetchMock.mock.calls.some(([url, init]) =>
    url === `/api/file?path=${encodeURIComponent(betaPath)}` && init?.method === 'POST'
  )).toBe(false);
});

test('Editor не теряет черновик, если сохранение перед переключением не удалось', async () => {
  const alphaPath = 'notes/Alpha.md';
  const betaPath = 'notes/Beta.md';
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';
    if (url === `/api/file?path=${encodeURIComponent(alphaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Alpha initial', version: 'v1' }));
    }
    if (url === `/api/file-info?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse({ metadata: { title: 'Alpha', tags: [] } }));
    }
    if (url === `/api/notes/backlinks?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse([]));
    }
    if (url === `/api/file?path=${encodeURIComponent(alphaPath)}` && method === 'POST') {
      return Promise.resolve(jsonResponse({ detail: 'disk full', code: 'disk_full' }, false, 507));
    }
    if (url === `/api/file?path=${encodeURIComponent(betaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Beta body', version: 'v2' }));
    }
    if (url === `/api/file-info?path=${encodeURIComponent(betaPath)}`) {
      return Promise.resolve(jsonResponse({ metadata: { title: 'Beta', tags: [] } }));
    }
    if (url === `/api/notes/backlinks?path=${encodeURIComponent(betaPath)}`) {
      return Promise.resolve(jsonResponse([]));
    }
    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Editor, { currentFile: { path: alphaPath, name: 'Alpha.md', isDir: false } });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.input(editorInput, { target: { value: 'Unsaved Alpha draft' } });
  await fireEvent.keyDown(editorInput, { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByRole('button', { name: uiText.editor.retry })).toBeTruthy());

  component.$set({ currentFile: { path: betaPath, name: 'Beta.md', isDir: false } });
  await tick();
  expect(editorInput.value).toBe('Unsaved Alpha draft');
  expect(fetchMock.mock.calls.some(([url, init]) => url === `/api/file?path=${encodeURIComponent(betaPath)}` && (init?.method || 'GET') === 'GET')).toBe(false);
});

test('Editor не применяет результат смены цвета к новой заметке после переключения', async () => {
  const alphaPath = 'notes/Alpha.md';
  const betaPath = 'notes/Beta.md';
  const saveAlpha = deferred();
  const colorSave = deferred();
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';

    if (url === `/api/file?path=${encodeURIComponent(alphaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Alpha body' }));
    }
    if (url === `/api/file-info?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse({
        created: '2026-05-07T10:00:00.000Z',
        modified: '2026-05-07T12:00:00.000Z',
        color: '#fabd2f',
        metadata: { title: 'Alpha', tags: [] },
      }));
    }
    if (url === `/api/notes/backlinks?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse([]));
    }
    if (url === `/api/file?path=${encodeURIComponent(alphaPath)}` && method === 'POST') {
      return saveAlpha.promise;
    }
    if (url === `/api/directory/icon?path=${encodeURIComponent(alphaPath)}` && method === 'POST') {
      return colorSave.promise;
    }

    if (url === `/api/file?path=${encodeURIComponent(betaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Beta body' }));
    }
    if (url === `/api/file-info?path=${encodeURIComponent(betaPath)}`) {
      return Promise.resolve(jsonResponse({
        created: '2026-05-08T10:00:00.000Z',
        modified: '2026-05-08T12:00:00.000Z',
        color: '#8ec07c',
        metadata: { title: 'Beta', tags: [] },
      }));
    }
    if (url === `/api/notes/backlinks?path=${encodeURIComponent(betaPath)}`) {
      return Promise.resolve(jsonResponse([]));
    }

    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Editor, {
    currentFile: { path: alphaPath, name: 'Alpha.md', isDir: false },
  });
  const colorChangedHandler = vi.fn();
  component.$on('noteColorChanged', colorChangedHandler);

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');

  vi.useFakeTimers();
  await fireEvent.input(editorInput, { target: { value: 'Alpha edit while recoloring' } });
  await vi.advanceTimersByTimeAsync(1500);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    `/api/file?path=${encodeURIComponent(alphaPath)}`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ content: 'Alpha edit while recoloring' }),
    })
  ));
  vi.useRealTimers();

  await fireEvent.click(screen.getByRole('button', { name: uiText.editor.moreActions }));
  await fireEvent.click(screen.getByRole('menuitem', { name: uiText.editor.noteColor }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor('#83a598') }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    `/api/directory/icon?path=${encodeURIComponent(alphaPath)}`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ color: '#83a598' }),
    })
  ));

  component.$set({ currentFile: { path: betaPath, name: 'Beta.md', isDir: false } });
  await tick();
  expect(screen.getByDisplayValue('Alpha')).toBeTruthy();
  saveAlpha.resolve(jsonResponse({ message: 'Saved' }));
  colorSave.resolve(jsonResponse({ message: 'Icon updated' }));
  await waitFor(() => expect(screen.getByDisplayValue('Beta')).toBeTruthy());

  expect(colorChangedHandler).not.toHaveBeenCalled();
  expect(screen.getByTestId('editor-shell').getAttribute('style')).toContain('--note-accent: #8ec07c');
});

test('Editor не очищает текущую поверхность, если следующая заметка удалена во время загрузки', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const alphaPath = 'notes/Alpha.md';
  const betaPath = 'notes/Beta.md';
  const fetchMock = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';

    if (url === `/api/file?path=${encodeURIComponent(alphaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Alpha body' }));
    }
    if (url === `/api/file-info?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse({
        created: '2026-05-07T10:00:00.000Z',
        modified: '2026-05-07T12:00:00.000Z',
        metadata: { title: 'Alpha', tags: [] },
      }));
    }
    if (url === `/api/notes/backlinks?path=${encodeURIComponent(alphaPath)}`) {
      return Promise.resolve(jsonResponse([]));
    }

    if (url === `/api/file?path=${encodeURIComponent(betaPath)}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ detail: 'Not found' }, false));
    }

    return Promise.resolve(jsonResponse({ message: `Unhandled request: ${method} ${url}` }, false));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  const { component } = render(Editor, {
    currentFile: { path: alphaPath, name: 'Alpha.md', isDir: false },
  });
  const deletedHandler = vi.fn();
  component.$on('fileDeleted', deletedHandler);

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');
  expect(editorInput.value).toBe('Alpha body');

  component.$set({ currentFile: { path: betaPath, name: 'Beta.md', isDir: false } });
  await tick();

  await waitFor(() => expect(deletedHandler).toHaveBeenCalledTimes(1));
  expect(editorInput.value).toBe('Alpha body');
  expect(screen.queryByText(uiText.editor.gatheringThoughts)).toBeNull();
  expect(fetchMock.mock.calls.filter(([url]) => url === `/api/file?path=${encodeURIComponent(betaPath)}`).length).toBe(1);
});

test('переключатель показывает файл и возвращает заметку, а режим чтения стоит отдельно', async () => {
  const notePath = 'notes/Work/Alpha.md';
  const encodedPath = encodeURIComponent(notePath);
  const saved = [];
  const fetchMock = vi.fn((url, options = {}) => {
    const method = options.method || 'GET';
    if (url === `/api/file?path=${encodedPath}` && method === 'GET') {
      return Promise.resolve(jsonResponse({ content: 'Строка один\n\n- [x] Сделано\n- [ ] Ждёт\n' }));
    }
    if (url === `/api/file?path=${encodedPath}` && method === 'POST') {
      saved.push(options);
      return Promise.resolve(jsonResponse({ message: 'ok' }));
    }
    if (url === `/api/file-info?path=${encodedPath}`) {
      return Promise.resolve(jsonResponse({ created: '', modified: '', metadata: { title: 'Alpha', tags: [] } }));
    }
    if (url === `/api/notes/backlinks?path=${encodedPath}`) return Promise.resolve(jsonResponse([]));
    if (url === '/api/settings' || url.includes('/api/settings')) return Promise.resolve(jsonResponse({}));
    return Promise.resolve(jsonResponse({}));
  });
  globalThis.fetch = fetchMock;
  window.fetch = fetchMock;

  vi.useFakeTimers();
  render(Editor, { currentFile: { path: notePath, name: 'Alpha.md', isDir: false } });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input')).toBeTruthy());

  await fireEvent.click(screen.getByRole('button', { name: uiText.editor.moreActions }));
  const menu = screen.getByTestId('editor-more-menu');
  const toggle = within(menu).getByTestId('toggle-raw-mode');
  const focus = within(menu).getByTestId('toggle-focus-mode');
  expect(toggle.textContent).toContain(uiText.editor.rawMode);
  expect(toggle.compareDocumentPosition(focus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([...menu.querySelectorAll('[role="separator"]')].some((separator) => (
    toggle.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING
    && separator.compareDocumentPosition(focus) & Node.DOCUMENT_POSITION_FOLLOWING
  ))).toBe(true);
  expect(screen.queryByTestId('raw-source')).toBeNull();

  await fireEvent.click(toggle);
  const raw = await screen.findByTestId('raw-source');
  expect(raw.value).toContain('- [x] Сделано');
  expect(screen.queryByTestId('rich-editor-input')).toBeNull();

  await fireEvent.input(raw, { target: { value: 'Правка из исходника\n' } });
  await waitFor(() => expect(screen.getByTestId('raw-source').value).toBe('Правка из исходника\n'));

  await fireEvent.click(screen.getByRole('button', { name: uiText.editor.moreActions }));
  await fireEvent.click(screen.getByTestId('toggle-raw-mode'));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input')).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Правка из исходника\n'));

  // Автосейв срабатывает через 1.5 секунды после последнего изменения.
  await vi.advanceTimersByTimeAsync(1600);
  await waitFor(() => expect(saved.length).toBeGreaterThan(0));
  const payload = JSON.parse(String(saved.at(-1).body));
  expect(payload.content).toContain('Правка из исходника');
  vi.useRealTimers();
});

test('окошко свойств открывается по кнопке нижней панели и закрывается по Escape', async () => {
  installFetchMock(createDefaultResponses('notes/Work/Alpha.md', {
    '/api/file?path=notes%2FWork%2FAlpha.md': jsonResponse({ content: 'Alpha body' }),
    '/api/file-info?path=notes%2FWork%2FAlpha.md': jsonResponse({
      created: '2026-05-07T10:00:00.000Z',
      modified: '2026-05-07T12:00:00.000Z',
      metadata: { title: 'Alpha', tags: ['alpha'] },
    }),
  }));

  render(Editor, {
    currentFile: { path: 'notes/Work/Alpha.md', name: 'Alpha.md', isDir: false },
  });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

  const tagsButton = screen.getByTestId('property-tags-button');
  expect(screen.queryByTestId('property-panel')).toBeNull();
  await fireEvent.click(tagsButton);
  expect(screen.getByTestId('property-panel').getAttribute('data-panel')).toBe('tags');
  expect(tagsButton.getAttribute('aria-expanded')).toBe('true');

  // Одно окошко за раз: открытие другого свойства заменяет текущее.
  await fireEvent.click(screen.getByTestId('property-due-button'));
  expect(screen.getByTestId('property-panel').getAttribute('data-panel')).toBe('due');

  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByTestId('property-panel')).toBeNull();
  expect(screen.getByTestId('property-due-button').getAttribute('aria-expanded')).toBe('false');
});

test('экспорт открывается окошком и предлагает Markdown, HTML, текст и PDF', async () => {
  installFetchMock(createDefaultResponses('notes/Work/Alpha.md', {
    '/api/file?path=notes%2FWork%2FAlpha.md': jsonResponse({ content: 'Alpha body' }),
    '/api/file-info?path=notes%2FWork%2FAlpha.md': jsonResponse({
      created: '2026-05-07T10:00:00.000Z',
      modified: '2026-05-07T12:00:00.000Z',
      metadata: { title: 'Alpha', tags: [] },
    }),
  }));

  render(Editor, {
    currentFile: { path: 'notes/Work/Alpha.md', name: 'Alpha.md', isDir: false },
  });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

  // Экспорт живёт в меню «⋯»: в нижней панели остаётся то, что меняет заметку.
  await fireEvent.click(screen.getByTestId('editor-more'));
  await fireEvent.click(screen.getByTestId('menu-export'));
  const panel = screen.getByTestId('property-panel');
  expect(panel.getAttribute('data-panel')).toBe('export');
  for (const id of ['md', 'html', 'txt', 'pdf']) {
    expect(within(panel).getByTestId(`export-${id}`)).toBeTruthy();
  }
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByTestId('property-panel')).toBeNull();
});

test('конфликт без git: ответ 400 «Git not initialized» сохраняет разобранный текст и снимает «только чтение»', async () => {
  const path = 'notes/Inbox.md';
  const encodedPath = encodeURIComponent(path);
  const conflicted = 'Начало.\n\n<<<<<<< HEAD\nМоя версия.\n=======\nВерсия с телефона.\n>>>>>>> origin/master\n\nКонец.';
  const resolved = 'Начало.\n\nМоя версия.\n\nКонец.';
  // A vault without git: resolve-note refuses before it touches the file, so the editor saves the text itself.
  const noGitRepo = { ok: false, status: 400, async json() { return { detail: 'Git not initialized' }; } };
  const fetchMock = installFetchMock(createDefaultResponses(path, {
    [`/api/file?path=${encodedPath}`]: jsonResponse({ content: conflicted, version: 'v-conflicted' }),
    '/api/git/status': jsonResponse({ initialized: false }),
    '/api/git/conflicts': jsonResponse([]),
    'POST /api/git/resolve-note': noGitRepo,
    [`POST /api/file?path=${encodedPath}`]: jsonResponse({ message: 'Saved', version: 'v-resolved' }),
  }));
  // The bodies of the note's saves, in the order the server received them.
  const saves = () => fetchMock.mock.calls
    .filter(([url, init]) => url === `/api/file?path=${encodedPath}` && init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body));

  render(Editor, { currentFile: { path, name: 'Inbox.md', isDir: false } });
  await waitFor(() => expect(screen.getByTestId('conflict-surface')).toBeTruthy());

  await fireEvent.click(screen.getByTestId('conflict-whole-ours'));
  await waitFor(() => expect(saves()).toEqual([{ content: resolved }]));
  await waitFor(() => expect(screen.queryByTestId('conflict-surface')).toBeNull());
  expect(screen.getByTestId('rich-editor-input').value).toBe(resolved);

  // Editable again: the next edit is saved to disk too.
  vi.useFakeTimers();
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Правка после разбора.' } });
  await vi.advanceTimersByTimeAsync(1500);
  expect(saves().at(-1).content).toBe('Правка после разбора.');
});

test('Editor называет причину отказа в надписи, а не одну строку на все случаи', async () => {
  const path = 'notes/Alpha.md';
  installFetchMock({
    ...createDefaultResponses(path),
    [`POST /api/file?path=${encodeURIComponent(path)}`]: jsonResponse({ detail: 'File is in trash' }, false, 410),
  });
  render(Editor, { currentFile: { path, name: 'Alpha.md', isDir: false } });
  await waitFor(() => expect(screen.getByDisplayValue('Inbox')).toBeTruthy());

  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.input(editorInput, { target: { value: 'Changed' } });
  // Автосохранение срабатывает через 1,25 с — стандартного таймаута waitFor мало.
  await waitFor(() => expect(screen.getByRole('button', { name: uiText.editor.retry })).toBeTruthy(), { timeout: 4000 });
  expect(screen.getByRole('status').textContent).toContain(uiText.editor.saveFailedReason(410));
});

test('Editor называет 403 по коду ответа, а не винит путь', async () => {
  const path = 'notes/Alpha.md';
  installFetchMock({
    ...createDefaultResponses(path),
    [`POST /api/file?path=${encodeURIComponent(path)}`]: jsonResponse({ detail: 'Origin not allowed', code: 'origin' }, false, 403),
  });
  render(Editor, { currentFile: { path, name: 'Alpha.md', isDir: false } });
  await waitFor(() => expect(screen.getByDisplayValue('Inbox')).toBeTruthy());

  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.input(editorInput, { target: { value: 'Changed' } });
  await waitFor(() => expect(screen.getByRole('button', { name: uiText.editor.retry })).toBeTruthy(), { timeout: 4000 });
  const label = screen.getByRole('status').textContent;
  expect(label).toContain(uiText.editor.saveFailedReason(403, 'origin'));
  expect(label).not.toContain(uiText.editor.saveFailedReason(403));
});

// --- Cloud: the vault contract and the explicit stale-write boundary (Task 6) ---

const CLOUD_UUID = '123e4567-e89b-42d3-a456-426614174000';
const CLOUD_UUID_COPY = '123e4567-e89b-42d3-a456-426614174099';
const CLOUD_CAPS = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

function cloudNote(overrides = {}) {
  return {
    id: CLOUD_UUID,
    path: 'Work/Alpha.md',
    name: 'Alpha',
    version: 'v1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    content: 'Alpha body',
    ...overrides,
  };
}

function cloudCurrentFile() {
  return {
    path: 'notes/Work/Alpha.md',
    name: 'Alpha.md',
    isDir: false,
    id: CLOUD_UUID,
    portablePath: 'Work/Alpha.md',
    ref: { id: CLOUD_UUID, path: 'notes/Work/Alpha.md', portablePath: 'Work/Alpha.md', name: 'Alpha', version: 'v1' },
  };
}

function installCloudFetch(handler) {
  const calls = [];
  const mock = vi.fn(async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const method = init.method || 'GET';
    calls.push({ url, method, init, body: init?.body });
    return handler(url, method, init);
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  return { calls, mock };
}

function installCloudRuntime() {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPS }));
}

test('Cloud: открытие — ровно один readNote по UUID, ни одного Local запроса', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch((url) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}`) return jsonResponse({ note: cloudNote() });
    return jsonResponse({ message: `Unhandled: ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));

  const reads = calls.filter((call) => call.url === `/api/cloud/notes/${CLOUD_UUID}` && call.method === 'GET');
  expect(reads.length, 'one readNote snapshot').toBe(1);
  expect(reads[0].init.credentials).toBe('same-origin');
  const local = calls.filter((call) => !call.url.startsWith('/api/cloud/'));
  expect(local.map((call) => `${call.method} ${call.url}`), 'no backlinks/connections/Git/lock/settings request in Cloud').toEqual([]);
});

test('Cloud: 409 note_changed открывает модал конфликта, latest читается, без автослияния и autosave пока он открыт', async () => {
  installCloudRuntime();
  let puts = 0;
  let gets = 0;
  const { calls } = installCloudFetch((url, method) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: gets === 1 ? cloudNote() : cloudNote({ content: 'Latest server text', version: 'v2' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      puts += 1;
      return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  // The first load read v1; the latest fetch inside the conflict reads v2.
  const readsBefore = calls.filter((call) => call.method === 'GET').length;

  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });

  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-reload').disabled).toBe(false));
  expect(calls.filter((call) => call.method === 'GET').length, 'the latest snapshot was fetched once').toBe(readsBefore + 1);
  expect(puts, 'exactly one refused write, no automatic retry').toBe(1);

  // While the modal is open nothing autosaves: the dirty text stays, no new PUT fires.
  await new Promise((resolve) => setTimeout(resolve, 1600));
  expect(puts, 'no autosave while the conflict modal is open').toBe(1);
  expect(screen.getByTestId('rich-editor-input').value, 'the dirty text is still on screen').toBe('Alpha draft');
  expect(screen.queryByText(/=======/)).toBeNull();
});

test('Cloud: reload применяет latest только после явного подтверждения', async () => {
  installCloudRuntime();
  let gets = 0;
  installCloudFetch((url, method) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: gets === 1 ? cloudNote() : cloudNote({ content: 'Latest server text', version: 'v2' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-reload').disabled).toBe(false));

  // Before confirming, the dirty text is still the editor's own.
  expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha draft');
  await fireEvent.click(screen.getByTestId('conflict-reload'));
  await waitFor(() => expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull());
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Latest server text'));
});

test('Cloud: save-as-copy перебирает copyPathCandidates при note_exists, создаёт новый UUID и открывает копию', async () => {
  installCloudRuntime();
  const posts = [];
  let gets = 0;
  installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: gets === 1 ? cloudNote() : cloudNote({ content: 'Latest server text', version: 'v2' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (body.path === 'Work/Alpha (conflict copy).md') {
        return jsonResponse({ code: 'note_exists' }, false, 409);
      }
      return jsonResponse({ note: cloudNote({ id: CLOUD_UUID_COPY, path: body.path, name: 'Alpha (conflict copy 2)', content: body.content }) });
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  const { component } = render(Editor, { currentFile: cloudCurrentFile() });
  const navigated = [];
  component.$on('navigate', (event) => navigated.push(event.detail));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });

  expect(posts.map((body) => body.path)).toEqual([
    'Work/Alpha (conflict copy).md',
    'Work/Alpha (conflict copy 2).md',
  ], 'note_exists walks to the next candidate');
  expect(posts[1].content, 'the copy carries the local dirty text').toBe('Alpha draft');
  expect(navigated[0].id, 'the whole new ref rides the navigate event').toBe(CLOUD_UUID_COPY);
  expect(navigated[0].path).toBe('notes/Work/Alpha (conflict copy 2).md');
});

test('Cloud: ручное слияние пишет оригинал только по submit с baseVersion = latest.version', async () => {
  installCloudRuntime();
  const puts = [];
  let gets = 0;
  installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: gets === 1 ? cloudNote() : cloudNote({ content: 'Latest server text', version: 'v2' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      const body = JSON.parse(String(init.body));
      if (puts.length === 0) {
        puts.push(body);
        return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
      }
      puts.push(body);
      return jsonResponse({ note: cloudNote({ content: body.content, version: 'v3' }) });
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-merge').disabled).toBe(false));

  await fireEvent.click(screen.getByTestId('conflict-merge'));
  const latest = screen.getByTestId('conflict-latest');
  expect(latest.textContent).toBe('Latest server text');
  const merged = screen.getByTestId('conflict-merged-text');
  expect(merged.value, 'the merged text starts from the local text').toBe('Alpha draft');
  await fireEvent.input(merged, { target: { value: 'Merged by hand' } });
  expect(puts.length, 'nothing is written while editing the merge').toBe(1);

  await fireEvent.click(screen.getByTestId('conflict-submit-merge'));
  await waitFor(() => expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull(), { timeout: 4000 });
  expect(puts.length).toBe(2);
  expect(puts[1].content).toBe('Merged by hand');
  expect(puts[1].baseVersion, 'the merge submits against the latest version').toBe('v2');
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Merged by hand'));
});

test('Cloud: второй 409 на submit обновляет latest и оставляет модал открытым', async () => {
  installCloudRuntime();
  let gets = 0;
  let puts = 0;
  installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: cloudNote({ content: gets === 1 ? 'Alpha body' : 'Newest server text', version: gets === 1 ? 'v1' : 'v5' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      puts += 1;
      return jsonResponse({ code: 'note_changed', currentVersion: 'v5' }, false, 409);
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-merge').disabled).toBe(false));

  await fireEvent.click(screen.getByTestId('conflict-merge'));
  await fireEvent.input(screen.getByTestId('conflict-merged-text'), { target: { value: 'Merged by hand' } });
  await fireEvent.click(screen.getByTestId('conflict-submit-merge'));

  await waitFor(() => expect(screen.getByTestId('conflict-latest').textContent).toBe('Newest server text'), { timeout: 4000 });
  expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy();
  expect(puts, 'the refused submit and the first save, nothing automatic beyond that').toBe(2);
});

test('Cloud: неудавшийся latest fetch оставляет грязный текст и показывает локализованную ошибку', async () => {
  installCloudRuntime();
  let gets = 0;
  installCloudFetch((url, method) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      if (gets === 1) return jsonResponse({ note: cloudNote() });
      return jsonResponse({ message: 'down' }, false, 500);
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });

  await waitFor(() => expect(screen.getByTestId('cloud-conflict-error')).toBeTruthy(), { timeout: 4000 });
  expect(screen.getByTestId('cloud-conflict-error').textContent).toContain(uiText.editor.cloudConflict.loadLatestFailed);
  expect(screen.getByTestId('rich-editor-input').value, 'the dirty text is kept').toBe('Alpha draft');
});

test('Cloud: raw-HTML заметка открывается в source-режиме тем же санитизированным путём', async () => {
  installCloudRuntime();
  const html = '<div class="note">hello</div>\n<script>alert(1)</script>';
  installCloudFetch((url) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}`) return jsonResponse({ note: cloudNote({ content: html }) });
    return jsonResponse({ message: `Unhandled: ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  const raw = await screen.findByTestId('raw-source');
  expect(raw.value, 'the HTML stays inert text in the source view').toContain('<script>alert(1)</script>');
  expect(screen.getByTestId('raw-html-notice')).toBeTruthy();
  expect(document.querySelector('#editor-shell script, [data-testid="editor-shell"] script'), 'no note-derived script sink').toBeNull();
});

test('Cloud: окошко тегов не делает Local запроса подсказок', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch((url) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}`) return jsonResponse({ note: cloudNote() });
    return jsonResponse({ message: `Unhandled: ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.click(screen.getByTestId('property-tags-button'));
  expect(screen.getByTestId('property-panel').getAttribute('data-panel')).toBe('tags');
  expect(calls.filter((call) => call.url.includes('/api/tags')).length).toBe(0);
  expect(calls.filter((call) => !call.url.startsWith('/api/cloud/')).map((call) => call.url)).toEqual([]);
});

test('Cloud: rendered Editor skips Local-only and attachment chrome instead of only guarding its wrappers', async () => {
  installCloudRuntime();
  const { calls } = installCloudFetch((url) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}`) return jsonResponse({ note: cloudNote() });
    return jsonResponse({ message: `Unhandled: ${url}` }, false, 404);
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.click(screen.getByTestId('editor-more'));
  const menu = screen.getByTestId('editor-more-menu');

  for (const testid of [
    'menu-favorite', 'menu-fields', 'toggle-note-color', 'menu-lock', 'menu-history',
    'menu-export', 'menu-reveal-file', 'menu-related', 'menu-terminal', 'menu-ask-agent', 'menu-trash',
  ]) {
    expect(within(menu).queryByTestId(testid), `${testid} is absent in Cloud`).toBeNull();
  }
  for (const testid of ['menu-pin', 'toggle-raw-mode', 'menu-copy-path', 'toggle-focus-mode']) {
    expect(within(menu).getByTestId(testid), `${testid} remains available in Cloud`).toBeTruthy();
  }
  expect(screen.queryByTestId('footer-terminal')).toBeNull();
  expect(screen.queryByTestId('footer-git-state')).toBeNull();
  expect(calls.filter((call) => !call.url.startsWith('/api/cloud/')).map((call) => call.url)).toEqual([]);
});

// --- Task 7 acceptance regression: save-as-copy resolved-source handoff (ruling 2) ---

function cloudCopyFile(path, name, version) {
  return {
    path: `notes/${path}`,
    name,
    isDir: false,
    id: CLOUD_UUID_COPY,
    portablePath: path,
    ref: { id: CLOUD_UUID_COPY, path: `notes/${path}`, portablePath: path, name, version },
  };
}

test('Cloud: save-as-copy handoff — copy adopted, no source PUT, modal stays closed, late source 409 cannot reopen', async () => {
  installCloudRuntime();
  const copyRead = deferred();
  const lateSourcePut = deferred();
  let gets = 0;
  let sourcePuts = 0;
  const posts = [];
  const { calls } = installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: gets === 1 ? cloudNote() : cloudNote({ content: 'Latest server text', version: 'v2' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      sourcePuts += 1;
      if (sourcePuts === 1) return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
      const body = JSON.parse(String(init.body));
      // The previous-note flush carries the dirty text; any other late source write hangs on a deferred 409.
      if (body.content === 'Alpha draft') return jsonResponse({ note: cloudNote({ content: 'Alpha draft', version: 'v3' }) });
      return lateSourcePut.promise;
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return jsonResponse({ note: cloudNote({ id: CLOUD_UUID_COPY, path: body.path, name: 'Alpha (conflict copy)', content: body.content, version: 'v3' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID_COPY}` && method === 'GET') return copyRead.promise;
    if (url === `/api/cloud/notes/${CLOUD_UUID_COPY}` && method === 'PUT') {
      return jsonResponse({ code: 'note_changed', currentVersion: 'v3' }, false, 409);
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  const { component } = render(Editor, { currentFile: cloudCurrentFile() });
  const navigated = [];
  component.$on('navigate', (event) => navigated.push(event.detail));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  const putsBeforeCopy = sourcePuts;
  const callsAtClick = calls.length;
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });
  expect(posts.map((body) => body.path)).toEqual(['Work/Alpha (conflict copy).md']);
  expect(posts[0].content, 'the copy carries the local dirty text').toBe('Alpha draft');
  expect(navigated[0].id, 'the whole copy ref rides the existing navigate event').toBe(CLOUD_UUID_COPY);

  // Drive the actual original → copy currentFile transition with a deferred copy read.
  component.$set({ currentFile: cloudCopyFile('Work/Alpha (conflict copy).md', 'Alpha (conflict copy).md', 'v3') });
  await tick();
  await waitFor(() => expect(calls.some((call) => call.url === `/api/cloud/notes/${CLOUD_UUID_COPY}` && call.method === 'GET')).toBe(true), { timeout: 4000 });

  // Throughout the handoff the modal stays closed, the surface says why and is read-only,
  // and no write targets the original — even when input and a save are attempted while
  // the copy read is still deferred.
  expect(screen.queryByTestId('cloud-conflict-modal'), 'the modal stays closed during the handoff').toBeNull();
  expect(screen.getByTestId('cloud-copy-pending'), 'the pending banner explains the pause').toBeTruthy();
  expect(screen.getByTestId('rich-editor-input').readOnly, 'the rich surface is read-only during the handoff').toBe(true);
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft v2' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByTestId('rich-editor-input').value, 'read-only input never lands on the surface').toBe('Alpha draft');
  const sourcePutsDuringHandoff = calls.slice(callsAtClick).filter((call) => call.method === 'PUT' && call.url.includes(CLOUD_UUID));
  expect(sourcePutsDuringHandoff, 'no PUT targets the original throughout the handoff').toEqual([]);

  copyRead.resolve(jsonResponse({ note: cloudNote({ id: CLOUD_UUID_COPY, path: 'Work/Alpha (conflict copy).md', name: 'Alpha (conflict copy)', content: 'Alpha draft', version: 'v3' }) }));
  // The surface text no longer changes at adoption (it was read-only throughout), so the
  // deterministic adoption signal is the handoff ending: banner gone, surface editable again.
  await waitFor(() => expect(screen.queryByTestId('cloud-copy-pending'), 'the handoff ends when the copy snapshot is adopted').toBeNull());
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').readOnly, 'the surface is editable again after adoption').toBe(false));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value, 'the copy snapshot is adopted').toBe('Alpha draft'));
  await waitFor(() => expect(screen.queryByTestId('cloud-conflict-modal'), 'the modal stays closed after adoption').toBeNull());

  // A late source note_changed cannot reopen the modal, and the source was never written.
  lateSourcePut.resolve(jsonResponse({ code: 'note_changed', currentVersion: 'v9' }, false, 409));
  await tick();
  expect(screen.queryByTestId('cloud-conflict-modal'), 'a late source 409 cannot reopen the modal').toBeNull();
  expect(sourcePuts, 'the source received no additional PUT').toBe(putsBeforeCopy);

  // No over-suppression: a genuine new conflict on the copy still opens the modal.
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Copy edit' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  // Back on the original, its genuine conflict boundary is re-armed.
  await fireEvent.click(screen.getByTestId('conflict-reload'));
  await waitFor(() => expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull(), { timeout: 4000 });
  component.$set({ currentFile: cloudCurrentFile() });
  await tick();
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Latest server text'), { timeout: 4000 });
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Source edit' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
});

test('Cloud: save-as-copy route failure restores the explicit dirty conflict without a source PUT', async () => {
  installCloudRuntime();
  let gets = 0;
  let sourcePuts = 0;
  let copyGets = 0;
  installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: gets === 1 ? cloudNote() : cloudNote({ content: 'Latest server text', version: 'v2' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      sourcePuts += 1;
      if (sourcePuts === 1) return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
      return jsonResponse({ note: cloudNote({ content: 'Alpha draft', version: 'v3' }) });
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      return jsonResponse({ note: cloudNote({ id: CLOUD_UUID_COPY, path: body.path, name: 'Alpha (conflict copy)', content: body.content, version: 'v3' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID_COPY}` && method === 'GET') {
      copyGets += 1;
      return jsonResponse({ message: 'boom' }, false, 500);
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  const { component } = render(Editor, { currentFile: cloudCurrentFile() });
  const navigated = [];
  component.$on('navigate', (event) => navigated.push(event.detail));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  const putsBeforeCopy = sourcePuts;
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });

  component.$set({ currentFile: cloudCopyFile('Work/Alpha (conflict copy).md', 'Alpha (conflict copy).md', 'v3') });
  await tick();
  await waitFor(() => expect(copyGets).toBe(1), { timeout: 4000 });
  // The failed copy route restores the explicit dirty conflict — and never writes the source.
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
  await fireEvent.click(screen.getByTestId('conflict-merge'));
  expect(screen.getByTestId('conflict-latest').textContent, 'the restored conflict keeps the latest server text').toContain('Latest server text');
  expect(screen.getByTestId('conflict-merged-text').value, 'the restored conflict keeps the dirty local text').toContain('Alpha draft');
  expect(sourcePuts, 'route failure never writes the source').toBe(putsBeforeCopy);
});

test('Cloud: save-as-copy handoff keeps the raw source read-only under the pending banner', async () => {
  installCloudRuntime();
  const html = '<div class="note">hello</div>\n<script>alert(1)</script>';
  let gets = 0;
  let sourcePuts = 0;
  const posts = [];
  const { calls } = installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      return jsonResponse({ note: cloudNote({ content: gets === 1 ? html : 'Latest server text', version: gets === 1 ? 'v1' : 'v2' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      sourcePuts += 1;
      return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return jsonResponse({ note: cloudNote({ id: CLOUD_UUID_COPY, path: body.path, name: 'Alpha (conflict copy)', content: body.content, version: 'v3' }) });
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  const { component } = render(Editor, { currentFile: cloudCurrentFile() });
  const navigated = [];
  component.$on('navigate', (event) => navigated.push(event.detail));
  const raw = await screen.findByTestId('raw-source');
  expect(raw.value, 'the HTML note opens in source mode').toContain('<script>alert(1)</script>');
  expect(raw.readOnly, 'outside the handoff the raw source stays editable').toBe(false);

  // A dirty edit and a stale save open the explicit conflict on the raw surface.
  await fireEvent.input(raw, { target: { value: `${html}\nLOCAL EDIT` } });
  await fireEvent.keyDown(raw, { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
  expect(sourcePuts, 'the only source PUT is the refused stale save').toBe(1);
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });
  expect(posts[0].content, 'the copy carries the dirty text').toContain('LOCAL EDIT');

  // The handoff holds the raw surface read-only and says why; nothing writes the original.
  expect(screen.getByTestId('cloud-copy-pending'), 'the pending banner explains the pause').toBeTruthy();
  expect(screen.getByTestId('raw-source').readOnly, 'the raw source is read-only during the handoff').toBe(true);
  expect(screen.queryByTestId('cloud-conflict-modal'), 'no early modal during the handoff').toBeNull();
  await fireEvent.input(raw, { target: { value: 'TYPED DURING HANDOFF' } });
  await fireEvent.keyDown(raw, { key: 's', ctrlKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sourcePuts, 'no automatic source write during the handoff').toBe(1);
  expect(posts.length, 'no automatic copy retry during the handoff').toBe(1);
  expect(calls.filter((call) => call.method === 'PUT' && call.url.includes(CLOUD_UUID)).length).toBe(1);
});

test('Cloud: restored conflict refreshes the latest pane and merges against the newest version', async () => {
  installCloudRuntime();
  let gets = 0;
  const puts = [];
  installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'GET') {
      gets += 1;
      if (gets === 1) return jsonResponse({ note: cloudNote({ content: 'Alpha body', version: 'v1' }) });
      if (gets === 2) return jsonResponse({ note: cloudNote({ content: 'Server v2', version: 'v2' }) });
      return jsonResponse({ note: cloudNote({ content: 'Server v3', version: 'v3' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID}` && method === 'PUT') {
      const body = JSON.parse(String(init.body));
      puts.push(body);
      if (puts.length === 1) return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
      return jsonResponse({ note: cloudNote({ content: body.content, version: 'v4' }) });
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      return jsonResponse({ note: cloudNote({ id: CLOUD_UUID_COPY, path: body.path, name: 'Alpha (conflict copy)', content: body.content, version: 'v3' }) });
    }
    if (url === `/api/cloud/notes/${CLOUD_UUID_COPY}` && method === 'GET') {
      return jsonResponse({ message: 'boom' }, false, 500);
    }
    return jsonResponse({ message: `Unhandled: ${method} ${url}` }, false, 404);
  });

  const { component } = render(Editor, { currentFile: cloudCurrentFile() });
  const navigated = [];
  component.$on('navigate', (event) => navigated.push(event.detail));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });

  component.$set({ currentFile: cloudCopyFile('Work/Alpha (conflict copy).md', 'Alpha (conflict copy).md', 'v3') });
  await tick();
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await fireEvent.click(screen.getByTestId('conflict-merge'));
  await waitFor(() => expect(screen.getByTestId('conflict-latest').textContent).toContain('Server v3'), { timeout: 4000 });
  expect(screen.getByTestId('conflict-merged-text').value).toBe('Alpha draft');

  await fireEvent.input(screen.getByTestId('conflict-merged-text'), { target: { value: 'Merged v3 + draft' } });
  await fireEvent.click(screen.getByTestId('conflict-submit-merge'));
  await waitFor(() => expect(puts.length).toBe(2), { timeout: 4000 });
  expect(puts[1].baseVersion).toBe('v3');
  expect(puts[1].content).toBe('Merged v3 + draft');
});
