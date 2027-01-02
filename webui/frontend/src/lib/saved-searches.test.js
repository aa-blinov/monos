import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  addSavedSearch,
  loadSavedSearches,
  removeSavedSearch,
  renameSavedSearch,
  savedSearches,
} from './saved-searches.js';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';

const realFetch = globalThis.fetch;

// What the backend holds in the saved-searches file.
let saved;
let failWrites;
let writes;

beforeEach(() => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: ['savedSearches'] }));
  saved = [];
  failWrites = false;
  writes = [];
  savedSearches.set([]);
  globalThis.fetch = async (_url, options = {}) => {
    const body = (data, status = 200) => new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
    if (options.method === 'PUT') {
      writes.push(JSON.parse(options.body));
      if (failWrites) return body({ detail: 'disk full' }, 500);
      const parsed = JSON.parse(options.body);
      saved = Array.isArray(parsed) ? parsed : parsed.searches;
      return body({ message: 'Saved' });
    }
    return body(saved);
  };
});

afterEach(() => {
  configureVaultRuntime(null);
  globalThis.fetch = realFetch;
});

test('добавленный запрос попадает в стор и на диск', async () => {
  const created = await addSavedSearch('Срочные', 'tag:urgent');
  assert.equal(created.name, 'Срочные');
  assert.equal(created.query, 'tag:urgent');
  assert.deepEqual(saved, [created]);
  assert.deepEqual(get(savedSearches), [created]);
});

test('повторное сохранение того же запроса переименовывает, а не дублирует', async () => {
  await addSavedSearch('Первое имя', 'path:Work');
  await addSavedSearch('Другое имя', 'path:Work');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'Другое имя');
});

test('пустой запрос не сохраняется и не пишет на диск', async () => {
  assert.equal(await addSavedSearch('Пусто', '   '), null);
  assert.equal(writes.length, 0);
});

test('если диск не принял запись, список возвращается к прежнему состоянию', async () => {
  await addSavedSearch('Первый', 'tag:a');
  failWrites = true;
  await assert.rejects(addSavedSearch('Второй', 'tag:b'));
  assert.deepEqual(get(savedSearches).map((item) => item.query), ['tag:a']);
});

test('переименование и удаление записывают новый список', async () => {
  const first = await addSavedSearch('A', 'tag:a');
  await renameSavedSearch(first.id, 'Renamed');
  assert.equal(saved[0].name, 'Renamed');
  await removeSavedSearch(first.id);
  assert.deepEqual(saved, []);
});

test('загрузка берёт список с диска', async () => {
  saved = [{ id: 'saved-1', name: 'Из файла', query: 'tag:file' }];
  await loadSavedSearches();
  assert.deepEqual(get(savedSearches), saved);
});

test('Cloud: сохранённые поиски отправляются массивом на /api/cloud/saved-searches', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'u1' }, vaultId: 'v1', capabilities: ['savedSearches'] }));
  const created = await addSavedSearch('Focus', 'tag:focus');
  assert.equal(Array.isArray(writes[0]), true);
  assert.deepEqual(writes[0], [created]);
});

test('запрос, сохранённый до прихода списка, не затирает сохранённое раньше', async () => {
  const before = { id: 's1', name: 'Старый', query: 'tag:old' };
  saved = [before];
  const loading = loadSavedSearches();
  const created = await addSavedSearch('Новый', 'tag:new');
  await loading;
  assert.deepEqual(saved, [before, created]);
});

test('список не загрузился: правка читает его заново, а без него ничего не пишет', async () => {
  const before = { id: 's1', name: 'Старый', query: 'tag:old' };
  saved = [before];
  const serve = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => (options.method === 'PUT' ? serve(url, options) : new Response('{"detail":"down"}', { status: 400 }));
  await loadSavedSearches();
  await assert.rejects(addSavedSearch('Новый', 'tag:new'), /down/);
  assert.deepEqual(writes, []);
  globalThis.fetch = serve;
  const created = await addSavedSearch('Новый', 'tag:new');
  assert.deepEqual(saved, [before, created]);
});
