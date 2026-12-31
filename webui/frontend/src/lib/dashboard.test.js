import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  homeRecentNotes,
  homeRecentHasMore,
  homeRecentLoading,
  homeRecentAppending,
  homeRecentLoaded,
  homeRecentError,
  homeRecentTotal,
  boardSort,
  boardTag,
  loadHomeRecentNotes,
  noteKey,
} from './dashboard.js';
import { configureVaultRuntime, createLocalRuntime, createCloudRuntime } from './vault/runtime.js';

// The dashboard routes every list through the vault runtime, so each test
// installs the runtime it means explicitly — the same act main.js performs
// before mounting App. No test-global silent Local default.

const CLOUD_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];
const UUID_1 = '123e4567-e89b-42d3-a456-426614174001';
const UUID_2 = '123e4567-e89b-42d3-a456-426614174002';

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

// Routes the fetch mock by URL prefix; every call is recorded for the
// request-shape assertions.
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
  configureVaultRuntime(createLocalRuntime());
  homeRecentNotes.set([]);
  homeRecentHasMore.set(true);
  homeRecentLoading.set(false);
  homeRecentLoaded.set(false);
  homeRecentError.set(null);
  homeRecentTotal.set(null);
  boardSort.set('modified');
  boardTag.set('');
});

test('loadHomeRecentNotes загружает заметки и обновляет store', async () => {
  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 2 });
    if (url.startsWith('/api/notes/recent')) {
      return jsonResponse(200, [
        { path: 'notes/a.md', name: 'A' },
        { path: 'notes/b.md', name: 'B' },
      ]);
    }
    return jsonResponse(500, {});
  });

  assert.equal(get(homeRecentLoaded), false);
  await loadHomeRecentNotes();

  assert.equal(get(homeRecentNotes).length, 2);
  assert.equal(get(homeRecentLoaded), true);
  assert.equal(get(homeRecentNotes)[0].id, 'notes/a.md', 'Local identity is the path');
  assert.equal(get(homeRecentHasMore), false);
  assert.equal(get(homeRecentLoading), false);
});

test('loadHomeRecentNotes keeps the Local recent+count request shapes through the runtime', async () => {
  const calls = installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 7 });
    if (url.startsWith('/api/notes/recent')) return jsonResponse(200, [{ path: 'notes/a.md', name: 'A' }]);
    return jsonResponse(500, {});
  });
  boardSort.set('title');
  boardTag.set('work');

  await loadHomeRecentNotes();

  const recent = calls.find((call) => call.url.startsWith('/api/notes/recent?'));
  assert.equal(recent.url, '/api/notes/recent?limit=36&offset=0&sort=title&tag=work');
  const count = calls.find((call) => call.url.startsWith('/api/notes/recent/count'));
  assert.equal(count.url, '/api/notes/recent/count?tag=work');
  assert.equal(get(homeRecentTotal), 7);
});

test('loadHomeRecentNotes keeps the list-carried card state on the refs the board renders', async () => {
  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 1 });
    if (url.startsWith('/api/notes/recent')) {
      return jsonResponse(200, [{
        path: 'notes/a.md', name: 'A', color: 'red',
        lastOpened: '2026-12-18T09:00:00.000Z', locked: false, conflict: true,
      }]);
    }
    return jsonResponse(500, {});
  });

  await loadHomeRecentNotes();

  const [ref] = get(homeRecentNotes);
  assert.equal(ref.color, 'red', 'the accent color reaches the board data');
  assert.equal(ref.lastOpened, '2026-12-18T09:00:00.000Z', 'the opened-date fallback reaches the board data');
  assert.equal(ref.locked, false, 'an explicit false locked survives into the board data');
  assert.equal(ref.conflict, true, 'the conflict mark reaches the board data');
});

test('loadHomeRecentNotes ставит hasMore=true если вернулась полная страница', async () => {
  const fullPage = Array.from({ length: 36 }, (_, i) => ({ path: `notes/n${i}.md`, name: `N${i}` }));
  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 36 });
    return jsonResponse(200, fullPage);
  });

  await loadHomeRecentNotes();

  assert.equal(get(homeRecentHasMore), true);
});

test('loadHomeRecentNotes с append дописывает новые заметки', async () => {
  homeRecentNotes.set([{ id: 'notes/a.md', path: 'notes/a.md', name: 'A' }]);
  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 2 });
    return jsonResponse(200, [
      { path: 'notes/a.md', name: 'A' },
      { path: 'notes/b.md', name: 'B' },
    ]);
  });

  await loadHomeRecentNotes({ append: true });

  const notes = get(homeRecentNotes);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].path, 'notes/a.md');
  assert.equal(notes[1].path, 'notes/b.md');
});

test('loadHomeRecentNotes дедуплицирует при append по id заметки', async () => {
  homeRecentNotes.set([
    { id: 'notes/a.md', path: 'notes/a.md', name: 'A' },
    { id: 'notes/b.md', path: 'notes/b.md', name: 'B' },
  ]);
  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 3 });
    return jsonResponse(200, [
      { path: 'notes/a.md', name: 'A' },
      { path: 'notes/b.md', name: 'B' },
      { path: 'notes/c.md', name: 'C' },
    ]);
  });

  await loadHomeRecentNotes({ append: true });

  const notes = get(homeRecentNotes);
  assert.equal(notes.length, 3);
  assert.equal(notes[2].path, 'notes/c.md');
});

test('loadHomeRecentNotes append сохраняет прежний total, когда страница его не несёт', async () => {
  homeRecentNotes.set([{ id: 'notes/a.md', path: 'notes/a.md', name: 'A' }]);
  homeRecentTotal.set(5);
  const calls = installFetch((url) => {
    // The Local adapter skips the count on append (offset > 0): no count call at all.
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(500, {});
    return jsonResponse(200, [{ path: 'notes/b.md', name: 'B' }]);
  });

  await loadHomeRecentNotes({ append: true });

  assert.equal(get(homeRecentTotal), 5, 'the caller keeps its prior total');
  assert.equal(calls.some((call) => call.url.startsWith('/api/notes/recent/count')), false, 'append sends no count request');
});

test('loadHomeRecentNotes защищён от параллельных вызовов', async () => {
  let calls = 0;
  homeRecentLoading.set(true);
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(200, []);
  };

  await loadHomeRecentNotes();
  assert.equal(calls, 0, 'fetch не должен вызываться, если loading=true');
  homeRecentLoading.set(false);
});

test('loadHomeRecentNotes обрабатывает HTTP ошибку без crash', async () => {
  installFetch(() => jsonResponse(500, { error: 'internal' }));

  await loadHomeRecentNotes();

  assert.equal(get(homeRecentNotes).length, 0);
  assert.equal(get(homeRecentLoading), false);
});

test('loadHomeRecentNotes сохраняет ошибку для показа в UI', async () => {
  installFetch(() => jsonResponse(500, { error: 'internal' }));

  await loadHomeRecentNotes();

  assert.ok(get(homeRecentError), 'ошибка загрузки должна попасть в homeRecentError');
});

test('loadHomeRecentNotes очищает ошибку после успешной загрузки', async () => {
  installFetch(() => jsonResponse(500, { error: 'internal' }));
  await loadHomeRecentNotes();
  assert.ok(get(homeRecentError));

  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 1 });
    return jsonResponse(200, [{ path: 'notes/a.md', name: 'A' }]);
  });
  await loadHomeRecentNotes();

  assert.equal(get(homeRecentError), null);
  assert.equal(get(homeRecentNotes).length, 1);
});

test('loadHomeRecentNotes обрабатывает не-массив ответ', async () => {
  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 0 });
    return jsonResponse(200, { unexpected: 'shape' });
  });

  await loadHomeRecentNotes();

  assert.deepEqual(get(homeRecentNotes), []);
});

test('сбой count не отклоняет список: total null, заметки на месте', async () => {
  installFetch((url) => {
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(500, { detail: 'count failed' });
    return jsonResponse(200, [{ path: 'notes/a.md', name: 'A' }]);
  });

  await loadHomeRecentNotes();

  assert.equal(get(homeRecentNotes).length, 1, 'the recent list stands');
  assert.equal(get(homeRecentTotal), null, 'a count failure answers total null');
  assert.equal(get(homeRecentError), null, 'the list itself did not fail');
});

test('noteKey берёт identity из id, а у path-only объекта — из пути (Local)', () => {
  assert.equal(noteKey({ id: 'uuid-1', path: 'notes/Display.md' }), 'uuid-1');
  assert.equal(noteKey({ path: 'notes/a.md' }), 'notes/a.md');
  assert.equal(noteKey(null), '');
});

// --- The Cloud runtime: only limit/offset leave the process, and identity is the UUID ---

test('Cloud: список идёт в /api/cloud/notes только с limit и offset, без Local sort и tag', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  boardSort.set('title');
  boardTag.set('work');
  const calls = installFetch((url, init) => {
    if (url.startsWith('/api/cloud/notes')) {
      return jsonResponse(200, { notes: [cloudSummary()], total: 1, limit: 36, offset: 0, hasMore: false });
    }
    return jsonResponse(500, { detail: 'unexpected', code: 'unexpected' });
  });

  await loadHomeRecentNotes();

  assert.equal(calls.length, 1, 'one list request, no count request in Cloud');
  assert.equal(calls[0].url, '/api/cloud/notes?limit=36&offset=0', 'no sort, no tag, no Local URL');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls.some((call) => call.url.startsWith('/api/notes/recent')), false, 'no Local recent request');
  const notes = get(homeRecentNotes);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].id, UUID_1, 'Cloud identity is the UUID');
  assert.equal(notes[0].path, 'notes/Work/Alpha.md', 'path is display-only');
  assert.equal('color' in notes[0], false, 'no Local-only card fields on a Cloud ref');
  assert.equal('lastOpened' in notes[0], false);
  assert.equal('locked' in notes[0], false);
  assert.equal('conflict' in notes[0], false);
  assert.equal(get(homeRecentTotal), 1);
  assert.equal(get(homeRecentHasMore), false);
});

test('Cloud: append дедуплицирует по id, а не по отображаемому пути', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  const pages = {
    '/api/cloud/notes?limit=36&offset=0': { notes: [cloudSummary()], total: 2, hasMore: true },
    '/api/cloud/notes?limit=36&offset=1': {
      // The same note answered under a new display path, plus a new note.
      notes: [cloudSummary({ path: 'Renamed/Alpha.md' }), cloudSummary({ id: UUID_2, path: 'Beta.md', name: 'Beta' })],
      total: 2,
      hasMore: false,
    },
  };
  const calls = installFetch((url) => jsonResponse(200, pages[url] ?? { notes: [], total: 0, hasMore: false }));

  await loadHomeRecentNotes();
  await loadHomeRecentNotes({ append: true });

  const notes = get(homeRecentNotes);
  assert.deepEqual(notes.map((note) => note.id), [UUID_1, UUID_2], 'the renamed duplicate is dropped by id');
  assert.equal(notes[0].path, 'notes/Work/Alpha.md', 'the first answer keeps its display path');
  assert.equal(calls.filter((call) => call.url.includes('offset=1')).length, 1);
});

test('Cloud: отказ списка попадает в homeRecentError, Local-адреса не зовутся', async () => {
  configureVaultRuntime(createCloudRuntime({ user: { id: 'user-1' }, vaultId: 'vault-1', capabilities: CLOUD_CAPABILITIES }));
  const calls = installFetch((url) => {
    if (url.startsWith('/api/cloud/notes')) return jsonResponse(500, { detail: 'boom', code: 'internal_error' });
    return jsonResponse(500, {});
  });

  await loadHomeRecentNotes();

  assert.ok(get(homeRecentError), 'the Cloud failure is surfaced');
  assert.equal(get(homeRecentNotes).length, 0);
  assert.equal(calls.every((call) => call.url.startsWith('/api/cloud/')), true, 'only Cloud URLs were requested');
});

test('колонки доски: предлагаются только те, что влезают', async () => {
  const { fittingColumnCounts, boardColumnCount } = await import('./dashboard.js');
  assert.deepEqual(fittingColumnCounts(1008), [2, 3]); // 1440 с открытой боковой панелью
  assert.deepEqual(fittingColumnCounts(1344), [2, 3, 4]); // 1440 без панели
  assert.deepEqual(fittingColumnCounts(500), []);
  assert.deepEqual(fittingColumnCounts(0), []);
  assert.equal(boardColumnCount('4', [2, 3]), 3);
  assert.equal(boardColumnCount('4', [2, 3, 4]), 4);
  assert.equal(boardColumnCount('2', [2, 3]), 2);
  assert.equal(boardColumnCount('3', []), 1);
});

test('homeRecentAppending toggles only on append, stale sort/tag responses are discarded, and append reads live store after await', async () => {
  // Non-append keeps homeRecentAppending false.
  let seenDuringRefresh = null;
  installFetch((url) => {
    seenDuringRefresh = get(homeRecentAppending);
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 1 });
    return jsonResponse(200, [{ path: 'notes/a.md', name: 'A' }]);
  });
  await loadHomeRecentNotes();
  assert.equal(seenDuringRefresh, false);
  assert.equal(get(homeRecentAppending), false);

  // Append toggles homeRecentAppending true while in-flight and preserves live mutations after await.
  let releaseAppend;
  installFetch(() => new Promise((resolve) => {
    releaseAppend = () => resolve(jsonResponse(200, [{ path: 'notes/c.md', name: 'C' }]));
  }));
  homeRecentNotes.set([{ id: 'notes/a.md', path: 'notes/a.md', name: 'A' }]);
  const appendPromise = loadHomeRecentNotes({ append: true });
  assert.equal(get(homeRecentAppending), true);
  // Simulate live pin/recolor/delete occurring during pagination.
  homeRecentNotes.set([{ id: 'notes/a.md', path: 'notes/a.md', name: 'A', pinned: true }]);
  releaseAppend();
  await appendPromise;
  assert.equal(get(homeRecentAppending), false);
  assert.equal(get(homeRecentNotes)[0].pinned, true, 'live store mutation survives append');
  assert.deepEqual(get(homeRecentNotes).map((n) => n.path), ['notes/a.md', 'notes/c.md']);

  // Stale sort/tag response is discarded and triggers a follow-up reload with the new filter.
  let firstCall = true;
  const requestedUrls = [];
  let releaseFirst;
  boardTag.set('old');
  installFetch((url) => {
    requestedUrls.push(url);
    if (firstCall && url.startsWith('/api/notes/recent?')) {
      firstCall = false;
      return new Promise((resolve) => {
        releaseFirst = () => resolve(jsonResponse(200, [{ path: 'notes/stale.md', name: 'Stale' }]));
      });
    }
    if (url.startsWith('/api/notes/recent/count')) return jsonResponse(200, { total: 1 });
    return jsonResponse(200, [{ path: 'notes/fresh.md', name: 'Fresh' }]);
  });
  const staleLoad = loadHomeRecentNotes();
  boardTag.set('new');
  releaseFirst();
  await staleLoad;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(get(homeRecentNotes).map((n) => n.path), ['notes/fresh.md']);
  assert.ok(requestedUrls.some((u) => u.includes('tag=new')));
});
