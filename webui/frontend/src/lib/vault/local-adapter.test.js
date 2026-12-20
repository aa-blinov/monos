import test from 'node:test';
import assert from 'node:assert/strict';
import { get as getStore } from 'svelte/store';
import { createLocalAdapter } from './local-adapter.js';
import { localNoteRef } from './contract.js';
import { boardSort, boardTag } from '../dashboard.js';

const ALL_NOTE_CAPABILITIES = ['notes.list', 'notes.read', 'notes.create', 'notes.update'];

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// A fetch double that records every request and answers from a routing table.
// Returns { calls, restore }.
function installFetch(router) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const record = { url: String(url), method: init.method || 'GET', init };
    calls.push(record);
    const answer = router(record);
    if (!answer) throw new Error(`unexpected request: ${record.method} ${record.url}`);
    return jsonResponse(answer.status ?? 200, answer.body);
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

function withBoardState(sort, tag, fn) {
  const previousSort = getStore(boardSort);
  const previousTag = getStore(boardTag);
  boardSort.set(sort);
  boardTag.set(tag);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      boardSort.set(previousSort);
      boardTag.set(previousTag);
    });
}

test('listNotes keeps the current Local payload and maps cards to path-identified refs', async () => {
  const card = {
    path: 'notes/Folder/A.md', name: 'A', excerpt: 'ex', color: 'red', category: 'Work',
    tags: ['x'], modified: '2026-12-19T10:00:00.000Z', lastOpened: null, boardOrder: null,
    pinned: true, trashedAt: null, locked: false, conflict: false,
  };
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/notes/recent/count')) return { body: { total: 40 } };
    if (record.url.startsWith('/api/notes/recent')) return { body: [card] };
    return null;
  });
  try {
    await withBoardState('modified', '', async () => {
      const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
      const page = await adapter.listNotes({ limit: 36, offset: 0 });

      const recent = calls.find((call) => call.url.startsWith('/api/notes/recent?'));
      assert.ok(recent, 'the recent list was requested');
      assert.equal(recent.method, 'GET');
      assert.equal(recent.url, '/api/notes/recent?limit=36&offset=0&sort=modified');
      const count = calls.find((call) => call.url.startsWith('/api/notes/recent/count'));
      assert.ok(count, 'the total was requested');
      assert.equal(count.url, '/api/notes/recent/count');

      assert.equal(page.total, 40, 'the first page requests the count');
      assert.equal(page.hasMore, false, 'full-page heuristic: 1 note is not a full page of 36, whatever the total says');
      assert.equal(page.notes.length, 1);
      const ref = page.notes[0];
      assert.equal(ref.id, 'notes/Folder/A.md', 'Local identity is the path');
      assert.equal(ref.path, 'notes/Folder/A.md');
      assert.equal(ref.portablePath, 'Folder/A.md');
      assert.equal(ref.name, 'A');
      assert.equal(ref.isDir, false);
      assert.equal(ref.version, null, 'the list DTO carries no version: null, not fetched');
      assert.equal(ref.modified, '2026-12-19T10:00:00.000Z');
      assert.equal(ref.excerpt, 'ex');
      assert.equal(ref.category, 'Work');
      assert.deepEqual(ref.tags, ['x']);
      assert.equal(ref.pinned, true);
      // The list carries card state NoteCard reads directly off the ref.
      assert.equal(ref.color, 'red', 'the list-carried accent color survives the ref mapping');
      assert.equal(ref.lastOpened, null, 'an explicit null lastOpened is preserved');
      assert.equal(ref.locked, false, 'an explicit false locked is preserved, not truthiness-dropped');
      assert.equal(ref.conflict, false, 'an explicit false conflict is preserved');
    });
  } finally {
    restore();
  }
});

test('listNotes preserves color, lastOpened, locked and conflict from each card, including explicit false', async () => {
  const cards = [
    { path: 'notes/Folder/A.md', name: 'A', color: 'red', lastOpened: '2026-12-18T09:00:00.000Z', locked: true, conflict: true },
    { path: 'notes/Folder/B.md', name: 'B', color: null, lastOpened: null, locked: false, conflict: false },
    { path: 'notes/Folder/C.md', name: 'C' },
  ];
  const { restore } = installFetch((record) => {
    if (record.url.startsWith('/api/notes/recent/count')) return { body: { total: 3 } };
    if (record.url.startsWith('/api/notes/recent')) return { body: cards };
    return null;
  });
  try {
    await withBoardState('modified', '', async () => {
      const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
      const page = await adapter.listNotes({ limit: 36, offset: 0 });
      const [a, b, c] = page.notes;

      assert.equal(a.color, 'red', 'the accent color reaches the board ref');
      assert.equal(a.lastOpened, '2026-12-18T09:00:00.000Z', 'the opened-date fallback reaches the board ref');
      assert.equal(a.locked, true, 'a locked card stays locked on the ref');
      assert.equal(a.conflict, true, 'a conflicted card stays conflicted on the ref');

      assert.equal(b.color, null, 'an explicit null color is preserved, not dropped');
      assert.equal(b.lastOpened, null, 'an explicit null lastOpened is preserved');
      assert.equal(b.locked, false, 'an explicit false locked is preserved, not truthiness-dropped');
      assert.equal(b.conflict, false, 'an explicit false conflict is preserved');

      assert.equal('color' in c, false, 'an absent field stays absent: the helper ignores only undefined');
      assert.equal('lastOpened' in c, false);
      assert.equal('locked' in c, false);
      assert.equal('conflict' in c, false);
    });
  } finally {
    restore();
  }
});

test('listNotes sends the persisted Local sort and tag', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/notes/recent/count')) return { body: { total: 1 } };
    if (record.url.startsWith('/api/notes/recent')) return { body: [{ path: 'notes/A.md', name: 'A' }] };
    return null;
  });
  try {
    await withBoardState('title', 'work', async () => {
      const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
      const page = await adapter.listNotes({ limit: 36, offset: 0 });
      const recent = calls.find((call) => call.url.startsWith('/api/notes/recent?'));
      assert.equal(recent.url, '/api/notes/recent?limit=36&offset=0&sort=title&tag=work');
      const count = calls.find((call) => call.url.startsWith('/api/notes/recent/count'));
      assert.equal(count.url, '/api/notes/recent/count?tag=work');
      assert.equal(page.total, 1);
      assert.equal(page.hasMore, false, 'full-page heuristic: 1 note is not a full page of 36');
    });
  } finally {
    restore();
  }
});

test('listNotes tolerates a count failure: the recent list stands and total is null', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/notes/recent/count')) return { status: 500, body: { detail: 'count failed' } };
    if (record.url.startsWith('/api/notes/recent')) return { body: [{ path: 'notes/A.md', name: 'A' }] };
    return null;
  });
  try {
    await withBoardState('modified', '', async () => {
      const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
      const page = await adapter.listNotes({ limit: 36, offset: 0 });
      assert.equal(page.total, null, 'a count failure never rejects the authoritative recent list');
      assert.equal(page.notes.length, 1);
      assert.equal(page.notes[0].id, 'notes/A.md');
      assert.equal(page.hasMore, false, 'full-page heuristic: 1 note is not a full page of 36');
      assert.ok(calls.some((call) => call.url.startsWith('/api/notes/recent?')), 'the recent request was made');
      assert.ok(calls.some((call) => call.url.startsWith('/api/notes/recent/count')), 'the count was attempted on the first page');
    });
  } finally {
    restore();
  }
});

test('listNotes append (offset > 0) skips the count request and returns total null', async () => {
  const cards = Array.from({ length: 10 }, (_, i) => ({ path: `notes/n${i}.md`, name: `N${i}` }));
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/notes/recent/count')) return null; // must not be requested on append
    if (record.url.startsWith('/api/notes/recent')) return { body: cards };
    return null;
  });
  try {
    await withBoardState('modified', '', async () => {
      const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
      const page = await adapter.listNotes({ limit: 36, offset: 36 });
      assert.equal(calls.length, 1, 'only the recent request is made on append');
      assert.equal(calls[0].url, '/api/notes/recent?limit=36&offset=36&sort=modified');
      assert.equal(page.total, null, 'the caller preserves its prior total');
      assert.equal(page.notes.length, 10);
      assert.equal(page.hasMore, false, 'full-page heuristic: 10 notes are not a full page of 36');
    });
  } finally {
    restore();
  }
});

test('hasMore follows the full-page heuristic, not the total', async () => {
  const fullPage = Array.from({ length: 36 }, (_, i) => ({ path: `notes/f${i}.md`, name: `F${i}` }));
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/notes/recent/count')) return { body: { total: 36 } };
    if (record.url.startsWith('/api/notes/recent')) return { body: fullPage };
    return null;
  });
  try {
    await withBoardState('modified', '', async () => {
      const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
      const page = await adapter.listNotes({ limit: 36, offset: 0 });
      assert.equal(page.notes.length, 36);
      assert.equal(page.total, 36);
      assert.equal(page.hasMore, true, 'a full page means more may exist even when the total says otherwise');
    });
  } finally {
    restore();
  }
});

test('listNotes rejects when the authoritative recent request itself fails', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/notes/recent/count')) return { body: { total: 5 } };
    if (record.url.startsWith('/api/notes/recent')) return { status: 500, body: { detail: 'recent failed' } };
    return null;
  });
  try {
    await withBoardState('modified', '', async () => {
      const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
      await assert.rejects(adapter.listNotes({ limit: 36, offset: 0 }), (err) => {
        assert.equal(err.status, 500);
        return true;
      });
      assert.equal(
        calls.some((call) => call.url.startsWith('/api/notes/recent/count')),
        false,
        'the recent request is authoritative and is awaited first; no count follows its failure',
      );
    });
  } finally {
    restore();
  }
});

test('readNote keeps the /api/file then /api/file-info sequence and maps the snapshot', async () => {
  const content = '---\ntitle: "A"\n---\n\nBody';
  const info = {
    path: 'notes/Folder/A.md', name: 'A.md', is_dir: false, icon: null, color: 'red',
    size: 42, size_human: '42 B', modified: '2026-12-19T10:00:00.000Z', created: '2026-12-01T00:00:00.000Z',
    metadata: { title: 'A', date: '2026-12-01', category: 'Work', tags: ['x'] },
    properties: [{ key: 'status', type: 'text', value: 'open' }],
    locked: false, unlocked: true,
  };
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/file-info')) return { body: info };
    if (record.url.startsWith('/api/file')) return { body: { path: 'notes/Folder/A.md', content, version: 'v1' } };
    return null;
  });
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    const snapshot = await adapter.readNote(localNoteRef('notes/Folder/A.md'));

    assert.equal(calls.length, 2);
    assert.ok(calls[0].url.startsWith('/api/file?'), 'the content is read first');
    assert.ok(calls[1].url.startsWith('/api/file-info?'), 'the info follows');
    assert.equal(calls[0].url, '/api/file?path=notes%2FFolder%2FA.md');
    assert.equal(calls[1].url, '/api/file-info?path=notes%2FFolder%2FA.md');

    assert.equal(snapshot.content, content);
    assert.equal(snapshot.ref.id, 'notes/Folder/A.md');
    assert.equal(snapshot.ref.version, 'v1');
    assert.equal(snapshot.ref.name, 'A', 'the frontmatter title names the ref');
    assert.equal(snapshot.info.path, 'notes/Folder/A.md');
    assert.equal(snapshot.info.name, 'A.md', 'the file-info name passes through');
    assert.equal(snapshot.info.color, 'red');
    assert.equal(snapshot.info.modified, '2026-12-19T10:00:00.000Z');
    assert.equal(snapshot.info.created, '2026-12-01T00:00:00.000Z');
    assert.deepEqual(snapshot.info.metadata, { title: 'A', date: '2026-12-01', category: 'Work', tags: ['x'] });
    assert.equal('pinned' in snapshot.info.metadata, false, 'Local omitted pinned: it stays absent');
    assert.deepEqual(snapshot.info.properties, [{ key: 'status', type: 'text', value: 'open' }]);
    assert.equal(snapshot.info.locked, false);
    assert.equal(snapshot.info.unlocked, true);
    assert.equal(snapshot.info.is_dir, false, 'additional Local DTO fields are retained');
    assert.equal(snapshot.info.size, 42);
  } finally {
    restore();
  }
});

test('readNote passes a null metadata through and defaults locked/unlocked to false', async () => {
  const { restore } = installFetch((record) => {
    if (record.url.startsWith('/api/file-info')) {
      return {
        body: {
          path: 'notes/A.md', name: 'A.md', is_dir: false, icon: null, color: null, size: 1, size_human: '1 B',
          modified: 'm', created: 'c', metadata: null, properties: [], locked: false, unlocked: false,
        },
      };
    }
    if (record.url.startsWith('/api/file')) return { body: { path: 'notes/A.md', content: 'x', version: 'v1' } };
    return null;
  });
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    const snapshot = await adapter.readNote(localNoteRef('notes/A.md'));
    assert.equal(snapshot.info.metadata, null);
    assert.equal(snapshot.info.locked, false);
    assert.equal(snapshot.info.unlocked, false);
    assert.deepEqual(snapshot.info.properties, []);
    assert.equal(snapshot.info.color, null);
  } finally {
    restore();
  }
});

test('openRoute returns a ref without prefetching anything', async () => {
  const { calls, restore } = installFetch(() => null);
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    const result = await adapter.openRoute('Folder/A.md');
    assert.equal(calls.length, 0, 'no request is made');
    assert.equal(result.snapshot, undefined);
    assert.equal(result.ref.id, 'notes/Folder/A.md');
    assert.equal(result.ref.path, 'notes/Folder/A.md');
    assert.equal(result.ref.portablePath, 'Folder/A.md');
    assert.equal(result.ref.name, 'A');
    assert.equal(result.ref.isDir, false);
  } finally {
    restore();
  }
});

test('createNote keeps the current /api/notes/create payload', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url === '/api/notes/create') {
      return { body: { path: 'notes/Work/A.md', name: 'A.md', isDir: false } };
    }
    return null;
  });
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    const ref = await adapter.createNote({ title: 'A', category: 'Work', tags: ['x'], content: 'Body' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/notes/create');
    assert.deepEqual(JSON.parse(calls[0].init.body), { title: 'A', category: 'Work', tags: ['x'], content: 'Body' });
    assert.equal(ref.id, 'notes/Work/A.md');
    assert.equal(ref.path, 'notes/Work/A.md');
    assert.equal(ref.portablePath, 'Work/A.md');
    assert.equal(ref.name, 'A');
    assert.equal(ref.isDir, false);
  } finally {
    restore();
  }
});

test('createNote forwards the full payload unchanged, including openIfExists and future fields', async () => {
  // The pre-adapter wrapper posted the caller's payload whole; the backend reads
  // openIfExists (routes/notes.js) and answers an existing note 200 instead of a
  // 409. Editor's createLinkedNote and the modal's createToday both rely on it.
  const payload = { title: 'A', category: 'Daily', tags: [], content: '', openIfExists: true, futureField: 'kept' };
  const { calls, restore } = installFetch((record) => {
    if (record.url === '/api/notes/create') {
      return { body: { path: 'notes/Daily/A.md', name: 'A.md', isDir: false, existing: true } };
    }
    return null;
  });
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    const ref = await adapter.createNote(payload);

    assert.equal(calls.length, 1);
    assert.deepEqual(
      JSON.parse(calls[0].init.body),
      payload,
      'the request body is the caller’s payload unchanged — no field dropped, none added',
    );
    // The 200 open-existing answer maps to the ref that opens the existing note.
    assert.equal(ref.id, 'notes/Daily/A.md', 'the existing note’s path becomes the identity');
    assert.equal(ref.path, 'notes/Daily/A.md');
    assert.equal(ref.name, 'A');
  } finally {
    restore();
  }
});

test('createNote without openIfExists lets the 409 exists answer through with its path', async () => {
  const { restore } = installFetch((record) => {
    if (record.url === '/api/notes/create') {
      return { status: 409, body: { detail: 'taken', code: 'exists', path: 'notes/Daily/A.md' } };
    }
    return null;
  });
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    await assert.rejects(
      adapter.createNote({ title: 'A', category: 'Daily', tags: [], content: '' }),
      (err) => {
        assert.equal(err.status, 409);
        assert.equal(err.body?.code, 'exists');
        assert.equal(err.body?.path, 'notes/Daily/A.md', 'the modal’s 409 branch reads error.path');
        return true;
      },
    );
  } finally {
    restore();
  }
});

test('createNoteAt uses the explicit-create POST /api/file?path=…&create=1 path', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/file?')) {
      return {
        body: {
          path: 'notes/Folder/Copy.md', name: 'Copy.md', isDir: false, message: 'Saved',
          modified: '2026-12-19T11:00:00.000Z', version: 'v9',
        },
      };
    }
    return null;
  });
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    const ref = await adapter.createNoteAt({ portablePath: 'Folder/Copy.md', content: 'copy body' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/file?path=notes%2FFolder%2FCopy.md&create=1');
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'copy body' });
    assert.equal(ref.id, 'notes/Folder/Copy.md');
    assert.equal(ref.portablePath, 'Folder/Copy.md');
    assert.equal(ref.name, 'Copy');
    assert.equal(ref.version, 'v9');
    assert.equal(ref.modified, '2026-12-19T11:00:00.000Z');
  } finally {
    restore();
  }
});

test('updateNote keeps the current save payload with and without a base version', async () => {
  const { calls, restore } = installFetch((record) => {
    if (record.url.startsWith('/api/file?')) {
      return { body: { message: 'Saved', modified: '2026-12-19T12:00:00.000Z', version: 'v2' } };
    }
    return null;
  });
  try {
    const adapter = createLocalAdapter({ capabilities: ALL_NOTE_CAPABILITIES });
    const ref = localNoteRef('notes/Folder/A.md', { version: 'v1' });
    const saved = await adapter.updateNote(ref, { content: 'new text', baseVersion: 'v1' });
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/file?path=notes%2FFolder%2FA.md');
    assert.deepEqual(JSON.parse(calls[0].init.body), { content: 'new text', base_version: 'v1' });
    assert.equal(saved.version, 'v2');
    assert.equal(saved.modified, '2026-12-19T12:00:00.000Z');
    assert.equal(saved.ref.id, 'notes/Folder/A.md');
    assert.equal(saved.ref.version, 'v2');
    assert.equal(saved.ref.modified, '2026-12-19T12:00:00.000Z');

    await adapter.updateNote(ref, { content: 'no base' });
    assert.deepEqual(JSON.parse(calls[1].init.body), { content: 'no base' }, 'no base_version key without a base');

    await adapter.updateNote(ref, { content: 'leave', baseVersion: 'v1', keepalive: true });
    assert.equal(calls[2].init.keepalive, true, 'the keepalive flag reaches the transport');
  } finally {
    restore();
  }
});

test('a capability the adapter was not granted fails closed before transport', async () => {
  const { calls, restore } = installFetch(() => null);
  try {
    const adapter = createLocalAdapter({ capabilities: ['notes.list'] });
    await assert.rejects(
      adapter.readNote(localNoteRef('notes/A.md')),
      (err) => err.code === 'capability_required',
    );
    await assert.rejects(
      adapter.createNote({ title: 'A' }),
      (err) => err.code === 'capability_required',
    );
    await assert.rejects(
      adapter.updateNote(localNoteRef('notes/A.md'), { content: 'x' }),
      (err) => err.code === 'capability_required',
    );
    assert.equal(calls.length, 0, 'no transport call happens without the capability');
  } finally {
    restore();
  }
});
