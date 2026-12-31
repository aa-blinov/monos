import test from 'node:test';
import assert from 'node:assert/strict';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';

const installCloudWithExport = () => configureVaultRuntime(createCloudRuntime({
  vaultId: 'v1',
  capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'export'],
}));

test.beforeEach(() => installCloudWithExport());
test.afterEach(() => configureVaultRuntime(null));

test('capturePrintAppearance берёт цветовые токены, радиус и интерлиньяж из документа', async () => {
  const { capturePrintAppearance } = await import('./print.js');
  const originalDocument = globalThis.document;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  globalThis.document = {
    documentElement: {
      lang: 'ru',
      dataset: { theme: 'fjord', mode: 'dark' },
      style: { getPropertyValue: (key) => key === '--line-height' ? '1.8' : '' },
    },
  };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (key) => ({
      '--bg-primary': '#2e3440',
      '--bg-secondary': '#3b4252',
      '--radius': '8px',
    }[key] || ''),
  });
  try {
    const appearance = capturePrintAppearance({ lineHeight: 'spaced' });
    assert.equal(appearance.mode, 'dark');
    assert.equal(appearance.colors['--bg-primary'], '#2e3440');
    assert.equal(appearance.colors['--bg-secondary'], '#3b4252');
    const { themes } = await import('./themes.js');
    assert.equal(appearance.colors['--code-keyword'], themes.fjord.dark['--code-keyword']);
    assert.equal(appearance.radius, 8);
    assert.equal(appearance.lineHeight, 1.8);
    assert.equal(appearance.locale, 'ru');
  } finally {
    globalThis.document = originalDocument;
    globalThis.getComputedStyle = originalGetComputedStyle;
  }
});

test('явная тема не читает CSS текущего светлого документа', async () => {
  const { capturePrintAppearance } = await import('./print.js');
  const originalDocument = globalThis.document;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  globalThis.document = {
    documentElement: {
      dataset: { theme: 'washi', mode: 'light' },
      style: { getPropertyValue: () => '' },
    },
  };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (key) => key === '--bg-primary' ? '#fbf1c7' : '',
  });
  try {
    const { themes } = await import('./themes.js');
    const appearance = capturePrintAppearance({ theme: 'nord', mode: 'dark', lineHeight: 'normal' });
    assert.equal(appearance.colors['--bg-primary'], themes.fjord.dark['--bg-primary']);
    assert.equal(appearance.colors['--code-keyword'], themes.fjord.dark['--code-keyword']);
  } finally {
    globalThis.document = originalDocument;
    globalThis.getComputedStyle = originalGetComputedStyle;
  }
});

test('openPrintView открывает Cloud print URL с appearance для заметки и дерева', async () => {
  const { openPrintView } = await import('./print.js');
  const originalDocument = globalThis.document;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const originalWindow = globalThis.window;
  globalThis.document = {
    documentElement: {
      dataset: { theme: 'washi', mode: 'dark' },
      style: { getPropertyValue: () => '' },
    },
  };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (key) => ({ '--bg-primary': '#282828', '--radius': '6px' }[key] || ''),
  });
  const opened = [];
  globalThis.window = { open: (url) => { opened.push(url); return {}; } };
  try {
    openPrintView({ scope: 'note', path: 'notes/a b.md', id: '123e4567-e89b-42d3-a456-426614174000' });
    openPrintView({ scope: 'tree', path: 'base/Topic' });
    openPrintView({ scope: 'tree' });
    const noteUrl = new URL(opened[0], 'http://localhost');
    assert.equal(noteUrl.pathname, '/api/cloud/print/note');
    assert.equal(noteUrl.searchParams.get('id'), '123e4567-e89b-42d3-a456-426614174000');
    assert.equal(JSON.parse(noteUrl.searchParams.get('appearance')).mode, 'dark');
    const folderUrl = new URL(opened[1], 'http://localhost');
    assert.equal(folderUrl.pathname, '/api/cloud/print/tree');
    assert.equal(folderUrl.searchParams.get('path'), 'base/Topic');
    const treeUrl = new URL(opened[2], 'http://localhost');
    assert.equal(treeUrl.pathname, '/api/cloud/print/tree');
    assert.equal(treeUrl.searchParams.has('path'), false);
  } finally {
    globalThis.document = originalDocument;
    globalThis.getComputedStyle = originalGetComputedStyle;
    globalThis.window = originalWindow;
  }
});

test('openPrintView refuses Cloud without export capability before window.open', async () => {
  configureVaultRuntime(createCloudRuntime({
    vaultId: 'v1',
    capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
  }));
  const { openPrintView } = await import('./print.js');
  const originalWindow = globalThis.window;
  let opened = 0;
  globalThis.window = { open: () => { opened += 1; return {}; } };
  try {
    assert.throws(() => openPrintView({ scope: 'note', path: 'notes/a.md' }), { code: 'capability_required' });
    assert.equal(opened, 0);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('openPrintView refuses an unconfigured runtime before window.open', async () => {
  configureVaultRuntime(null);
  const { openPrintView } = await import('./print.js');
  const originalWindow = globalThis.window;
  let opened = 0;
  globalThis.window = { open: () => { opened += 1; return {}; } };
  try {
    assert.throws(() => openPrintView({ scope: 'note', path: 'notes/a.md' }), { code: 'vault_runtime_missing' });
    assert.equal(opened, 0);
  } finally {
    globalThis.window = originalWindow;
  }
});
