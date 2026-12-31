import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';

class MemoryStorage {
  constructor(initial = {}) {
    this.store = new Map(Object.entries(initial));
  }

  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }

  setItem(key, value) {
    this.store.set(key, String(value));
  }

  removeItem(key) {
    this.store.delete(key);
  }
}

global.localStorage = new MemoryStorage({
  theme: 'nord',
  themeMode: 'dark',
  fontFamily: 'Fira Code',
  fontFamilyDefaultGolos: 'true',
  fontSize: 'large',
  lineHeight: 'relaxed',
  contentWidth: 'wide',
  contentWidthDefaultSnug: 'true',
  editorFontSize: 'small',
  noteView: 'board',
  boardColumns: '4',
  boardGroupByColor: 'true',
});

const stores = await import('./stores.js');

function storesTest(name, fn) {
  test(name, { concurrency: false }, fn);
}

storesTest('stores читают стартовые значения из localStorage', () => {
  assert.equal(get(stores.activeTheme), 'fjord');
  assert.equal(get(stores.themeMode), 'dark');
  assert.equal(get(stores.fontFamily), 'JetBrains Mono');
  assert.equal(get(stores.fontSize), 'large');
  assert.equal(get(stores.lineHeight), 'relaxed');
  assert.equal(get(stores.contentWidth), 'wide');
  assert.equal(get(stores.editorFontSize), 'small');
  assert.equal(get(stores.noteView), 'board');
  assert.equal(get(stores.boardColumns), '4');
  assert.equal(get(stores.boardGroupByColor), true);
  assert.equal(get(stores.searchQuery), '');
  assert.deepEqual(get(stores.searchResults), []);
  assert.equal(get(stores.isSearching), false);
  assert.deepEqual(get(stores.editorState), { path: null, dirty: false, saving: false });
});

storesTest('stores сохраняют изменения обратно в localStorage', () => {
  stores.activeTheme.set('washi');
  stores.themeMode.set('light');
  stores.fontFamily.set('JetBrains Mono');
  stores.fontSize.set('medium');
  stores.lineHeight.set('normal');
  stores.contentWidth.set('medium');
  stores.editorFontSize.set('large');
  stores.noteView.set('list');
  stores.boardColumns.set('2');
  stores.boardGroupByColor.set(false);

  assert.equal(global.localStorage.getItem('theme'), 'washi');
  assert.equal(global.localStorage.getItem('themeMode'), 'light');
  assert.equal(global.localStorage.getItem('darkMode'), 'false');
  assert.equal(global.localStorage.getItem('fontFamily'), 'JetBrains Mono');
  assert.equal(global.localStorage.getItem('fontSize'), 'medium');
  assert.equal(global.localStorage.getItem('lineHeight'), 'normal');
  assert.equal(global.localStorage.getItem('contentWidth'), 'medium');
  assert.equal(global.localStorage.getItem('editorFontSize'), 'large');
  assert.equal(global.localStorage.getItem('noteView'), 'list');
  assert.equal(global.localStorage.getItem('boardColumns'), '2');
  assert.equal(global.localStorage.getItem('boardGroupByColor'), 'false');

  stores.themeMode.set('system');
  assert.equal(global.localStorage.getItem('themeMode'), 'system');
  assert.equal(global.localStorage.getItem('darkMode'), null);
});

storesTest('ширина контента: по умолчанию Узкая, прежние «Средняя» и «Очень широкая» переносятся один раз', async () => {
  const fresh = async (initial, tag) => {
    global.localStorage = new MemoryStorage(initial);
    return import(`./stores.js?width-${tag}`);
  };
  assert.equal(get((await fresh({}, 'new')).contentWidth), 'snug');
  assert.equal(get((await fresh({ contentWidth: 'wide' }, 'old')).contentWidth), 'snug');
  assert.equal(get((await fresh({ contentWidth: 'narrow' }, 'narrow')).contentWidth), 'narrow');
  // After the move the person's later choice of Very wide stays.
  assert.equal(get((await fresh({ contentWidth: 'wide', contentWidthDefaultSnug: 'true' }, 'chosen')).contentWidth), 'wide');
});

storesTest('шрифт по умолчанию: Golos Text, прежний IBM Plex Sans переносится один раз', async () => {
  const fresh = async (initial, tag) => {
    global.localStorage = new MemoryStorage(initial);
    return import(`./stores.js?font-${tag}`);
  };
  assert.equal(get((await fresh({}, 'new')).fontFamily), 'Golos Text');
  assert.equal(get((await fresh({ fontFamily: 'IBM Plex Sans' }, 'old-default')).fontFamily), 'Golos Text');
  assert.equal(get((await fresh({ fontFamily: 'IBM Plex Sans', fontFamilyDefaultGolos: 'true' }, 'chosen-plex')).fontFamily), 'IBM Plex Sans');
  assert.equal(get((await fresh({ fontFamily: 'Source Serif 4' }, 'serif')).fontFamily), 'Source Serif 4');
});
