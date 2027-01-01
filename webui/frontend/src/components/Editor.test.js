import { get } from 'svelte/store';
import { trashedNotice } from '../lib/trash-undo.js';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { editorAction, focusNoteBody, outlineHidden, menuState, quietMode } from '../stores.js';
import { noteMode } from '../lib/note-mode.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Editor from './Editor.svelte';
import { locale, uiText } from '../lib/strings.js';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';

vi.mock('./RichEditor.svelte', async () => ({
  default: (await import('./__mocks__/RichEditorStub.svelte')).default,
}));

const CLOUD_UUID = '123e4567-e89b-42d3-a456-426614174000';
const CLOUD_UUID_B = '123e4567-e89b-42d3-a456-426614174001';
const CLOUD_UUID_COPY = '123e4567-e89b-42d3-a456-426614174099';
const CLOUD_CAPS = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

function jsonResponse(data, ok = true, status = ok ? 200 : 404) {
  return {
    ok,
    status,
    async json() { return data; },
    async text() { return JSON.stringify(data); },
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

function cloudCurrentFile(overrides = {}) {
  const id = overrides.id ?? CLOUD_UUID;
  const portablePath = overrides.portablePath ?? 'Work/Alpha.md';
  const name = overrides.name ?? `${portablePath.split('/').pop()}`;
  const path = overrides.path ?? `notes/${portablePath}`;
  return {
    path,
    name,
    isDir: false,
    id,
    portablePath,
    ref: { id, path, portablePath, name: name.replace(/\.md$/i, ''), version: overrides.version ?? 'v1' },
    ...overrides,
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

function installCloudRuntime(capabilities = CLOUD_CAPS) {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities }));
}

function createDefaultCloudResponses(noteOverrides = {}, extra = {}) {
  const note = cloudNote(noteOverrides);
  const id = note.id;
  return {
    [`GET /api/cloud/notes/${id}`]: () => jsonResponse({ note }),
    [`GET /api/cloud/notes/${id}/backlinks`]: () => jsonResponse([
      { id: CLOUD_UUID_B, name: 'Beta', path: 'notes/Beta.md', type: 'backlink' },
      { id: CLOUD_UUID_COPY, name: 'Gamma', path: 'notes/Gamma.md', type: 'mention' },
    ]),
    [`GET /api/cloud/notes/${id}/unlinked-mentions`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${id}/neighbors`]: () => jsonResponse({ nodes: [], edges: [], backlinks: [], outgoing: [], related: [] }),
    [`GET /api/cloud/notes/${id}/comments`]: () => jsonResponse({ comments: [] }),
    ...extra,
  };
}

function installFetchMap(routes) {
  return installCloudFetch((url, method, init) => {
    const key = `${method} ${url}`;
    const handler = routes[key] ?? routes[url];
    if (handler !== undefined) return typeof handler === 'function' ? handler(init) : handler;
    return jsonResponse({ message: `Unhandled request: ${key}` }, false, 404);
  });
}

beforeEach(() => {
  locale.set('en');
  noteMode.set('rich');
  quietMode.set(false);
  outlineHidden.set(false);
  editorAction.set(null);
  trashedNotice.set(null);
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

test('Editor загружает Cloud заметку, показывает теги и связанные заметки', async () => {
  installFetchMap(createDefaultCloudResponses({
    title: 'Alpha Note',
    tags: ['alpha'],
    content: '---\ntitle: Alpha Note\ntags: [alpha]\n---\n\nAlpha body',
  }));

  const fileOpenedHandler = vi.fn();
  const componentNavigateHandler = vi.fn();
  render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { fileOpened: fileOpenedHandler, navigate: componentNavigateHandler },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha Note')).toBeTruthy());
  expect(screen.getByTestId('rich-editor-input').value).toContain('Alpha body');
  expect(screen.getByTestId('property-tags-button').getAttribute('aria-label')).toContain('#alpha');
  await fireEvent.click(await screen.findByTestId('property-related-button'));
  const related = await screen.findByTestId('property-panel');
  expect(within(related).getByText(uiText.editor.localNavigation)).toBeTruthy();
  expect(within(related).getByText('Beta')).toBeTruthy();
  expect(within(related).getByText('Gamma')).toBeTruthy();
  await fireEvent.click(within(related).getByRole('button', { name: /Beta/ }));
  expect(componentNavigateHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.objectContaining({ path: 'notes/Beta.md', name: 'Beta', isDir: false }),
  }));
  expect(fileOpenedHandler).toHaveBeenCalled();
});

test('Editor сообщает меню, что показывает: заметка открыта и режим фокуса включён', async () => {
  installFetchMap(createDefaultCloudResponses());
  const { rerender } = render(Editor, {
    currentFile: cloudCurrentFile(),
    editorCommand: null,
  });

  await waitFor(() => expect(get(menuState).hasNote).toBe(true));
  await rerender({ editorCommand: { kind: 'focus', id: 1 } });
  await waitFor(() => expect(get(menuState).focus).toBe(true));
});

test('Editor показывает breadcrumb папки в шапке заметки', async () => {
  installFetchMap(createDefaultCloudResponses({
    title: 'Alpha Note',
    tags: ['release'],
    content: '---\ntitle: Alpha Note\ntags: [release]\n---\n\nAlpha body',
  }));
  render(Editor, { currentFile: cloudCurrentFile() });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha Note')).toBeTruthy());
  const folderButton = screen.getByTestId('property-category-button');
  expect(folderButton.textContent).toContain('Work');
  expect(folderButton.textContent).not.toContain('Alpha');
  expect(screen.getByTestId('property-tags-button').getAttribute('aria-label')).toContain('#release');
});

test('Editor выполняет команду вида из нативного меню', async () => {
  installFetchMap(createDefaultCloudResponses());
  const { rerender } = render(Editor, { currentFile: cloudCurrentFile() });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  await rerender({ editorCommand: { kind: 'focus', id: 1 } });
  await waitFor(() => expect(screen.getByTestId('exit-focus')).toBeTruthy());
});

test('Editor позволяет перекрасить открытую заметку через Cloud API', async () => {
  const { calls } = installFetchMap(createDefaultCloudResponses(
    { color: '#fabd2f' },
    { [`POST /api/cloud/notes/${CLOUD_UUID}/color`]: () => jsonResponse({ color: '#4d8f75' }) },
  ));
  const colorChangedHandler = vi.fn();
  render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { noteColorChanged: colorChangedHandler },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  expect(screen.getByTestId('editor-shell').getAttribute('style')).toContain('--note-accent: #fabd2f');
  await fireEvent.click(screen.getByTestId('editor-more'));
  await fireEvent.click(screen.getByRole('menuitem', { name: uiText.editor.noteColor }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor('#4d8f75') }));

  await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === `/api/cloud/notes/${CLOUD_UUID}/color`)).toBe(true));
  await waitFor(() => expect(colorChangedHandler).toHaveBeenCalledWith(expect.objectContaining({
    detail: { path: 'notes/Work/Alpha.md', color: '#4d8f75' },
  })));
  await waitFor(() => expect(screen.getByTestId('editor-shell').getAttribute('style')).toContain('--note-accent: #4d8f75'));
});

test('Editor сохраняет текущую поверхность при переходе на другую заметку', async () => {
  const betaRead = deferred();
  const { calls } = installFetchMap({
    ...createDefaultCloudResponses({ content: 'Alpha body' }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => betaRead.promise,
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/backlinks`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/unlinked-mentions`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/neighbors`]: () => jsonResponse({ nodes: [], edges: [], backlinks: [], outgoing: [], related: [] }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/comments`]: () => jsonResponse({ comments: [] }),
  });

  const { rerender } = render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');
  expect(editorInput.value).toBe('Alpha body');

  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
  await tick();
  await waitFor(() => expect(calls.some((c) => c.url === `/api/cloud/notes/${CLOUD_UUID_B}`)).toBe(true));
  expect(editorInput.value).toBe('Alpha body');

  betaRead.resolve(jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Beta.md', name: 'Beta', content: 'Beta body' }) }));
  await waitFor(() => expect(editorInput.value).toBe('Beta body'));
  await waitFor(() => expect(screen.getByDisplayValue('Beta')).toBeTruthy());
});

test('Editor не пересоздаёт панели при переходе на другую заметку и блокирует их на время загрузки', async () => {
  const betaRead = deferred();
  const { calls } = installFetchMap({
    ...createDefaultCloudResponses({ content: 'Alpha body' }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => betaRead.promise,
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/backlinks`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/unlinked-mentions`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/neighbors`]: () => jsonResponse({ nodes: [], edges: [], backlinks: [], outgoing: [], related: [] }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/comments`]: () => jsonResponse({ comments: [] }),
  });

  const { rerender } = render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const properties = screen.getByTestId('note-properties');

  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
  await tick();
  await waitFor(() => expect(calls.some((c) => c.url === `/api/cloud/notes/${CLOUD_UUID_B}`)).toBe(true));
  expect(screen.getByTestId('note-properties')).toBe(properties);
  expect(properties.inert).toBe(true);

  betaRead.resolve(jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Beta.md', name: 'Beta', content: 'Beta body' }) }));
  await waitFor(() => expect(screen.getByDisplayValue('Beta')).toBeTruthy());
  expect(screen.getByTestId('note-properties')).toBe(properties);
  expect(Boolean(properties.inert)).toBe(false);
});

test('Editor блокирует панель свойств и не показывает редактор до загрузки первой заметки', async () => {
  const body = deferred();
  installFetchMap({
    [`GET /api/cloud/notes/${CLOUD_UUID}`]: () => body.promise,
    [`GET /api/cloud/notes/${CLOUD_UUID}/backlinks`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID}/unlinked-mentions`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID}/neighbors`]: () => jsonResponse({ nodes: [], edges: [], backlinks: [], outgoing: [], related: [] }),
    [`GET /api/cloud/notes/${CLOUD_UUID}/comments`]: () => jsonResponse({ comments: [] }),
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  expect(screen.queryByTestId('rich-editor-input')).toBeNull();
  expect(screen.getByTestId('note-properties').inert).toBe(true);

  body.resolve(jsonResponse({ note: cloudNote() }));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input')).toBeTruthy());
  await waitFor(() => expect(Boolean(screen.getByTestId('note-properties').inert)).toBe(false));
});

test('Editor открывает заметку снова после возврата на текущую, пока та грузилась', async () => {
  let betaRequests = 0;
  const firstBeta = deferred();
  installFetchMap({
    ...createDefaultCloudResponses({ content: 'Alpha body' }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => {
      betaRequests += 1;
      if (betaRequests === 1) return firstBeta.promise;
      return jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Beta.md', name: 'Beta', content: 'Beta body' }) });
    },
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/backlinks`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/unlinked-mentions`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/neighbors`]: () => jsonResponse({ nodes: [], edges: [], backlinks: [], outgoing: [], related: [] }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/comments`]: () => jsonResponse({ comments: [] }),
  });

  const { rerender } = render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
  await tick();
  await waitFor(() => expect(betaRequests).toBe(1));

  await rerender({ currentFile: cloudCurrentFile() });
  await tick();
  firstBeta.resolve(jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Beta.md', name: 'Beta', content: 'Beta body' }) }));
  await waitFor(() => expect(Boolean(screen.getByTestId('note-properties').inert)).toBe(false));

  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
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

test('Editor в Cloud держит структуру скрытой по умолчанию и открывает её по кнопке', async () => {
  const restore = wideWindowMedia();
  try {
    installFetchMap(createDefaultCloudResponses({ content: '# Alpha\n\n## One\n\n## Two\n\nBody' }));
    render(Editor, { currentFile: cloudCurrentFile() });
    await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
    const toggle = screen.getByTestId('outline-toggle');
    expect(screen.getByTestId('outline-panel').className).toContain('lg:hidden');

    await fireEvent.click(toggle);
    expect(screen.getByTestId('outline-panel').className).toContain('lg:flex');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.click(toggle);
    expect(screen.getByTestId('outline-panel').className).toContain('lg:hidden');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  } finally {
    restore();
  }
});

test('Editor переименовывает вложение и обновляет markdown-ссылку', async () => {
  const { calls } = installFetchMap(createDefaultCloudResponses(
    { content: '![old](_attachments/old.webp)' },
    {
      'POST /api/cloud/attachments/rename': () => jsonResponse({
        path: 'notes/_attachments/new.webp',
        relativePath: '_attachments/new.webp',
        name: 'new.webp',
        oldPath: 'notes/_attachments/old.webp',
        oldRelativePath: '_attachments/old.webp',
      }),
      [`PUT /api/cloud/notes/${CLOUD_UUID}`]: (init) => jsonResponse({
        note: cloudNote({ content: JSON.parse(String(init.body)).content, version: 'v2' }),
      }),
    },
  ));

  render(Editor, { currentFile: cloudCurrentFile() });
  const image = await waitFor(() => {
    const node = document.querySelector('img[data-attachment-path]');
    expect(node).toBeTruthy();
    return node;
  });
  await fireEvent.click(image);
  const input = await waitFor(() => screen.getByDisplayValue('old.webp'));
  await fireEvent.input(input, { target: { value: 'new.webp' } });
  await fireEvent.click(screen.getByText(uiText.editor.renameImage));

  await waitFor(() => expect(calls.some((c) => c.url === '/api/cloud/attachments/rename' && c.method === 'POST')).toBe(true));
  const renameCall = calls.find((c) => c.url === '/api/cloud/attachments/rename');
  expect(JSON.parse(String(renameCall.body))).toEqual({
    path: 'notes/Work/_attachments/old.webp',
    newName: 'new.webp',
  });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toContain('![new](_attachments/new.webp)'));
  await waitFor(() => expect(calls.some((c) => c.url === `/api/cloud/notes/${CLOUD_UUID}` && c.method === 'PUT')).toBe(true));
});

test('Editor удаляет заметку через Cloud API', async () => {
  const { calls } = installFetchMap(createDefaultCloudResponses(
    {},
    { [`DELETE /api/cloud/notes/${CLOUD_UUID}`]: () => jsonResponse({ deleted: true, id: CLOUD_UUID }) },
  ));
  const deletedHandler = vi.fn();
  render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { fileDeleted: deletedHandler },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  editorAction.set('delete');
  await tick();

  await waitFor(() => expect(deletedHandler).toHaveBeenCalledTimes(1));
  expect(calls.some((c) => c.method === 'DELETE' && c.url === `/api/cloud/notes/${CLOUD_UUID}`)).toBe(true);
  expect(get(trashedNotice).notes).toEqual([{ path: 'notes/Work/Alpha.md', name: 'Alpha', pinned: false }]);
});

test('Editor не перетирает новые правки после завершения autosave', async () => {
  const saveResolve = deferred();
  let fileLoadCount = 0;
  const { calls } = installFetchMap({
    ...createDefaultCloudResponses(),
    [`GET /api/cloud/notes/${CLOUD_UUID}`]: () => {
      fileLoadCount += 1;
      return jsonResponse({ note: cloudNote({ content: fileLoadCount === 1 ? 'Initial body' : 'Server copy after save' }) });
    },
    [`PUT /api/cloud/notes/${CLOUD_UUID}`]: () => saveResolve.promise,
  });

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');
  expect(editorInput.value).toBe('Initial body');

  vi.useFakeTimers();
  await fireEvent.input(editorInput, { target: { value: 'First edit' } });
  await vi.advanceTimersByTimeAsync(1500);
  await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === `/api/cloud/notes/${CLOUD_UUID}`)).toBe(true));

  await fireEvent.input(editorInput, { target: { value: 'Second edit' } });
  saveResolve.resolve(jsonResponse({ note: cloudNote({ content: 'First edit', version: 'v2' }) }));
  await tick();
  await Promise.resolve();
  await tick();

  expect(editorInput.value).toBe('Second edit');
  expect(fileLoadCount).toBe(1);
});

test('Editor сохраняет последнюю правку по интервалу даже при непрерывном вводе', async () => {
  const { calls } = installFetchMap(createDefaultCloudResponses(
    { content: 'Initial body' },
    {
      [`PUT /api/cloud/notes/${CLOUD_UUID}`]: (init) => jsonResponse({
        note: cloudNote({ content: JSON.parse(String(init.body)).content, version: 'v2' }),
      }),
    },
  ));

  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');

  vi.useFakeTimers();
  await fireEvent.input(editorInput, { target: { value: 'First edit' } });
  await vi.advanceTimersByTimeAsync(800);
  await fireEvent.input(editorInput, { target: { value: 'Second edit' } });
  await vi.advanceTimersByTimeAsync(700);

  await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === `/api/cloud/notes/${CLOUD_UUID}`)).toBe(true));
  const putCall = calls.find((c) => c.method === 'PUT');
  expect(JSON.parse(String(putCall.body)).content).toBe('Second edit');
});

test('Editor сохраняет старую заметку при быстром переключении во время autosave', async () => {
  const saveAlpha = deferred();
  const { calls } = installFetchMap({
    ...createDefaultCloudResponses({ content: 'Alpha initial' }),
    [`PUT /api/cloud/notes/${CLOUD_UUID}`]: () => saveAlpha.promise,
    [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Beta.md', name: 'Beta', content: 'Beta body' }) }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/backlinks`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/unlinked-mentions`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/neighbors`]: () => jsonResponse({ nodes: [], edges: [], backlinks: [], outgoing: [], related: [] }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/comments`]: () => jsonResponse({ comments: [] }),
  });

  const { rerender } = render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');

  await fireEvent.input(editorInput, { target: { value: 'Alpha edit before switch' } });
  await fireEvent.keyDown(editorInput, { key: 's', ctrlKey: true });
  await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === `/api/cloud/notes/${CLOUD_UUID}`)).toBe(true));

  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
  await tick();
  expect(editorInput.value).toBe('Alpha edit before switch');

  saveAlpha.resolve(jsonResponse({ note: cloudNote({ content: 'Alpha edit before switch', version: 'v2' }) }));
  await waitFor(() => expect(editorInput.value).toBe('Beta body'));
  expect(calls.some((c) => c.method === 'PUT' && c.url === `/api/cloud/notes/${CLOUD_UUID_B}`)).toBe(false);
});

test('Editor не теряет черновик, если сохранение перед переключением не удалось', async () => {
  const { calls } = installFetchMap({
    ...createDefaultCloudResponses({ content: 'Alpha initial' }),
    [`PUT /api/cloud/notes/${CLOUD_UUID}`]: () => jsonResponse({ detail: 'disk full', code: 'disk_full' }, false, 507),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Beta.md', name: 'Beta', content: 'Beta body', version: 'v2' }) }),
  });

  const { rerender } = render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.input(editorInput, { target: { value: 'Unsaved Alpha draft' } });
  await fireEvent.keyDown(editorInput, { key: 's', ctrlKey: true });
  await waitFor(() => expect(within(screen.getByTestId('save-line')).getByRole('button', { name: uiText.editor.retry })).toBeTruthy());

  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
  await tick();
  expect(editorInput.value).toBe('Unsaved Alpha draft');
  expect(calls.some((c) => c.url === `/api/cloud/notes/${CLOUD_UUID_B}`)).toBe(false);
});

test('Editor не применяет результат смены цвета к новой заметке после переключения', async () => {
  const saveAlpha = deferred();
  const colorSave = deferred();
  const { calls } = installFetchMap({
    ...createDefaultCloudResponses({ color: '#fabd2f' }),
    [`PUT /api/cloud/notes/${CLOUD_UUID}`]: () => saveAlpha.promise,
    [`POST /api/cloud/notes/${CLOUD_UUID}/color`]: () => colorSave.promise,
    [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Beta.md', name: 'Beta', content: 'Beta body', color: '#8ec07c' }) }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/backlinks`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/unlinked-mentions`]: () => jsonResponse([]),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/neighbors`]: () => jsonResponse({ nodes: [], edges: [], backlinks: [], outgoing: [], related: [] }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}/comments`]: () => jsonResponse({ comments: [] }),
  });

  const colorChangedHandler = vi.fn();
  const { rerender } = render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { noteColorChanged: colorChangedHandler },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');

  vi.useFakeTimers();
  await fireEvent.input(editorInput, { target: { value: 'Alpha edit while recoloring' } });
  await vi.advanceTimersByTimeAsync(1500);
  await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === `/api/cloud/notes/${CLOUD_UUID}`)).toBe(true));
  vi.useRealTimers();

  await fireEvent.click(screen.getByTestId('editor-more'));
  await fireEvent.click(screen.getByRole('menuitem', { name: uiText.editor.noteColor }));
  await fireEvent.click(screen.getByRole('button', { name: uiText.app.board.applyColor('#3d7d82') }));
  await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === `/api/cloud/notes/${CLOUD_UUID}/color`)).toBe(true));

  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
  await tick();
  expect(screen.getByDisplayValue('Alpha')).toBeTruthy();
  saveAlpha.resolve(jsonResponse({ note: cloudNote({ content: 'Alpha edit while recoloring', version: 'v2' }) }));
  colorSave.resolve(jsonResponse({ color: '#3d7d82' }));
  await waitFor(() => expect(screen.getByDisplayValue('Beta')).toBeTruthy());

  expect(colorChangedHandler).not.toHaveBeenCalled();
  expect(screen.getByTestId('editor-shell').getAttribute('style')).toContain('--note-accent: #8ec07c');
});

test('Editor не очищает текущую поверхность, если следующая заметка удалена во время загрузки', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { calls } = installFetchMap({
    ...createDefaultCloudResponses({ content: 'Alpha body' }),
    [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => jsonResponse({ detail: 'Not found' }, false, 404),
  });

  const deletedHandler = vi.fn();
  const { rerender } = render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { fileDeleted: deletedHandler },
  });

  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());
  const editorInput = screen.getByTestId('rich-editor-input');
  await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Beta.md', name: 'Beta.md' }) });
  await tick();

  await waitFor(() => expect(deletedHandler).toHaveBeenCalledTimes(1));
  expect(editorInput.value).toBe('Alpha body');
  expect(calls.filter((c) => c.url === `/api/cloud/notes/${CLOUD_UUID_B}`).length).toBe(1);
});

test('переключатель показывает файл и возвращает заметку, а режим чтения стоит отдельно', async () => {
  const saved = [];
  installFetchMap(createDefaultCloudResponses(
    { content: 'Строка один\n\n- [x] Сделано\n- [ ] Ждёт\n' },
    {
      [`PUT /api/cloud/notes/${CLOUD_UUID}`]: (init) => {
        saved.push(init);
        return jsonResponse({ note: cloudNote({ content: JSON.parse(String(init.body)).content, version: 'v2' }) });
      },
      'PUT /api/cloud/preferences': () => jsonResponse({}),
    },
  ));

  vi.useFakeTimers();
  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input')).toBeTruthy());

  await fireEvent.click(screen.getByTestId('editor-more'));
  const menu = screen.getByTestId('editor-more-menu');
  const toggle = within(menu).getByTestId('toggle-raw-mode');
  const focus = within(menu).getByTestId('toggle-focus-mode');
  expect(toggle.textContent).toContain(uiText.editor.rawMode);
  expect(toggle.compareDocumentPosition(focus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByTestId('raw-source')).toBeNull();

  await fireEvent.click(toggle);
  const raw = await screen.findByTestId('raw-source');
  expect(raw.value).toContain('- [x] Сделано');
  expect(screen.queryByTestId('rich-editor-input')).toBeNull();

  await fireEvent.input(raw, { target: { value: 'Правка из исходника\n' } });
  await waitFor(() => expect(screen.getByTestId('raw-source').value).toBe('Правка из исходника\n'));

  await fireEvent.click(screen.getByTestId('editor-more'));
  await fireEvent.click(screen.getByTestId('toggle-raw-mode'));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input')).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Правка из исходника\n'));

  await vi.advanceTimersByTimeAsync(1600);
  await waitFor(() => expect(saved.length).toBeGreaterThan(0));
  expect(JSON.parse(String(saved.at(-1).body)).content).toContain('Правка из исходника');
  vi.useRealTimers();
});

test('окошко свойств открывается по кнопке шапки и закрывается по Escape', async () => {
  installFetchMap(createDefaultCloudResponses({
    title: 'Alpha',
    tags: ['alpha'],
    content: '---\ntitle: Alpha\ntags: [alpha]\n---\n\nAlpha body',
  }));
  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

  const tagsButton = screen.getByTestId('property-tags-button');
  expect(screen.queryByTestId('property-panel')).toBeNull();
  await fireEvent.click(tagsButton);
  expect(screen.getByTestId('property-panel').getAttribute('data-panel')).toBe('tags');
  expect(tagsButton.getAttribute('aria-expanded')).toBe('true');

  await fireEvent.click(screen.getByTestId('property-due-button'));
  expect(screen.getByTestId('property-panel').getAttribute('data-panel')).toBe('due');

  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByTestId('property-panel')).toBeNull();
  expect(screen.getByTestId('property-due-button').getAttribute('aria-expanded')).toBe('false');
});

test('экспорт открывается окошком и предлагает Markdown, HTML, текст и PDF', async () => {
  installFetchMap(createDefaultCloudResponses());
  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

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

test('Editor называет причину отказа в надписи, а не одну строку на все случаи', async () => {
  installFetchMap(createDefaultCloudResponses(
    {},
    { [`PUT /api/cloud/notes/${CLOUD_UUID}`]: () => jsonResponse({ detail: 'File is in trash' }, false, 410) },
  ));
  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.input(editorInput, { target: { value: 'Changed' } });
  await waitFor(() => expect(within(screen.getByTestId('save-line')).getByRole('button', { name: uiText.editor.retry })).toBeTruthy(), { timeout: 4000 });
  expect(screen.getByTestId('save-line').textContent).toContain(uiText.editor.saveFailedReason(410));
});

test('Editor называет 403 по коду ответа, а не винит путь', async () => {
  installFetchMap(createDefaultCloudResponses(
    {},
    { [`PUT /api/cloud/notes/${CLOUD_UUID}`]: () => jsonResponse({ detail: 'Origin not allowed', code: 'origin' }, false, 403) },
  ));
  render(Editor, { currentFile: cloudCurrentFile() });
  await waitFor(() => expect(screen.getByDisplayValue('Alpha')).toBeTruthy());

  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.input(editorInput, { target: { value: 'Changed' } });
  await waitFor(() => expect(within(screen.getByTestId('save-line')).getByRole('button', { name: uiText.editor.retry })).toBeTruthy(), { timeout: 4000 });
  const label = screen.getByTestId('save-line').textContent;
  expect(label).toContain(uiText.editor.saveFailedReason(403, 'origin'));
  expect(label).not.toContain(uiText.editor.saveFailedReason(403));
});

// --- Cloud: the vault contract and the explicit stale-write boundary (Task 6) ---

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
  const readsBefore = calls.filter((call) => call.method === 'GET').length;

  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });

  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-reload').disabled).toBe(false));
  expect(calls.filter((call) => call.method === 'GET').length, 'the latest snapshot was fetched once').toBe(readsBefore + 1);
  expect(puts, 'exactly one refused write, no automatic retry').toBe(1);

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

  const navigated = [];
  render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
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
  ]);
  expect(posts[1].content).toBe('Alpha draft');
  expect(navigated[0].id).toBe(CLOUD_UUID_COPY);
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
      puts.push(body);
      if (puts.length === 1) return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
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
  expect(screen.getByTestId('conflict-latest').textContent).toBe('Latest server text');
  const merged = screen.getByTestId('conflict-merged-text');
  expect(merged.value).toBe('Alpha draft');
  await fireEvent.input(merged, { target: { value: 'Merged by hand' } });
  expect(puts.length).toBe(1);

  await fireEvent.click(screen.getByTestId('conflict-submit-merge'));
  await waitFor(() => expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull(), { timeout: 4000 });
  expect(puts.length).toBe(2);
  expect(puts[1].content).toBe('Merged by hand');
  expect(puts[1].baseVersion).toBe('v2');
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Merged by hand'));
});

test('Cloud: второй 409 на submit обновляет latest и оставляет модал открытым', async () => {
  installCloudRuntime();
  let gets = 0;
  let puts = 0;
  installCloudFetch((url, method) => {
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
  expect(puts).toBe(2);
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
  expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha draft');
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
  expect(raw.value).toContain('<script>alert(1)</script>');
  expect(screen.getByTestId('raw-html-notice')).toBeTruthy();
  expect(document.querySelector('#editor-shell script, [data-testid="editor-shell"] script')).toBeNull();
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

  const navigated = [];
  const { rerender } = render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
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
  expect(posts[0].content).toBe('Alpha draft');
  expect(navigated[0].id).toBe(CLOUD_UUID_COPY);

  await rerender({ currentFile: cloudCopyFile('Work/Alpha (conflict copy).md', 'Alpha (conflict copy).md', 'v3') });
  await tick();
  await waitFor(() => expect(calls.some((call) => call.url === `/api/cloud/notes/${CLOUD_UUID_COPY}` && call.method === 'GET')).toBe(true), { timeout: 4000 });

  expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull();
  expect(screen.getByTestId('cloud-copy-pending')).toBeTruthy();
  expect(screen.getByTestId('rich-editor-input').readOnly).toBe(true);
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft v2' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha draft');
  expect(calls.slice(callsAtClick).filter((call) => call.method === 'PUT' && call.url.includes(CLOUD_UUID))).toEqual([]);

  copyRead.resolve(jsonResponse({ note: cloudNote({ id: CLOUD_UUID_COPY, path: 'Work/Alpha (conflict copy).md', name: 'Alpha (conflict copy)', content: 'Alpha draft', version: 'v3' }) }));
  await waitFor(() => expect(screen.queryByTestId('cloud-copy-pending')).toBeNull());
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').readOnly).toBe(false));
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha draft'));
  await waitFor(() => expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull());

  lateSourcePut.resolve(jsonResponse({ code: 'note_changed', currentVersion: 'v9' }, false, 409));
  await tick();
  expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull();
  expect(sourcePuts).toBe(putsBeforeCopy);

  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Copy edit' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  await fireEvent.click(screen.getByTestId('conflict-reload'));
  await waitFor(() => expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull(), { timeout: 4000 });
  await rerender({ currentFile: cloudCurrentFile() });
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

  const navigated = [];
  const { rerender } = render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  const putsBeforeCopy = sourcePuts;
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });

  await rerender({ currentFile: cloudCopyFile('Work/Alpha (conflict copy).md', 'Alpha (conflict copy).md', 'v3') });
  await tick();
  await waitFor(() => expect(copyGets).toBe(1), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
  await fireEvent.click(screen.getByTestId('conflict-merge'));
  expect(screen.getByTestId('conflict-latest').textContent).toContain('Latest server text');
  expect(screen.getByTestId('conflict-merged-text').value).toContain('Alpha draft');
  expect(sourcePuts).toBe(putsBeforeCopy);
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

  const navigated = [];
  render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
  const raw = await screen.findByTestId('raw-source');
  expect(raw.value).toContain('<script>alert(1)</script>');
  expect(raw.readOnly).toBe(false);

  await fireEvent.input(raw, { target: { value: `${html}\nLOCAL EDIT` } });
  await fireEvent.keyDown(raw, { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
  expect(sourcePuts).toBe(1);
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });
  expect(posts[0].content).toContain('LOCAL EDIT');

  expect(screen.getByTestId('cloud-copy-pending')).toBeTruthy();
  expect(screen.getByTestId('raw-source').readOnly).toBe(true);
  expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull();
  await fireEvent.input(raw, { target: { value: 'TYPED DURING HANDOFF' } });
  await fireEvent.keyDown(raw, { key: 's', ctrlKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sourcePuts).toBe(1);
  expect(posts.length).toBe(1);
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

  const navigated = [];
  const { rerender } = render(Editor, {
    props: { currentFile: cloudCurrentFile() },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(screen.getByTestId('rich-editor-input'), { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));

  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });

  await rerender({ currentFile: cloudCopyFile('Work/Alpha (conflict copy).md', 'Alpha (conflict copy).md', 'v3') });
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

function mockPhoneMatchMedia(matches = true) {
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query) => ({
      matches: query === '(max-width: 639px)' ? matches : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  return () => {
    if (original) Object.defineProperty(window, 'matchMedia', original);
    else delete window.matchMedia;
  };
}

test('на телефоне существующая заметка открывается в режиме чтения и редактируется только по кнопке Edit/Done', async () => {
  const restoreMedia = mockPhoneMatchMedia(true);
  try {
    installCloudRuntime();
    installFetchMap({
      [`GET /api/cloud/notes/${CLOUD_UUID}`]: () => jsonResponse({ note: cloudNote({ id: CLOUD_UUID, path: 'Work/Alpha.md', name: 'Alpha', content: 'Alpha body' }) }),
      [`GET /api/cloud/notes/${CLOUD_UUID_B}`]: () => jsonResponse({ note: cloudNote({ id: CLOUD_UUID_B, path: 'Work/Beta.md', name: 'Beta', content: 'Beta body' }) }),
    });

    const { rerender } = render(Editor, {
      props: { currentFile: cloudCurrentFile({ id: CLOUD_UUID, portablePath: 'Work/Alpha.md', name: 'Alpha.md' }) },
    });

    await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
    expect(screen.getByTestId('rich-editor-input').readOnly).toBe(true);
    expect(screen.getByDisplayValue('Alpha').readOnly).toBe(true);
    const toggleBtn = screen.getByTestId('mobile-edit-toggle');
    expect(toggleBtn.getAttribute('aria-label')).toBe('Edit');
    expect(toggleBtn.textContent.trim()).toBe('');
    expect(screen.queryByTestId('format-toolbar-toggle')).toBeNull();

    await fireEvent.click(toggleBtn);
    await waitFor(() => expect(screen.getByTestId('rich-editor-input').readOnly).toBe(false));
    expect(screen.getByDisplayValue('Alpha').readOnly).toBe(false);
    expect(toggleBtn.getAttribute('aria-label')).toBe('Done');
    expect(toggleBtn.textContent.trim()).toBe('');
    expect(screen.getByTestId('format-toolbar-toggle')).toBeTruthy();

    await fireEvent.click(toggleBtn);
    await waitFor(() => expect(screen.getByTestId('rich-editor-input').readOnly).toBe(true));
    expect(toggleBtn.getAttribute('aria-label')).toBe('Edit');
    expect(toggleBtn.textContent.trim()).toBe('');

    await fireEvent.click(toggleBtn);
    await waitFor(() => expect(screen.getByTestId('rich-editor-input').readOnly).toBe(false));

    await rerender({ currentFile: cloudCurrentFile({ id: CLOUD_UUID_B, portablePath: 'Work/Beta.md', name: 'Beta.md' }) });
    await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Beta body'));
    expect(screen.getByTestId('rich-editor-input').readOnly).toBe(true);
    expect(screen.getByTestId('mobile-edit-toggle').getAttribute('aria-label')).toBe('Edit');
    expect(screen.getByTestId('mobile-edit-toggle').textContent.trim()).toBe('');
  } finally {
    restoreMedia();
  }
});

test('на телефоне только что созданная заметка (focusNoteBody) сразу открывается в режиме редактирования', async () => {
  const restoreMedia = mockPhoneMatchMedia(true);
  try {
    installCloudRuntime();
    installFetchMap(createDefaultCloudResponses({ id: CLOUD_UUID, path: 'Work/New.md', name: 'New', content: '' }));
    focusNoteBody.set('notes/Work/New.md');

    render(Editor, {
      props: { currentFile: cloudCurrentFile({ id: CLOUD_UUID, portablePath: 'Work/New.md', name: 'New.md' }) },
    });

    await waitFor(() => expect(screen.getByDisplayValue('New')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('rich-editor-input').readOnly).toBe(false));
    expect(screen.getByTestId('mobile-edit-toggle').getAttribute('aria-label')).toBe('Done');
    expect(screen.getByTestId('mobile-edit-toggle').textContent.trim()).toBe('');
  } finally {
    focusNoteBody.set(null);
    restoreMedia();
  }
});

test('Cloud: monos:offline-note-updated advances diskVersion so the next save avoids a false 409', async () => {
  installCloudRuntime();
  const puts = [];
  installFetchMap({
    [`GET /api/cloud/notes/${CLOUD_UUID}`]: () => jsonResponse({ note: cloudNote({ id: CLOUD_UUID, path: 'Work/Alpha.md', name: 'Alpha', content: 'Alpha body', version: 'v1' }) }),
    [`PUT /api/cloud/notes/${CLOUD_UUID}`]: (init) => {
      const parsed = JSON.parse(init?.body || '{}');
      puts.push(parsed);
      if (parsed.baseVersion !== 'v2') {
        return jsonResponse({ code: 'note_changed', currentVersion: 'v2' }, false, 409);
      }
      return jsonResponse({ note: cloudNote({ id: CLOUD_UUID, path: 'Work/Alpha.md', name: 'Alpha', content: parsed.content, version: 'v3' }) });
    },
  });

  render(Editor, { props: { currentFile: cloudCurrentFile({ id: CLOUD_UUID, portablePath: 'Work/Alpha.md', name: 'Alpha.md' }) } });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));

  // Simulate background sync flushing v1 -> v2 while editor stayed open.
  window.dispatchEvent(new CustomEvent('monos:offline-note-updated', {
    detail: { noteId: CLOUD_UUID, version: 'v2', modified: '2026-12-20T01:00:00.000Z', syncedContent: 'Alpha body synced' },
  }));
  await tick();

  window.dispatchEvent(new CustomEvent('monos:offline-note-path-changed', {
    detail: { noteId: CLOUD_UUID, result: { path: 'notes/Archive/AlphaRenamed.md' } },
  }));
  await tick();

  const editorInput = screen.getByTestId('rich-editor-input');
  await fireEvent.input(editorInput, { target: { value: 'Alpha after sync' } });
  await fireEvent.keyDown(editorInput, { key: 's', ctrlKey: true });
  await waitFor(() => expect(puts.length).toBe(1));
  expect(puts[0].baseVersion).toBe('v2');
  expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull();
});
