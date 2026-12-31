import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { noteHistoryRequest, noteRevisionRequest, restoreNoteRevisionRequest, revisionTitle, groupRevisionsByDay, relativeDay } from './git-history.js';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';

const realFetch = globalThis.fetch;
const UUID = '123e4567-e89b-42d3-a456-426614174000';

// Records every call and answers with the given body.
function stubFetch(body, status = 200) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return calls;
}

beforeEach(() => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: ['notes.read', 'history'] }));
});

afterEach(() => {
  configureVaultRuntime(null);
  globalThis.fetch = realFetch;
});

test('история заметки идёт в /api/cloud/notes/:id/history', async () => {
  const calls = stubFetch({ revisions: [], tracked: true });
  await noteHistoryRequest({ id: UUID, path: 'notes/Work & Play/Alpha.md' });
  assert.equal(calls[0].url, `/api/cloud/notes/${UUID}/history`);
});

test('версия заметки запрашивает /api/cloud/notes/:id/history/:sha', async () => {
  const calls = stubFetch({ content: '', diff: '' });
  await noteRevisionRequest({ id: UUID, path: 'notes/A.md' }, 'abc123');
  assert.equal(calls[0].url, `/api/cloud/notes/${UUID}/history/abc123`);
});

test('восстановление версии отправляет POST на /api/cloud/notes/:id/history/:sha/restore', async () => {
  const calls = stubFetch({ message: 'Restored' });
  await restoreNoteRevisionRequest({ id: UUID, path: 'notes/A.md' }, 'abc123');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].url, `/api/cloud/notes/${UUID}/history/abc123/restore`);
});

test('ошибка сервера становится ApiError с текстом detail', async () => {
  stubFetch({ detail: 'Нет истории' }, 404);
  await assert.rejects(noteHistoryRequest({ id: UUID, path: 'notes/A.md' }), (err) => err?.status === 404 && err?.body?.detail === 'Нет истории');
});

test('заголовки версий на языке интерфейса', () => {
  const words = { agent: 'Правки агента', synced: 'Синхронизация', savedBeforePull: 'Правки перед синхронизацией', connected: 'Подключена', resolved: 'Разобран конфликт', merged: 'Объединены правки' };
  assert.equal(revisionTitle('Auto-sync from Ноутбук', words), 'Синхронизация');
  assert.equal(revisionTitle('Auto-sync from Monos (pending pull)', words), 'Правки перед синхронизацией');
  assert.equal(revisionTitle('Init from Телефон', words), 'Подключена');
  assert.equal(revisionTitle('Resolve conflict in Покупки.md', words), 'Разобран конфликт');
  assert.equal(revisionTitle("Merge branch 'master' of https://github.com/x/y", words), 'Объединены правки');
  assert.equal(revisionTitle('Agent edits on Ноутбук', words), 'Правки агента');
  assert.equal(revisionTitle('Своё сообщение', words), 'Своё сообщение');
});

test('groupRevisionsByDay: версии одного дня идут в одной группе, порядок сохраняется', () => {
  const at = (day, hour) => ({ sha: `${day}${hour}`, date: new Date(2026, 9, day, hour).toISOString() });
  const groups = groupRevisionsByDay([at(18, 14), at(18, 9), at(17, 20), at(10, 8)]);
  assert.deepEqual(groups.map((g) => g.revisions.length), [2, 1, 1]);
  assert.equal(groups[0].revisions[0].sha, '1814');
  assert.deepEqual(groupRevisionsByDay(null), []);
});

test('relativeDay: сегодня, вчера или ничего', () => {
  const now = new Date(2026, 9, 18, 12);
  assert.equal(relativeDay(new Date(2026, 9, 18, 1), now), 'today');
  assert.equal(relativeDay(new Date(2026, 9, 17, 23), now), 'yesterday');
  assert.equal(relativeDay(new Date(2026, 9, 10), now), null);
});

test('Cloud: история заметки идёт в /api/cloud/notes/:id/history и требует capability history', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: ['notes.read'] }));
  const empty = stubFetch({ revisions: [], tracked: true });
  await assert.rejects(noteHistoryRequest({ id: UUID, path: 'notes/A.md' }), { code: 'capability_required' });
  assert.equal(empty.length, 0);

  configureVaultRuntime(createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: ['notes.read', 'history'] }));
  const calls = stubFetch({ revisions: [], tracked: true });
  await noteHistoryRequest({ id: UUID, path: 'notes/A.md' });
  assert.equal(calls[0].url, `/api/cloud/notes/${UUID}/history`);
  await noteRevisionRequest({ id: UUID, path: 'notes/A.md' }, 'v2');
  assert.equal(calls[1].url, `/api/cloud/notes/${UUID}/history/v2`);
  await restoreNoteRevisionRequest({ id: UUID, path: 'notes/A.md' }, 'v2');
  assert.equal(calls[2].url, `/api/cloud/notes/${UUID}/history/v2/restore`);
});
