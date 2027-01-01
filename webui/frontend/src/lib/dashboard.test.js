import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  boardFolder,
  boardFolderBrowseMode,
  boardFolderSwitching,
  boardTree,
  boardTreeLoaded,
  homeRecentNotes,
  homeRecentHasMore,
  homeRecentLoading,
  homeRecentAppending,
  homeRecentLoaded,
  homeRecentError,
  homeRecentTotal,
  boardSort,
  boardTag,
  invalidateBoardFolderCache,
  loadHomeRecentNotes,
  loadHomeTags,
  openBoardFolderAtomic,
  prefetchBoardFolder,
  trimBoardFolderCache,
  homeTags,
  noteKey,
  fittingColumnCounts,
  boardColumnCount,
} from './dashboard.js';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';

const CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'tags.list', 'tree.read'];
const UUID_1 = '123e4567-e89b-42d3-a456-426614174001';
const UUID_2 = '123e4567-e89b-42d3-a456-426614174002';
const UUID_3 = '123e4567-e89b-42d3-a456-426614174003';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function cloudSummary(overrides = {}) {
  return {
    id: UUID_1,
    path: 'Work/Alpha.md',
    name: 'Alpha',
    excerpt: 'alpha body',
    category: 'Work',
    tags: ['work'],
    pinned: false,
    version: 'v1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

function installFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: init.method || 'GET' });
    return handler(target, init);
  };
  return calls;
}

test.beforeEach(() => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  homeRecentNotes.set([]);
  homeRecentHasMore.set(true);
  homeRecentLoading.set(false);
  homeRecentAppending.set(false);
  homeRecentLoaded.set(false);
  homeRecentError.set(null);
  homeRecentTotal.set(null);
  homeTags.set([]);
  boardSort.set('modified');
  boardTag.set('');
  boardFolder.set('');
  boardFolderSwitching.set(false);
  boardTree.set(null);
  boardTreeLoaded.set(false);
  boardFolderBrowseMode.set(false);
  invalidateBoardFolderCache();
});

test.afterEach(() => configureVaultRuntime(null));

test('noteKey берёт identity из id, а у path-only объекта — из пути', () => {
  assert.equal(noteKey({ id: 'uuid-1', path: 'notes/Display.md' }), 'uuid-1');
  assert.equal(noteKey({ path: 'notes/a.md' }), 'notes/a.md');
  assert.equal(noteKey(null), '');
});

test('Cloud: список идёт в /api/cloud/notes с базовыми параметрами и без Local sort/tag при минимальных правах', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] }));
  boardSort.set('title');
  boardTag.set('work');
  const calls = installFetch(() => jsonResponse(200, { notes: [cloudSummary()], total: 1, limit: 36, offset: 0, hasMore: false }));

  await loadHomeRecentNotes();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/cloud/notes?limit=36&offset=0');
  assert.equal(calls[0].init.credentials, 'same-origin');
  const notes = get(homeRecentNotes);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].id, UUID_1);
  assert.equal(notes[0].path, 'notes/Work/Alpha.md');
  assert.equal(get(homeRecentTotal), 1);
  assert.equal(get(homeRecentHasMore), false);
  assert.equal(get(homeRecentLoaded), true);
  assert.equal(get(homeRecentError), null);
});

test('trimBoardFolderCache evicts oldest cached folders cleanly without throwing', () => {
  assert.doesNotThrow(() => trimBoardFolderCache(2));
  assert.doesNotThrow(() => trimBoardFolderCache(0));
});

test('Cloud: с полными правами передаёт sort и tag и загружает статистику тегов', async () => {
  boardSort.set('title');
  boardTag.set('work');
  const calls = installFetch((url) => {
    if (url.startsWith('/api/cloud/tags/stats')) return jsonResponse(200, [{ tag: 'work', count: 3 }]);
    return jsonResponse(200, { notes: [cloudSummary()], total: 1, limit: 36, offset: 0, hasMore: false });
  });

  await loadHomeRecentNotes();
  await loadHomeTags();

  assert.match(calls[0].url, /\/api\/cloud\/notes\?.*sort=title/);
  assert.match(calls[0].url, /tag=work/);
  assert.deepEqual(get(homeTags), [{ tag: 'work', count: 3 }]);
});

test('Cloud: append дедуплицирует по id, не теряет живые изменения и сбрасывает appending', async () => {
  let releaseAppend;
  installFetch((url) => {
    if (url.includes('offset=1')) {
      return new Promise((resolve) => {
        releaseAppend = () => resolve(jsonResponse(200, {
          notes: [cloudSummary({ path: 'Renamed/Alpha.md' }), cloudSummary({ id: UUID_2, path: 'Beta.md', name: 'Beta' })],
          total: 2,
          hasMore: false,
        }));
      });
    }
    return jsonResponse(200, { notes: [cloudSummary()], total: 2, hasMore: true });
  });

  await loadHomeRecentNotes();
  const appendPromise = loadHomeRecentNotes({ append: true });
  assert.equal(get(homeRecentAppending), true);
  homeRecentNotes.set([{ ...get(homeRecentNotes)[0], pinned: true }]);
  releaseAppend();
  await appendPromise;

  assert.equal(get(homeRecentAppending), false);
  assert.deepEqual(get(homeRecentNotes).map((n) => n.id), [UUID_1, UUID_2]);
  assert.equal(get(homeRecentNotes)[0].pinned, true);
});

test('loadHomeRecentNotes защищён от параллельных вызовов и обрабатывает ошибки', async () => {
  let calls = 0;
  homeRecentLoading.set(true);
  globalThis.fetch = async () => { calls += 1; return jsonResponse(200, { notes: [] }); };
  await loadHomeRecentNotes();
  assert.equal(calls, 0);
  homeRecentLoading.set(false);

  installFetch(() => jsonResponse(500, { detail: 'boom', code: 'internal_error' }));
  await loadHomeRecentNotes();
  assert.ok(get(homeRecentError));
  assert.equal(get(homeRecentNotes).length, 0);
  assert.equal(get(homeRecentLoading), false);

  installFetch(() => jsonResponse(200, { notes: [cloudSummary({ id: UUID_3 })], total: 1, hasMore: false }));
  await loadHomeRecentNotes();
  assert.equal(get(homeRecentError), null);
  assert.equal(get(homeRecentNotes).length, 1);
});

test('устаревший ответ после смены фильтра отбрасывается и перезапрашивается актуальный', async () => {
  let firstCall = true;
  let releaseFirst;
  const requestedUrls = [];
  boardTag.set('old');
  installFetch((url) => {
    requestedUrls.push(url);
    if (firstCall && url.includes('tag=old')) {
      firstCall = false;
      return new Promise((resolve) => {
        releaseFirst = () => resolve(jsonResponse(200, { notes: [cloudSummary({ id: UUID_1, name: 'Stale' })], total: 1, hasMore: false }));
      });
    }
    return jsonResponse(200, { notes: [cloudSummary({ id: UUID_2, name: 'Fresh' })], total: 1, hasMore: false });
  });

  const stale = loadHomeRecentNotes();
  boardTag.set('new');
  releaseFirst();
  await stale;
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(get(homeRecentNotes).map((n) => n.id), [UUID_2]);
  assert.ok(requestedUrls.some((u) => u.includes('tag=new')));
});

test('колонки доски: предлагаются только те, что влезают', () => {
  assert.deepEqual(fittingColumnCounts(1008), [2, 3]);
  assert.deepEqual(fittingColumnCounts(1344), [2, 3, 4]);
  assert.deepEqual(fittingColumnCounts(500), []);
  assert.deepEqual(fittingColumnCounts(0), []);
  assert.equal(boardColumnCount('4', [2, 3]), 3);
  assert.equal(boardColumnCount('4', [2, 3, 4]), 4);
  assert.equal(boardColumnCount('2', [2, 3]), 2);
  assert.equal(boardColumnCount('3', []), 1);
});

test('openBoardFolderAtomic меняет папку и заметки атомарно, кэширует и дедуплицирует prefetch', async () => {
  boardFolderBrowseMode.set(true);
  boardTreeLoaded.set(true);
  boardTree.set({ path: 'notes', name: 'notes', is_dir: true, children: [{ path: 'notes/Work', name: 'Work', is_dir: true, children: [] }] });
  homeRecentNotes.set([cloudSummary({ id: UUID_1, name: 'Root Note', path: 'Root Note.md' })]);

  let resolveWork;
  let calls = 0;
  installFetch((url) => {
    calls += 1;
    if (url.includes('folder=Work')) {
      return new Promise((resolve) => {
        resolveWork = () => resolve(jsonResponse(200, { notes: [cloudSummary({ id: UUID_2, name: 'Work Note', path: 'Work/Work Note.md' })], total: 1, hasMore: false }));
      });
    }
    return jsonResponse(200, { notes: [cloudSummary({ id: UUID_3, name: 'Other Note', path: 'Other/Other Note.md' })], total: 1, hasMore: false });
  });

  prefetchBoardFolder('Work');
  const pending = openBoardFolderAtomic('Work');
  // Cold switch keeps previous folder and notes untouched until the response lands.
  assert.equal(calls, 1);
  assert.equal(get(boardFolder), '');
  assert.equal(get(homeRecentNotes)[0].name, 'Root Note');
  assert.equal(get(boardFolderSwitching), true);

  resolveWork();
  const result = await pending;
  assert.equal(result.switched, true);
  assert.equal(result.fromCache, false);
  assert.equal(get(boardFolder), 'Work');
  assert.equal(get(homeRecentNotes)[0].name, 'Work Note');
  assert.equal(get(boardFolderSwitching), false);

  // Returning to a cached folder switches synchronously with no extra HTTP call.
  const cachedResult = await openBoardFolderAtomic('Work');
  assert.equal(cachedResult.fromCache, true);
  assert.equal(calls, 1);
});

test('openBoardFolderAtomic отбрасывает устаревший ответ при быстром переключении папок', async () => {
  boardFolderBrowseMode.set(true);
  boardTreeLoaded.set(true);
  boardTree.set({ path: 'notes', name: 'notes', is_dir: true, children: [] });

  let resolveA;
  let resolveB;
  installFetch((url) => {
    if (url.includes('folder=A')) {
      return new Promise((resolve) => {
        resolveA = () => resolve(jsonResponse(200, { notes: [cloudSummary({ id: UUID_1, name: 'Note A', path: 'A/Note A.md' })], total: 1, hasMore: false }));
      });
    }
    return new Promise((resolve) => {
      resolveB = () => resolve(jsonResponse(200, { notes: [cloudSummary({ id: UUID_2, name: 'Note B', path: 'B/Note B.md' })], total: 1, hasMore: false }));
    });
  });

  const pA = openBoardFolderAtomic('A');
  const pB = openBoardFolderAtomic('B');
  resolveB();
  await pB;
  resolveA();
  const resA = await pA;

  assert.equal(resA.stale, true);
  assert.equal(get(boardFolder), 'B');
  assert.equal(get(homeRecentNotes)[0].name, 'Note B');
});
