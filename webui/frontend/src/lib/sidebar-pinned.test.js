import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPinned,
  markPinned,
  pinNote,
  unpinNote,
  setPinnedFromList,
  migrateLegacyPins,
  pinnedNotes,
  pinEvents,
  pinSyncMark,
  forgetPin,
} from './sidebar-pinned.js';
import { configureVaultRuntime, createCloudRuntime, getVaultRuntime } from './vault/runtime.js';

const uuidFor = (n) => `123e4567-e89b-42d3-a456-42661417${String(n).padStart(4, '0')}`;

beforeEach(() => {
  const runtime = createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: ['notes.pins', 'notes.update'] });
  runtime.adapter.registerNoteRef({ id: uuidFor(1), path: 'notes/Новая.md' });
  runtime.adapter.registerNoteRef({ id: uuidFor(2), path: 'notes/Закреп.md' });
  runtime.adapter.registerNoteRef({ id: uuidFor(3), path: 'notes/Ошибка.md' });
  runtime.adapter.registerNoteRef({ id: uuidFor(4), path: 'notes/раз.md' });
  runtime.adapter.registerNoteRef({ id: uuidFor(5), path: 'notes/Гонка.md' });
  runtime.adapter.registerNoteRef({ id: uuidFor(6), path: 'notes/Событие.md' });
  runtime.adapter.registerNoteRef({ id: uuidFor(7), path: 'notes/Сбой.md' });
  configureVaultRuntime(runtime);
});

const calls = [];
globalThis.fetch = async (url, options = {}) => {
  calls.push(`${options.method || 'GET'} ${url} ${options.body || ''}`);
  return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
};

const pinEntry = (path, name) => ({ path, name, id: getVaultRuntime().adapter.resolveNoteId(path) });

function get(store) {
  let value;
  store.subscribe((current) => { value = current; })();
  return value;
}

test('isPinned отвечает по текущему списку', () => {
  setPinnedFromList([pinEntry('notes/да.md', 'да')]);
  assert.equal(isPinned('notes/да.md'), true);
  assert.equal(isPinned('notes/нет.md'), false);
});

test('пустой список сбрасывает закреплённые', () => {
  setPinnedFromList([]);
  assert.deepEqual(get(pinnedNotes), []);
});

test('закрепление пишется через Cloud metadata API', async () => {
  calls.length = 0;
  await pinNote('notes/Новая.md', 'Новая');
  assert.match(calls.at(-1), new RegExp(`PUT /api/cloud/notes/${uuidFor(1)}/metadata`));
  assert.match(calls.at(-1), /"pinned":true/);
  assert.equal(isPinned('notes/Новая.md'), true);
});

test('снятие закрепления отправляет pinned:false', async () => {
  calls.length = 0;
  setPinnedFromList([pinEntry('notes/Закреп.md', 'Закреп')]);
  await unpinNote('notes/Закреп.md');
  assert.match(calls.at(-1), /"pinned":false/);
  assert.equal(isPinned('notes/Закреп.md'), false);
});

test('при отказе записи список не врёт', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => '{"detail":"nope"}' });
  setPinnedFromList([]);
  await assert.rejects(() => pinNote('notes/Ошибка.md', 'Ошибка'));
  assert.equal(isPinned('notes/Ошибка.md'), false);
  globalThis.fetch = original;
});

test('migrateLegacyPins является безопасным no-op в Cloud', async () => {
  const result = await migrateLegacyPins();
  assert.deepEqual(result, { migrated: [], skipped: 0 });
});

test('повторное закрепление не дублирует запись', async () => {
  calls.length = 0;
  setPinnedFromList([pinEntry('notes/раз.md', 'раз')]);
  await pinNote('notes/раз.md', 'раз');
  assert.equal(get(pinnedNotes).filter((n) => n.path === 'notes/раз.md').length, 1);
});

test('markPinned сразу добавляет и убирает заметку в списке боковой панели', () => {
  pinnedNotes.set([]);
  markPinned('notes/Вторая.md', true, 'Вторая');
  assert.deepEqual(get(pinnedNotes).map((note) => note.path), ['notes/Вторая.md']);
  markPinned('notes/Вторая.md', true, 'Вторая');
  assert.equal(get(pinnedNotes).length, 1);
  markPinned('notes/Вторая.md', false);
  assert.equal(get(pinnedNotes).length, 0);
});

test('дерево, запрошенное до открепления и пришедшее после него, не возвращает закрепление', async () => {
  setPinnedFromList([pinEntry('notes/Гонка.md', 'Гонка')]);
  const mark = pinSyncMark();
  await unpinNote('notes/Гонка.md');
  setPinnedFromList([pinEntry('notes/Гонка.md', 'Гонка')], mark);
  assert.equal(isPinned('notes/Гонка.md'), false);
  setPinnedFromList([pinEntry('notes/Гонка.md', 'Гонка')], pinSyncMark());
  assert.equal(isPinned('notes/Гонка.md'), true);
});

test('каждое изменение объявляется в pinEvents, чтобы открытая заметка шла следом', async () => {
  const seen = [];
  const start = pinSyncMark();
  const stop = pinEvents.subscribe((event) => { if (event && event.seq > start) seen.push(`${event.path}:${event.pinned}`); });
  await pinNote('notes/Событие.md', 'Событие');
  markPinned('notes/Событие.md', false);
  forgetPin('notes/Событие.md');
  stop();
  assert.deepEqual(seen, ['notes/Событие.md:true', 'notes/Событие.md:false', 'notes/Событие.md:false']);
});

test('неудавшаяся запись возвращает закрепление везде', async () => {
  setPinnedFromList([pinEntry('notes/Сбой.md', 'Сбой')]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => '{"detail":"no"}', json: async () => ({ detail: 'no' }) });
  await assert.rejects(unpinNote('notes/Сбой.md'));
  globalThis.fetch = realFetch;
  assert.equal(isPinned('notes/Сбой.md'), true);
});
