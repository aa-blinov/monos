import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { clearTabs, closeTab, openTab, openTabs, renameTab, updateTabTitle } from './open-tabs.js';

test('openTabs tracks up to 12 tabs, updates titles, renames, and returns neighbor on close', () => {
  clearTabs();
  openTab({ id: 'a', path: 'notes/A.md', name: 'Alpha' });
  openTab({ id: 'b', path: 'notes/B.md', name: 'Beta' });
  openTab({ id: 'c', path: 'notes/C.md', name: 'Gamma' });
  assert.equal(get(openTabs).length, 3);

  updateTabTitle('b', 'Beta Updated');
  assert.equal(get(openTabs)[1].title, 'Beta Updated');

  renameTab('notes/C.md', { id: 'c', path: 'notes/C2.md', name: 'Gamma 2' });
  assert.equal(get(openTabs)[2].path, 'notes/C2.md');

  const neighbor = closeTab('b');
  assert.equal(neighbor.id, 'c');
  assert.equal(get(openTabs).length, 2);

  for (let i = 0; i < 15; i += 1) {
    openTab({ id: `n-${i}`, path: `notes/N${i}.md`, name: `Note ${i}` });
  }
  assert.equal(get(openTabs).length, 12);
  clearTabs();
});
