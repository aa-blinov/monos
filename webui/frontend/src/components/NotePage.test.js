import { render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import NotePage, { getFileFromCleanPath, openNoteRoute } from './NotePage.svelte';
import { configureVaultRuntime, createCloudRuntime } from '../lib/vault/runtime.js';
import { createCloudAdapter } from '../lib/vault/cloud-adapter.js';
import { createLocalAdapter } from '../lib/vault/local-adapter.js';
import { locale, uiText } from '../lib/strings.js';

// The Editor itself is Task 6's surface (snapshot adoption, save/conflict); the
// stand-in proves NotePage renders it after the route opens and hands over the
// route result, without pulling the real editor into these tests.
vi.mock('./Editor.svelte', async () => ({
  default: (await import('./__mocks__/NotePageStub.svelte')).default,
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
  expect(opened.currentFile.id).toBe(UUID, 'the open flow preserves the UUID identity');
  expect(opened.currentFile.portablePath).toBe('Work/Alpha.md');
  expect(opened.currentFile.path).toBe('notes/Work/Alpha.md', 'path is display-only');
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
  expect(calls).toBe(0, 'a path-only Cloud key fails before any transport');
});

test('Local: openNoteRoute не делает prefetch и сохраняет установленное имя файла', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(200, {});
  };
  const runtime = { mode: 'local', adapter: createLocalAdapter({ capabilities: ['notes.read'] }) };

  const opened = await openNoteRoute(runtime, 'Work/My Note.md');

  expect(calls).toBe(0, 'Local openRoute answers the ref without a request');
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

test('NotePage рендерит Editor после успешного Cloud openRoute по UUID', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push(String(url));
    return jsonResponse(200, { note: cloudDetail() });
  };

  render(NotePage, { path: UUID });

  await waitFor(() => expect(screen.getByTestId('note-page-stub')).toBeTruthy());
  expect(calls).toEqual([`/api/cloud/notes/${UUID}`], 'the only request is the approved Cloud read');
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
  expect(calls).toBe(0, 'note_ref_required fires before any transport');
  expect(screen.queryByTestId('note-page-stub')).toBeNull();
});
