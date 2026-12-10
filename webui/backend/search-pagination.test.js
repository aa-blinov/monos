import test from 'node:test';
import assert from 'node:assert/strict';
import { bootVault } from './support/vault.js';

const files = Object.fromEntries(Array.from({ length: 55 }, (_, index) => [
  `Note ${String(index + 1).padStart(2, '0')}.md`,
  `# Note ${index + 1}\n\npagination marker`,
]));

test('search API paginates without breaking the legacy array response', async () => {
  const vault = await bootVault({ files });
  try {
    const legacy = await vault.post('/api/search', { body: { query: 'pagination marker', search_content: true } });
    assert.equal(legacy.status, 200, legacy.text);
    assert.ok(Array.isArray(legacy.data));
    assert.equal(legacy.data.length, 50);

    const first = await vault.post('/api/search', {
      body: { query: 'pagination marker', search_content: true, limit: 50, offset: 0 },
    });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.data.results.length, 50);
    assert.equal(first.data.total, 55);
    assert.equal(first.data.hasMore, true);
    assert.equal(first.data.limit, 50);
    assert.equal(first.data.offset, 0);

    const last = await vault.post('/api/search', {
      body: { query: 'pagination marker', search_content: true, limit: 50, offset: 50 },
    });
    assert.equal(last.status, 200, last.text);
    assert.equal(last.data.results.length, 5);
    assert.equal(last.data.total, 55);
    assert.equal(last.data.hasMore, false);
    assert.equal(last.data.offset, 50);

    for (const [body, code] of [
      [{ query: 'x', limit: 0 }, 'invalid_limit'],
      [{ query: 'x', limit: 201 }, 'invalid_limit'],
      [{ query: 'x', limit: 1.5 }, 'invalid_limit'],
      [{ query: 'x', offset: -1 }, 'invalid_offset'],
      [{ query: 'x', offset: 1.5 }, 'invalid_offset'],
    ]) {
      const invalid = await vault.post('/api/search', { body });
      assert.equal(invalid.status, 400, invalid.text);
      assert.equal(invalid.data.code, code);
    }
  } finally {
    await vault.stop();
  }
});
