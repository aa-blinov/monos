import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import NotePage, { getFileFromCleanPath, openNoteRoute } from './NotePage.svelte';
import { configureVaultRuntime, createCloudRuntime, createLocalRuntime } from '../lib/vault/runtime.js';
import { createCloudAdapter } from '../lib/vault/cloud-adapter.js';
import { createLocalAdapter } from '../lib/vault/local-adapter.js';
import { locale, uiText } from '../lib/strings.js';
import { tabsToSpaces } from '../lib/tabs.js';

// The Local shell bridge, installed before module evaluation so terminalBridge
// (a module-level const in lib/terminal.js) sees it, like the desktop shell
// provides. The Cloud tests below prove a rendered Cloud editor still makes
// zero Local requests with the bridge present.
vi.hoisted(() => {
  window.monosTerminal = { send: () => {}, onData: () => () => {} };
});

// The real Editor renders here (Task 6 owns its Cloud data load, so the
// rendered flows below are Local); only its rich-text surface is stubbed, the
// same seam Editor.test.js uses.
vi.mock('./RichEditor.svelte', async () => ({
  default: (await import('./__mocks__/RichEditorStub.svelte')).default,
}));

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function cloudDetail(overrides = {}) {
  return {
    id: UUID,
    path: 'Work/Alpha.md',
    name: 'Alpha',
    excerpt: 'alpha body',
    category: 'Work',
    tags: ['work'],
    pinned: false,
    version: 'v1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    content: '---\ntitle: Alpha\ntags: [work]\n---\n\nAlpha body',
    ...overrides,
  };
}

beforeEach(() => {
  locale.set('en');
});

test('getFileFromCleanPath преобразует clean path в путь для backend', () => {
  expect(getFileFromCleanPath('Work/My Note.md')).toEqual({
    path: 'notes/Work/My Note.md',
    name: 'My Note.md',
    isDir: false,
  });
});

test('getFileFromCleanPath возвращает null для пустого пути', () => {
  expect(getFileFromCleanPath('')).toBeNull();
  expect(getFileFromCleanPath(null)).toBeNull();
});

test('getFileFromCleanPath не декодирует повторно: роутер уже декодировал адрес', () => {
  expect(getFileFromCleanPath('100% done.md').path).toBe('notes/100% done.md');
  expect(getFileFromCleanPath('a%2Fb.md').path).toBe('notes/a%2Fb.md');
  expect(getFileFromCleanPath('C# notes.md').name).toBe('C# notes.md');
});

// --- openNoteRoute: the route key is the whole identity ------------------------

test('Cloud: openNoteRoute отдаёт ref с UUID и snapshot из openRoute', async () => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return jsonResponse(200, { note: cloudDetail() });
  };
  const runtime = { mode: 'cloud', adapter: createCloudAdapter({ capabilities: ['notes.read'] }) };

  const opened = await openNoteRoute(runtime, UUID);

  expect(calls.map((call) => call.url)).toEqual([`/api/cloud/notes/${UUID}`]);
  expect(calls[0].init.credentials).toBe('same-origin');
  expect(opened.currentFile.id, 'the open flow preserves the UUID identity').toBe(UUID);
  expect(opened.currentFile.portablePath).toBe('Work/Alpha.md');
  expect(opened.currentFile.path, 'path is display-only').toBe('notes/Work/Alpha.md');
  expect(opened.initialSnapshot.ref.id).toBe(UUID);
  expect(opened.initialSnapshot.content).toBe(cloudDetail().content);
});

test('Cloud: path-only ключ отклоняется с note_ref_required до единого запроса', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(200, { note: cloudDetail() });
  };
  const runtime = { mode: 'cloud', adapter: createCloudAdapter({ capabilities: ['notes.read'] }) };

  await expect(openNoteRoute(runtime, 'Work/Alpha.md')).rejects.toMatchObject({ code: 'note_ref_required' });
  expect(calls, 'a path-only Cloud key fails before any transport').toBe(0);
});

test('Local: openNoteRoute не делает prefetch и сохраняет установленное имя файла', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(200, {});
  };
  const runtime = { mode: 'local', adapter: createLocalAdapter({ capabilities: ['notes.read'] }) };

  const opened = await openNoteRoute(runtime, 'Work/My Note.md');

  expect(calls, 'Local openRoute answers the ref without a request').toBe(0);
  expect(opened.currentFile).toMatchObject({
    path: 'notes/Work/My Note.md',
    name: 'My Note.md',
    isDir: false,
    id: 'notes/Work/My Note.md',
    portablePath: 'Work/My Note.md',
  });
  expect(opened.initialSnapshot).toBeNull();
});

// --- The rendered page ---------------------------------------------------------

// Local load routes for the real Editor (the same seam Editor.test.js mocks).
// Routes are keyed by "METHOD /url" (or bare url); every call is recorded.
function installEditorFetch(routes) {
  const calls = [];
  const mock = vi.fn(async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const method = init.method || 'GET';
    calls.push({ url, method, init });
    const route = routes[`${method} ${url}`] ?? routes[url];
    if (route === undefined) return jsonResponse(404, { message: `Unhandled: ${method} ${url}` });
    return typeof route === 'function' ? route(init) : route;
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  return { calls, mock };
}

function editorRoutes(path, { content = 'Alpha body', title = 'Alpha' } = {}) {
  const encoded = encodeURIComponent(path);
  return {
    [`GET /api/file?path=${encoded}`]: jsonResponse(200, { content, version: 'v1' }),
    [`GET /api/file-info?path=${encoded}`]: jsonResponse(200, { metadata: { title, tags: [] } }),
    [`GET /api/notes/backlinks?path=${encoded}`]: jsonResponse(200, []),
    [`GET /api/notes/unlinked-mentions?path=${encoded}`]: jsonResponse(200, []),
    [`GET /api/notes/neighbors?path=${encoded}`]: jsonResponse(200, { nodes: [], edges: [] }),
  };
}

test('NotePage рендерит real Editor после успешного Local openRoute, и Editor грузит заметку сам', async () => {
  configureVaultRuntime(createLocalRuntime());
  const alphaPath = 'notes/Alpha.md';
  const { calls } = installEditorFetch(editorRoutes(alphaPath));

  render(NotePage, { path: 'Alpha.md' });

  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  const urls = calls.map((call) => `${call.method} ${call.url}`);
  expect(urls, 'the Editor loads the note itself, as before').toContain(`GET /api/file?path=${encodeURIComponent(alphaPath)}`);
  expect(urls.some((url) => url.includes('/api/cloud/'))).toBe(false);
  expect(screen.queryByTestId('note-route-unavailable')).toBeNull();
});

test('NotePage показывает правдивое недоступное состояние на path-only адресе в Cloud и не делает запросов', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(200, { note: cloudDetail() });
  };

  render(NotePage, { path: 'Work/Alpha.md' });

  await waitFor(() => expect(screen.getByTestId('note-route-unavailable')).toBeTruthy());
  expect(screen.getByTestId('note-route-unavailable').textContent).toContain(uiText.app.unavailable.noteText);
  expect(calls, 'note_ref_required fires before any transport').toBe(0);
  expect(screen.queryByTestId('rich-editor-input'), 'the editor never mounts on a refused route').toBeNull();
});

test('NotePage: переход A→B держит тот же Editor, сохраняет A нормализованно и только потом грузит B', async () => {
  configureVaultRuntime(createLocalRuntime());
  tabsToSpaces.set('2');
  const alphaPath = 'notes/Alpha.md';
  const betaPath = 'notes/Beta.md';
  let resolveSave;
  const savePending = new Promise((resolve) => { resolveSave = resolve; });
  try {
    const { calls } = installEditorFetch({
      ...editorRoutes(alphaPath, { content: 'Alpha body', title: 'Alpha' }),
      ...editorRoutes(betaPath, { content: 'Beta body', title: 'Beta' }),
      [`POST /api/file?path=${encodeURIComponent(alphaPath)}`]: () => savePending.then(() => jsonResponse(200, { message: 'Saved', version: 'v2' })),
    });

    const { rerender } = render(NotePage, { path: 'Alpha.md' });
    await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
    const editorNodeBefore = screen.getByTestId('rich-editor-input');

    // A dirty draft carrying a tab: the in-place save normalises tabs, the
    // destroy-time save would write them raw.
    await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Alpha draft\tindented' } });
    await rerender({ path: 'Beta.md' });

    // The switch waits for A's save: the editor still shows A's draft and B is
    // not requested while the save is in flight.
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url === `/api/file?path=${encodeURIComponent(alphaPath)}`)).toBe(true));
    expect(screen.getByTestId('rich-editor-input').value, 'the switch is held while A saves').toContain('Alpha draft');
    expect(calls.some((call) => call.method === 'GET' && call.url === `/api/file?path=${encodeURIComponent(betaPath)}`), 'B is not requested before A’s save settles').toBe(false);

    const saveCall = calls.find((call) => call.method === 'POST' && call.url === `/api/file?path=${encodeURIComponent(alphaPath)}`);
    const savedBody = JSON.parse(saveCall.init.body);
    expect(savedBody.content, 'the saved content is not the raw draft').not.toBe('Alpha draft\tindented');
    expect(savedBody.content, 'tab normalisation runs on the in-place save').not.toContain('\t');
    expect(savedBody.content).toContain('Alpha draft');

    resolveSave();
    await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Beta body'));

    // Component continuity: the very same editor DOM node survived the switch.
    expect(screen.getByTestId('rich-editor-input')).toBe(editorNodeBefore);
    // Order: A's save was requested before B's load.
    const postIndex = calls.findIndex((call) => call.method === 'POST');
    const getBIndex = calls.findIndex((call) => call.method === 'GET' && call.url === `/api/file?path=${encodeURIComponent(betaPath)}`);
    expect(postIndex).toBeGreaterThanOrEqual(0);
    expect(getBIndex).toBeGreaterThan(postIndex);
  } finally {
    tabsToSpaces.set('off');
  }
});

test('NotePage: неудавшееся сохранение A при переходе A→B показывается в редакторе и не грузит B', async () => {
  configureVaultRuntime(createLocalRuntime());
  const alphaPath = 'notes/Alpha.md';
  const betaPath = 'notes/Beta.md';
  const { calls } = installEditorFetch({
    ...editorRoutes(alphaPath, { content: 'Alpha body', title: 'Alpha' }),
    ...editorRoutes(betaPath, { content: 'Beta body', title: 'Beta' }),
    [`POST /api/file?path=${encodeURIComponent(alphaPath)}`]: jsonResponse(507, { detail: 'disk full', code: 'disk_full' }),
  });

  const { rerender } = render(NotePage, { path: 'Alpha.md' });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  await fireEvent.input(screen.getByTestId('rich-editor-input'), { target: { value: 'Unsaved Alpha draft' } });
  await rerender({ path: 'Beta.md' });

  // The in-place save fails and surfaces the failure in the editor UI (the
  // destroy-time save would only log to console), and the switch is held.
  await waitFor(() => expect(screen.getByRole('button', { name: uiText.editor.retry })).toBeTruthy());
  expect(screen.getByTestId('rich-editor-input').value, 'the draft stays on screen').toBe('Unsaved Alpha draft');
  expect(calls.some((call) => call.method === 'GET' && call.url === `/api/file?path=${encodeURIComponent(betaPath)}`), 'B is not loaded while A’s save failed').toBe(false);
});

test('NotePage: ошибка маршрута не уничтожает предыдущий Editor, а показывает недоступное состояние рядом', async () => {
  configureVaultRuntime(createLocalRuntime());
  const alphaPath = 'notes/Alpha.md';
  const { calls } = installEditorFetch(editorRoutes(alphaPath));

  const { rerender } = render(NotePage, { path: 'Alpha.md' });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  const editorNodeBefore = screen.getByTestId('rich-editor-input');

  // The next route fails to open (here: the runtime no longer grants notes.read).
  configureVaultRuntime({
    mode: 'local',
    user: null,
    vaultId: 'local',
    adapter: createLocalAdapter({ capabilities: [] }),
    capabilities: [],
    onUnauthorized: null,
  });
  await rerender({ path: 'Beta.md' });

  await waitFor(() => expect(screen.getByTestId('note-route-unavailable')).toBeTruthy());
  expect(screen.getByTestId('note-route-unavailable').textContent).toContain(uiText.app.unavailable.noteText);
  expect(screen.getByTestId('rich-editor-input'), 'the previous editor stays mounted on a route error').toBe(editorNodeBefore);
  expect(calls.some((call) => call.url.includes(encodeURIComponent('notes/Beta.md'))), 'the failed route made no request').toBe(false);
});

test('NotePage: пустой путь по-прежнему намеренно размонтирует Editor', async () => {
  configureVaultRuntime(createLocalRuntime());
  const alphaPath = 'notes/Alpha.md';
  installEditorFetch(editorRoutes(alphaPath));

  const { rerender } = render(NotePage, { path: 'Alpha.md' });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));

  await rerender({ path: '' });
  await waitFor(() => expect(screen.queryByTestId('rich-editor-input')).toBeNull());
  expect(screen.queryByTestId('note-route-unavailable')).toBeNull();
});

// --- Rendered Cloud flows (Task 6: the Editor adopts the openRoute snapshot) ---

const UUID_B = '123e4567-e89b-42d3-a456-426614174001';

test('Local: с установленным monosTerminal кнопка терминала видна — мост действительно установлен', async () => {
  configureVaultRuntime(createLocalRuntime());
  installEditorFetch(editorRoutes('notes/Alpha.md'));
  render(NotePage, { path: 'Alpha.md' });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  expect(screen.getByTestId('footer-terminal')).toBeTruthy('the hoisted monosTerminal bridge is really installed file-wide');
});

function installCloudFetch(handler) {
  const calls = [];
  const mock = vi.fn(async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const method = init.method || 'GET';
    calls.push({ url, method, init });
    return handler(url, method, init);
  });
  globalThis.fetch = mock;
  window.fetch = mock;
  return { calls, mock };
}

test('NotePage Cloud: openRoute читает один раз, Editor принимает initialSnapshot без второго чтения, ни одного Local запроса даже с monosTerminal', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  const { calls } = installCloudFetch((url) => {
    if (url === `/api/cloud/notes/${UUID}`) return jsonResponse(200, { note: cloudDetail({ content: 'Alpha body' }) });
    return jsonResponse(404, { message: `Unhandled: ${url}` });
  });

  render(NotePage, { path: UUID });

  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  const cloudReads = calls.filter((call) => call.url === `/api/cloud/notes/${UUID}` && call.method === 'GET');
  expect(cloudReads.length, 'one readNote total: openRoute fetched it, the Editor adopted the snapshot without a second read').toBe(1);
  expect(cloudReads[0].init.credentials).toBe('same-origin');
  const localCalls = calls.filter((call) => !call.url.startsWith('/api/cloud/'));
  expect(localCalls.map((call) => `${call.method} ${call.url}`), 'zero Local requests, even with monosTerminal installed').toEqual([]);
  expect(screen.queryByTestId('note-route-unavailable')).toBeNull();
});

test('NotePage Cloud: ошибка маршрута не уничтожает предыдущий Editor', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  const { calls } = installCloudFetch((url) => {
    if (url === `/api/cloud/notes/${UUID}`) return jsonResponse(200, { note: cloudDetail({ content: 'Alpha body' }) });
    return jsonResponse(404, { message: `Unhandled: ${url}` });
  });

  const { rerender } = render(NotePage, { path: UUID });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  const editorNodeBefore = screen.getByTestId('rich-editor-input');
  const callsBefore = calls.length;

  // A path-only Cloud key carries no identity: note_ref_required before any transport.
  await rerender({ path: 'Work/Alpha.md' });

  await waitFor(() => expect(screen.getByTestId('note-route-unavailable')).toBeTruthy());
  expect(screen.getByTestId('note-route-unavailable').textContent).toContain(uiText.app.unavailable.noteText);
  expect(screen.getByTestId('rich-editor-input'), 'the previous editor stays mounted on a route error').toBe(editorNodeBefore);
  expect(calls.length, 'the refused route made no request').toBe(callsBefore);
});

test('NotePage Cloud: устаревший ответ openRoute не затирает более новую заметку (openSeq)', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let resolveA;
  const gateA = new Promise((resolve) => { resolveA = resolve; });
  const { calls } = installCloudFetch(async (url) => {
    if (url === `/api/cloud/notes/${UUID}`) {
      await gateA;
      return jsonResponse(200, { note: cloudDetail({ content: 'A late body' }) });
    }
    if (url === `/api/cloud/notes/${UUID_B}`) {
      return jsonResponse(200, { note: cloudDetail({ id: UUID_B, path: 'Work/Beta.md', name: 'Beta', content: 'B fresh body' }) });
    }
    return jsonResponse(404, { message: `Unhandled: ${url}` });
  });

  const { rerender } = render(NotePage, { path: UUID });
  // B supersedes A while A's openRoute answer is still in flight.
  await rerender({ path: UUID_B });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('B fresh body'));

  resolveA();
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByTestId('rich-editor-input').value, 'the stale A answer never lands').toBe('B fresh body');
  expect(calls.filter((call) => call.url === `/api/cloud/notes/${UUID_B}`).length).toBe(1);
});

const UUID_COPY = '123e4567-e89b-42d3-a456-426614174002';

test('NotePage Cloud: copy openRoute failure restores the explicit dirty conflict in the still-mounted Editor', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let sourceGets = 0;
  let sourcePuts = 0;
  let copyGets = 0;
  let resolveCopyRead;
  const copyRead = new Promise((resolve) => { resolveCopyRead = resolve; });
  const posts = [];
  const { calls } = installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${UUID}` && method === 'GET') {
      sourceGets += 1;
      return jsonResponse(200, {
        note: cloudDetail({
          content: sourceGets === 1 ? 'Alpha body' : 'Latest server text',
          version: sourceGets === 1 ? 'v1' : 'v2',
        }),
      });
    }
    if (url === `/api/cloud/notes/${UUID}` && method === 'PUT') {
      sourcePuts += 1;
      return jsonResponse(409, { detail: 'The note changed on the server', code: 'note_changed', currentVersion: 'v2' });
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return jsonResponse(201, {
        note: cloudDetail({
          id: UUID_COPY,
          path: body.path,
          name: 'Alpha (conflict copy)',
          content: body.content,
          version: 'v3',
        }),
      });
    }
    if (url === `/api/cloud/notes/${UUID_COPY}` && method === 'GET') {
      copyGets += 1;
      return copyRead;
    }
    return jsonResponse(404, { message: `Unhandled: ${method} ${url}` });
  });

  const navigated = [];
  const { rerender } = render(NotePage, {
    props: { path: UUID },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  const editorNodeBefore = screen.getByTestId('rich-editor-input');

  await fireEvent.input(editorNodeBefore, { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(editorNodeBefore, { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
  expect(sourcePuts, 'the only source PUT is the explicitly attempted, refused stale save').toBe(1);

  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });
  expect(posts).toEqual([{ path: 'Work/Alpha (conflict copy).md', content: 'Alpha draft' }]);
  expect(navigated[0].id, 'the whole copy ref rides the existing navigate event').toBe(UUID_COPY);
  expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull();

  // App would route the whole ref to this UUID. The copy GET now belongs to
  // NotePage.openRoute, before currentFile can swap away from the source.
  await rerender({ path: UUID_COPY });
  await waitFor(() => expect(copyGets).toBe(1));
  expect(screen.getByTestId('rich-editor-input')).toBe(editorNodeBefore);
  expect(screen.queryByTestId('cloud-conflict-modal'), 'a normal pending copy GET does not restore early').toBeNull();
  expect(screen.queryByTestId('note-route-unavailable')).toBeNull();
  expect(screen.getByTestId('cloud-copy-pending'), 'the handoff says the copy is opening and editing is paused').toBeTruthy();
  expect(screen.getByTestId('cloud-copy-pending').textContent).toBe(uiText.editor.cloudConflict.copyPending);
  expect(editorNodeBefore.readOnly, 'the surface is read-only while the copy opens').toBe(true);

  // The surface is honestly read-only during the handoff: input does not land and an
  // explicit save attempt remains suspended, not writing the source.
  await fireEvent.input(editorNodeBefore, { target: { value: 'Alpha draft while copy opens' } });
  await fireEvent.keyDown(editorNodeBefore, { key: 's', ctrlKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(editorNodeBefore.value, 'read-only input never lands on the surface').toBe('Alpha draft');
  expect(sourcePuts).toBe(1);

  resolveCopyRead(jsonResponse(500, { detail: 'Copy read failed', code: 'read_failed' }));
  await waitFor(() => expect(screen.getByTestId('note-route-unavailable')).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-merge').disabled).toBe(false));

  expect(screen.getByTestId('rich-editor-input'), 'the source Editor was never destroyed').toBe(editorNodeBefore);
  expect(editorNodeBefore.value, 'the pre-handoff dirty text remains on screen').toBe('Alpha draft');
  expect(screen.queryByTestId('cloud-copy-pending')).toBeNull('the handoff banner is gone once the conflict is restored');
  expect(sourcePuts, 'route failure never retries or automatically writes the source').toBe(1);
  expect(posts.length, 'route failure never retries the copy POST automatically').toBe(1);

  // The restored modal owns write suspension and its explicit actions remain usable.
  await fireEvent.click(screen.getByTestId('conflict-merge'));
  expect(screen.getByTestId('conflict-latest').textContent).toBe('Latest server text');
  expect(screen.getByTestId('conflict-merged-text').value, 'the restored conflict carries the authoritative pre-handoff text').toBe('Alpha draft');
  expect(calls.filter((call) => call.method === 'PUT' && call.url === `/api/cloud/notes/${UUID}`).length).toBe(1);
});

test('NotePage Cloud: navigating back to the source mid-handoff restores the explicit dirty conflict with the pre-handoff text', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let sourceGets = 0;
  let sourcePuts = 0;
  let copyGets = 0;
  let resolveCopyRead;
  const copyRead = new Promise((resolve) => { resolveCopyRead = resolve; });
  const posts = [];
  const { calls } = installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${UUID}` && method === 'GET') {
      sourceGets += 1;
      return jsonResponse(200, {
        note: cloudDetail({
          content: sourceGets === 1 ? 'Alpha body' : 'Latest server text',
          version: sourceGets === 1 ? 'v1' : 'v2',
        }),
      });
    }
    if (url === `/api/cloud/notes/${UUID}` && method === 'PUT') {
      sourcePuts += 1;
      return jsonResponse(409, { detail: 'The note changed on the server', code: 'note_changed', currentVersion: 'v2' });
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return jsonResponse(201, {
        note: cloudDetail({
          id: UUID_COPY,
          path: body.path,
          name: 'Alpha (conflict copy)',
          content: body.content,
          version: 'v3',
        }),
      });
    }
    if (url === `/api/cloud/notes/${UUID_COPY}` && method === 'GET') {
      copyGets += 1;
      return copyRead;
    }
    return jsonResponse(404, { message: `Unhandled: ${method} ${url}` });
  });

  const navigated = [];
  const { rerender } = render(NotePage, {
    props: { path: UUID },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  const editorNodeBefore = screen.getByTestId('rich-editor-input');

  // Genuine 409 → explicit conflict → save-as-copy; the copy POST carries the dirty text.
  await fireEvent.input(editorNodeBefore, { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(editorNodeBefore, { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
  expect(sourcePuts, 'the only source PUT is the explicitly attempted, refused stale save').toBe(1);
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });
  expect(posts).toEqual([{ path: 'Work/Alpha (conflict copy).md', content: 'Alpha draft' }]);

  // The copy route is requested and its GET stays pending: banner up, surface read-only, no early modal.
  await rerender({ path: UUID_COPY });
  await waitFor(() => expect(copyGets).toBe(1));
  expect(screen.getByTestId('cloud-copy-pending')).toBeTruthy();
  expect(screen.getByTestId('rich-editor-input').readOnly).toBe(true);
  expect(screen.queryByTestId('cloud-conflict-modal')).toBeNull();

  // Back to the source before the copy answer arrives: the explicit conflict returns.
  await rerender({ path: UUID });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-merge').disabled).toBe(false));

  expect(screen.getByTestId('rich-editor-input'), 'the same Editor stays mounted').toBe(editorNodeBefore);
  expect(screen.queryByTestId('cloud-copy-pending')).toBeNull('the handoff banner is gone');
  expect(sourcePuts, 'navigating back never writes the source automatically').toBe(1);
  expect(posts.length, 'navigating back never retries the copy POST').toBe(1);

  // The restored conflict carries the authoritative pre-handoff dirty text in manual merge.
  await fireEvent.click(screen.getByTestId('conflict-merge'));
  expect(screen.getByTestId('conflict-latest').textContent).toBe('Latest server text');
  expect(screen.getByTestId('conflict-merged-text').value).toBe('Alpha draft');

  // The late copy answer cannot overwrite the restored state.
  resolveCopyRead(jsonResponse(200, {
    note: cloudDetail({
      id: UUID_COPY,
      path: 'Work/Alpha (conflict copy).md',
      name: 'Alpha (conflict copy)',
      content: 'Alpha draft',
      version: 'v3',
    }),
  }));
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy('the late copy answer does not close the restored conflict');
  expect(screen.getByTestId('rich-editor-input')).toBe(editorNodeBefore);
  expect(screen.getByTestId('rich-editor-input').value, 'the late copy answer cannot overwrite the surface').toBe('Alpha draft');
  expect(sourcePuts).toBe(1);
  expect(posts.length).toBe(1);
  expect(calls.filter((call) => call.method === 'PUT' && call.url === `/api/cloud/notes/${UUID}`).length).toBe(1);
});

test('NotePage Cloud: a newer route failure mid-handoff restores the explicit conflict with zero automatic writes', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let sourceGets = 0;
  let sourcePuts = 0;
  let copyGets = 0;
  let resolveCopyRead;
  const copyRead = new Promise((resolve) => { resolveCopyRead = resolve; });
  const posts = [];
  const { calls } = installCloudFetch((url, method, init) => {
    if (url === `/api/cloud/notes/${UUID}` && method === 'GET') {
      sourceGets += 1;
      return jsonResponse(200, {
        note: cloudDetail({
          content: sourceGets === 1 ? 'Alpha body' : 'Latest server text',
          version: sourceGets === 1 ? 'v1' : 'v2',
        }),
      });
    }
    if (url === `/api/cloud/notes/${UUID}` && method === 'PUT') {
      sourcePuts += 1;
      return jsonResponse(409, { detail: 'The note changed on the server', code: 'note_changed', currentVersion: 'v2' });
    }
    if (url === `/api/cloud/notes/${UUID_B}` && method === 'GET') {
      return jsonResponse(500, { detail: 'Beta read failed', code: 'read_failed' });
    }
    if (url === '/api/cloud/notes' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return jsonResponse(201, {
        note: cloudDetail({
          id: UUID_COPY,
          path: body.path,
          name: 'Alpha (conflict copy)',
          content: body.content,
          version: 'v3',
        }),
      });
    }
    if (url === `/api/cloud/notes/${UUID_COPY}` && method === 'GET') {
      copyGets += 1;
      return copyRead;
    }
    return jsonResponse(404, { message: `Unhandled: ${method} ${url}` });
  });

  const navigated = [];
  const { rerender } = render(NotePage, {
    props: { path: UUID },
    events: { navigate: (event) => navigated.push(event.detail) },
  });
  await waitFor(() => expect(screen.getByTestId('rich-editor-input').value).toBe('Alpha body'));
  const editorNodeBefore = screen.getByTestId('rich-editor-input');

  await fireEvent.input(editorNodeBefore, { target: { value: 'Alpha draft' } });
  await fireEvent.keyDown(editorNodeBefore, { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-save-copy').disabled).toBe(false));
  await fireEvent.click(screen.getByTestId('conflict-save-copy'));
  await waitFor(() => expect(navigated.length).toBe(1), { timeout: 4000 });

  // The copy route is pending; then a newer route is requested and its open fails.
  await rerender({ path: UUID_COPY });
  await waitFor(() => expect(copyGets).toBe(1));
  expect(screen.getByTestId('cloud-copy-pending')).toBeTruthy();
  await rerender({ path: UUID_B });
  await waitFor(() => expect(screen.getByTestId('note-route-unavailable')).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy(), { timeout: 4000 });
  await waitFor(() => expect(screen.getByTestId('conflict-merge').disabled).toBe(false));

  expect(screen.getByTestId('rich-editor-input'), 'the source Editor was never destroyed').toBe(editorNodeBefore);
  expect(screen.queryByTestId('cloud-copy-pending')).toBeNull('the hidden handoff is gone');
  expect(sourcePuts, 'zero automatic source writes').toBe(1);
  expect(posts.length, 'zero automatic copy writes').toBe(1);

  // The restored conflict carries the pre-handoff dirty text.
  await fireEvent.click(screen.getByTestId('conflict-merge'));
  expect(screen.getByTestId('conflict-merged-text').value).toBe('Alpha draft');

  // The late copy answer cannot overwrite the restored state.
  resolveCopyRead(jsonResponse(200, {
    note: cloudDetail({
      id: UUID_COPY,
      path: 'Work/Alpha (conflict copy).md',
      name: 'Alpha (conflict copy)',
      content: 'Alpha draft',
      version: 'v3',
    }),
  }));
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByTestId('cloud-conflict-modal')).toBeTruthy();
  expect(sourcePuts).toBe(1);
  expect(posts.length).toBe(1);
  expect(calls.filter((call) => call.method === 'PUT').length, 'no PUT of any kind beyond the refused stale save').toBe(1);
});
