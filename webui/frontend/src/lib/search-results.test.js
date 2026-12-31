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
const { configureVaultRuntime, createLocalRuntime, createCloudRuntime } = await import('./vault/runtime.js');

// Search reads the vault runtime, so every test installs the runtime it means
// before asserting. Local keeps the exact request shapes; without the search
// capability the state clears and no request is made.
const CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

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
  configureVaultRuntime(createLocalRuntime());
  clearSearchResults();
  searchQuery.set('');
});

test('runSearch не делает fetch для пустого запроса', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return jsonResponse(200, []); };

  await runSearch('');

  assert.equal(called, false);
  assert.equal(get(isSearching), false);
});

test('runSearch запрашивает первую страницу и сохраняет hasMore/total', async () => {
  let request;
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(init.body);
    return jsonResponse(200, page([{ path: 'a.md' }, { path: 'b.md' }], { hasMore: true, total: 5 }));
  };
  searchQuery.set('test');

  await runSearch('test');

  assert.deepEqual(request, { query: 'test', search_content: true, limit: 50, offset: 0 });
  assert.equal(get(searchResults).length, 2);
  assert.equal(get(searchHasMore), true);
  assert.equal(get(searchTotal), 5);
  assert.equal(get(isSearching), false);
});

test('runSearch принимает старый массивный ответ', async () => {
  globalThis.fetch = async () => jsonResponse(200, [{ path: 'a.md' }]);
  searchQuery.set('test');

  await runSearch('test');

  assert.deepEqual(get(searchResults), [{ path: 'a.md' }]);
  assert.equal(get(searchHasMore), false);
  assert.equal(get(searchTotal), 1);
});

test('runSearch тримит пробелы', async () => {
  globalThis.fetch = async () => jsonResponse(200, page([]));
  searchQuery.set('hello');

  await runSearch('  hello  ');

  assert.equal(get(isSearching), false);
});

test('runSearch отбрасывает результаты, если запрос изменился', async () => {
  globalThis.fetch = async () => jsonResponse(200, page([{ path: 'old.md' }]));

  const promise = runSearch('first');
  searchQuery.set('second');
  await promise;

  assert.deepEqual(get(searchResults), []);
});

test('loadMoreSearch добавляет следующую страницу без дублей', async () => {
  const requests = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (body.offset === 0) return jsonResponse(200, page([{ path: 'a.md' }], { hasMore: true, total: 3 }));
    return jsonResponse(200, page([{ path: 'a.md' }, { path: 'b.md' }], { hasMore: true, total: 3, offset: 1 }));
  };
  searchQuery.set('test');
  await runSearch('test');

  await loadMoreSearch();

  assert.deepEqual(requests.map((body) => body.offset), [0, 1]);
  assert.deepEqual(get(searchResults).map((note) => note.path), ['a.md', 'b.md']);
  assert.equal(get(searchHasMore), true);
  assert.equal(get(searchLoadingMore), false);
});

test('loadMoreSearch не делает запрос, когда следующей страницы нет', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return jsonResponse(200, page([{ path: 'a.md' }])); };
  searchQuery.set('test');
  await runSearch('test');

  await loadMoreSearch();

  assert.equal(calls, 1);
});

test('loadMoreSearch отбрасывает ответ после смены запроса', async () => {
  let resolveMore;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.offset === 0) return jsonResponse(200, page([{ path: 'a.md' }], { hasMore: true, total: 2 }));
    return new Promise((resolve) => { resolveMore = resolve; });
  };
  searchQuery.set('first');
  await runSearch('first');

  const pending = loadMoreSearch();
  searchQuery.set('second');
  resolveMore(jsonResponse(200, page([{ path: 'b.md' }], { offset: 1, total: 2 })));
  await pending;

  assert.deepEqual(get(searchResults).map((note) => note.path), ['a.md']);
  assert.equal(get(searchLoadingMore), false);
});

test('runSearch обрабатывает HTTP error без crash', async () => {
  globalThis.fetch = async () => jsonResponse(500, { error: 'oops' });
  searchQuery.set('test');

  await runSearch('test');

  assert.deepEqual(get(searchResults), []);
  assert.equal(get(isSearching), false);
});

test('runSearch обрабатывает network error без crash', async () => {
  globalThis.fetch = async () => { throw new TypeError('NetworkError'); };
  searchQuery.set('test');

  await runSearch('test');

  assert.deepEqual(get(searchResults), []);
});

// --- Cloud guards: without the search capability the state clears and no request is made ---

test('Cloud: runSearch очищает состояние и не делает ни одного запроса', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return jsonResponse(200, page([{ path: 'a.md' }])); };
  searchResults.set([{ path: 'notes/old.md', name: 'Old' }]);
  searchTotal.set(4);
  searchQuery.set('test');

  await runSearch('test');

  assert.equal(calls, 0, 'no transport call without the search capability');
  assert.deepEqual(get(searchResults), [], 'the stale results are cleared');
  assert.equal(get(searchTotal), 0);
  assert.equal(get(isSearching), false);
});

test('Cloud: loadMoreSearch не делает запроса без capability', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return jsonResponse(200, page([])); };
  searchResults.set([{ path: 'notes/a.md' }]);
  searchHasMore.set(true);
  searchQuery.set('test');

  await loadMoreSearch();

  assert.equal(calls, 0);
});

test('Cloud: fetchSearchPage отклоняется с capability_required до транспорта', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return jsonResponse(200, page([])); };

  await assert.rejects(async () => fetchSearchPage('test'), (err) => err?.code === 'capability_required');
  assert.equal(calls, 0, 'the wrapper fails closed before any fetch');
});

test('runSearch и loadMoreSearch принимают запрос с хвостовым пробелом и отменяют предыдущий запрос', async () => {
  const signals = [];
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    signals.push(init.signal);
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.offset === 0) return jsonResponse(200, page([{ path: 'tag1.md' }], { hasMore: true, total: 2 }));
    return jsonResponse(200, page([{ path: 'tag2.md' }], { hasMore: false, total: 2, offset: 1 }));
  };
  searchQuery.set('#plan ');
  await runSearch('#plan ');
  assert.deepEqual(get(searchResults).map((note) => note.path), ['tag1.md']);
  await loadMoreSearch();
  assert.deepEqual(get(searchResults).map((note) => note.path), ['tag1.md', 'tag2.md']);
  assert.equal(bodies[0].query, '#plan');
  assert.equal(bodies[1].query, '#plan');

  let firstSignal = null;
  let resolveFirst;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.query === 'alpha') {
      firstSignal = init.signal;
      return new Promise((resolve) => { resolveFirst = resolve; });
    }
    return jsonResponse(200, page([{ path: 'beta.md' }]));
  };
  searchQuery.set('alpha');
  const firstPromise = runSearch('alpha');
  searchQuery.set('beta');
  await runSearch('beta');
  assert.equal(firstSignal?.aborted, true, 'superseded search aborts previous controller');
  resolveFirst(jsonResponse(200, page([{ path: 'alpha.md' }])));
  await firstPromise;
  assert.deepEqual(get(searchResults).map((note) => note.path), ['beta.md']);
});
