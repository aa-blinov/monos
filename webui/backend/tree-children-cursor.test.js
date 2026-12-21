import test from 'node:test';
import assert from 'node:assert/strict';
import { bootVault } from './support/vault.js';

test('tree children cursor keeps existing rows stable when an earlier row is inserted', async () => {
  const vault = await bootVault({
    files: {
      'A.md': '# A',
      'C.md': '# C',
      'E.md': '# E',
      'Work/B.md': '# B',
      'Work/C.md': '# C',
    },
  });
  try {
    const first = await vault.get('/api/tree/children', { query: { path: 'notes', limit: 2 } });
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(first.data.children.map((child) => child.path), ['notes/Work', 'notes/A.md']);
    assert.equal(first.data.children_has_more, true);
    assert.equal(typeof first.data.next_cursor, 'string');
    assert.ok(first.data.next_cursor.length > 0);

    const offsetPage = await vault.get('/api/tree/children', { query: { path: 'notes', limit: 2, offset: 1 } });
    assert.equal(offsetPage.status, 200, offsetPage.text);
    assert.deepEqual(offsetPage.data.children.map((child) => child.path), ['notes/A.md', 'notes/C.md']);
    assert.equal(typeof offsetPage.data.next_cursor, 'string');
    const offsetEnd = await vault.get('/api/tree/children', { query: { path: 'notes', limit: 2, offset: 2 } });
    assert.equal(offsetEnd.status, 200, offsetEnd.text);
    assert.equal(offsetEnd.data.next_cursor, null);

    const crossParent = await vault.get('/api/tree/children', {
      query: { path: 'notes/Work', limit: 1, cursor: first.data.next_cursor },
    });
    assert.equal(crossParent.status, 400, crossParent.text);
    assert.equal(crossParent.data.code, 'invalid_cursor');

    // Insert before the cursor without going through the watcher: this test is about the SQL keyset,
    // not about how quickly a file event reaches the index.
    const { getDb } = await import('./database.js');
    getDb().prepare(`
      INSERT INTO notes_index (path, name, is_dir, parent_path, title, content, tags, category, date_created, last_opened)
      VALUES ('notes/0.md', '0.md', 0, 'notes', '0', '', '[]', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
    `).run();

    const second = await vault.get('/api/tree/children', {
      query: { path: 'notes', limit: 2, cursor: first.data.next_cursor },
    });
    assert.equal(second.status, 200, second.text);
    assert.deepEqual(second.data.children.map((child) => child.path), ['notes/C.md', 'notes/E.md']);
    assert.equal(second.data.children_has_more, false);
    assert.equal(second.data.next_cursor, null);

    const combined = await vault.get('/api/tree/children', {
      query: { path: 'notes', limit: 2, offset: 1, cursor: first.data.next_cursor },
    });
    assert.equal(combined.status, 400, combined.text);
    assert.equal(combined.data.code, 'invalid_cursor');

    const malformed = await vault.get('/api/tree/children', {
      query: { path: 'notes', limit: 2, cursor: 'not-a-cursor' },
    });
    assert.equal(malformed.status, 400, malformed.text);
    assert.equal(malformed.data.code, 'invalid_cursor');
    assert.equal(malformed.text.includes('not-a-cursor'), false);

    const workFirst = await vault.get('/api/tree/children', { query: { path: 'notes/Work', limit: 1 } });
    assert.equal(workFirst.status, 200, workFirst.text);
    assert.equal(typeof workFirst.data.next_cursor, 'string');
    getDb().prepare("DELETE FROM notes_index WHERE path = 'notes/Work' OR parent_path = 'notes/Work'").run();
    const missingFolder = await vault.get('/api/tree/children', {
      query: { path: 'notes/Work', limit: 1, cursor: workFirst.data.next_cursor },
    });
    assert.equal(missingFolder.status, 404, missingFolder.text);
    assert.equal(missingFolder.data.code, 'folder_not_found');
  } finally {
    await vault.stop();
  }
});
