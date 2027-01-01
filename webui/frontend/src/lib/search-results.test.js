import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';

class MemoryStorage {
  constructor() { this.store = new Map(); }
  getItem(k) { return this.store.has(k) ? this.store.get(k) : null; }
  setItem(k, v) { this.store.set(k, String(v)); }
  removeItem(k) { this.store.delete(k); }
}

global.localStorage = new MemoryStorage();

const { runSearch, loadMoreSearch, clearSearchResults, fetchSearchPage } = await import('./search-results.js');
const { searchQuery, searchResults, searchHasMore, searchTotal, searchLoadingMore, isSearching } = await import('../stores.js');
const { configureVaultRuntime, createCloudRuntime } = await import('./vault/runtime.js');

const MIN_CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];
const FULL_CLOUD_CAPABILITIES = [...MIN_CLOUD_CAPABILITIES, 'search'];

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function page(results, { hasMore = false, total = results.length, offset = 0 } = {}) {
  return { results, hasMore, total, limit: 50, offset };
}

test.beforeEach(() => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: FULL_CLOUD_CAPABILITIES }));
  clearSearchResults();
  searchQuery.set('');
});

test.afterEach(() => configureVaultRuntime(null));

test('runSearch не делает fetch для пустого запроса', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return jsonResponse(200, []); };
  await runSearch('');
  assert.equal(called, false);
  assert.equal(get(isSearching), false);
});

test('runSearch запрашивает первую страницу /api/cloud/search и сохраняет hasMore/total', async () => {
  let request;
  let calledUrl;
  globalThis.fetch = async (url, init) => {
    calledUrl = String(url);
    request = JSON.parse(init.body);
    return jsonResponse(200, page([{ id: '1', path: 'a.md' }, { id: '2', path: 'b.md' }], { hasMore: true, total: 5 }));
  };
  searchQuery.set('test');
  await runSearch('test');
  assert.equal(calledUrl, '/api/cloud/search');
  assert.deepEqual(request, { query: 'test', limit: 50, offset: 0 });
  assert.equal(get(searchResults).length, 2);
  assert.equal(get(searchHasMore), true);
  assert.equal(get(searchTotal), 5);
  assert.equal(get(isSearching), false);
});

test('runSearch принимает массив, тримит пробелы и отбрасывает устаревшие ответы', async () => {
  globalThis.fetch = async () => jsonResponse(200, [{ id: '1', path: 'a.md' }]);
  searchQuery.set('hello');
  await runSearch('  hello  ');
  assert.equal(get(searchResults).length, 1);

  clearSearchResults();
  const p = runSearch('first');
  searchQuery.set('second');
  await p;
  assert.deepEqual(get(searchResults), []);
});

test('loadMoreSearch добавляет следующую страницу без дублей и не делает лишний запрос', async () => {
  const requests = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (body.offset === 0) return jsonResponse(200, page([{ id: '1', path: 'a.md' }], { hasMore: true, total: 3 }));
    return jsonResponse(200, page([{ id: '1', path: 'a.md' }, { id: '2', path: 'b.md' }], { hasMore: false, total: 2, offset: 1 }));
  };
  searchQuery.set('test');
  await runSearch('test');
  await loadMoreSearch();
  await loadMoreSearch();
  assert.deepEqual(requests.map((body) => body.offset), [0, 1]);
  assert.deepEqual(get(searchResults).map((note) => note.id), ['1', '2']);
  assert.equal(get(searchHasMore), false);
  assert.equal(get(searchLoadingMore), false);
});

test('runSearch обрабатывает HTTP и network ошибки без crash', async () => {
  globalThis.fetch = async () => jsonResponse(500, { detail: 'oops' });
  searchQuery.set('test');
  await runSearch('test');
  assert.deepEqual(get(searchResults), []);
  globalThis.fetch = async () => { throw new TypeError('NetworkError'); };
  await runSearch('test');
  assert.deepEqual(get(searchResults), []);
});

test('Cloud: без capability search состояние очищается и запросы не уходят', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: MIN_CLOUD_CAPABILITIES }));
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return jsonResponse(200, page([])); };
  searchResults.set([{ id: '1', path: 'notes/old.md', name: 'Old' }]);
  searchTotal.set(4);
  searchHasMore.set(true);
  searchQuery.set('test');

  await runSearch('test');
  await loadMoreSearch();
  await assert.rejects(async () => fetchSearchPage('test'), (err) => err?.code === 'capability_required');
  assert.equal(calls, 0);
  assert.deepEqual(get(searchResults), []);
  assert.equal(get(searchTotal), 0);
});

test('runSearch отменяет предыдущий запрос при смене текста', async () => {
  let firstSignal = null;
  let resolveFirst;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.query === 'alpha') {
      firstSignal = init.signal;
      return new Promise((resolve) => { resolveFirst = resolve; });
    }
    return jsonResponse(200, page([{ id: '2', path: 'beta.md' }]));
  };
  searchQuery.set('alpha');
  const firstPromise = runSearch('alpha');
  searchQuery.set('beta');
  await runSearch('beta');
  assert.equal(firstSignal?.aborted, true);
  resolveFirst(jsonResponse(200, page([{ id: '1', path: 'alpha.md' }])));
  await firstPromise;
  assert.deepEqual(get(searchResults).map((note) => note.path), ['beta.md']);
});

test('fetchSearchPage передаёт mode=semantic когда режим отличается от hybrid', async () => {
  let request;
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(init.body);
    return jsonResponse(200, page([{ id: '1', path: 'a.md', matchKind: 'semantic' }]));
  };
  await fetchSearchPage('meeting', { mode: 'semantic' });
  assert.deepEqual(request, { query: 'meeting', limit: 50, offset: 0, mode: 'semantic' });
});
