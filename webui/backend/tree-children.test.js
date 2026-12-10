import test from 'node:test';
import assert from 'node:assert/strict';
import { bootVault } from './support/vault.js';

function findNode(node, path) {
  if (!node) return null;
  if (node.path === path) return node;
  for (const child of node.children || []) {
    const found = findNode(child, path);
    if (found) return found;
  }
  return null;
}

test('tree children endpoint loads direct children page and root metadata', async () => {
  const vault = await bootVault({
    files: {
      'A.md': '# A',
      'Work/B.md': '# B',
      'Work/Nested/C.md': '---\npinned: true\n---\n\n# C',
    },
  });
  try {
    const first = await vault.get('/api/tree/children', { query: { path: 'notes', limit: 1, offset: 0 } });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.data.path, 'notes');
    assert.equal(first.data.children.length, 1);
    assert.equal(first.data.children[0].path, 'notes/Work');
    assert.equal(first.data.children[0].children_loaded, false);
    assert.deepEqual(first.data.children[0].children, []);
    assert.equal(first.data.children_has_more, true);
    assert.equal(first.data.children_total, 2);
    assert.equal(first.data.total_notes, 3);
    assert.deepEqual(first.data.pinned, [{ path: 'notes/Work/Nested/C.md', name: 'C' }]);

    const second = await vault.get('/api/tree/children', { query: { path: 'notes', limit: 1, offset: 1 } });
    assert.equal(second.status, 200, second.text);
    assert.equal(second.data.children.length, 1);
    assert.equal(second.data.children[0].path, 'notes/A.md');
    assert.equal(second.data.children_has_more, false);

    const work = await vault.get('/api/tree/children', { query: { path: 'notes/Work' } });
    assert.equal(work.status, 200, work.text);
    assert.deepEqual(work.data.children.map((child) => child.path), ['notes/Work/Nested', 'notes/Work/B.md']);
    const nested = work.data.children.find((child) => child.path === 'notes/Work/Nested');
    assert.equal(nested.children_loaded, false);
    assert.deepEqual(nested.children, []);

    const full = await vault.get('/api/tree');
    assert.equal(full.status, 200, full.text);
    assert.equal(findNode(full.data, 'notes/Work/Nested/C.md')?.metadata?.pinned, true);

    for (const [query, code] of [
      [{ path: 'notes/../outside' }, 'invalid_path'],
      [{ path: 'notes/Missing' }, 'folder_not_found'],
      [{ path: 'notes', limit: 0 }, 'invalid_limit'],
      [{ path: 'notes', limit: 501 }, 'invalid_limit'],
      [{ path: 'notes', offset: -1 }, 'invalid_offset'],
    ]) {
      const invalid = await vault.get('/api/tree/children', { query });
      assert.equal(invalid.status, code === 'folder_not_found' ? 404 : 400, invalid.text);
      assert.equal(invalid.data.code, code);
    }
  } finally {
    await vault.stop();
  }
});
