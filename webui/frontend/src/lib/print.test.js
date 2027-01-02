import test from 'node:test';
import assert from 'node:assert/strict';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';

const installCloudWithExport = () => configureVaultRuntime(createCloudRuntime({
  vaultId: 'v1',
  capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'export'],
}));

test.beforeEach(() => installCloudWithExport());
test.afterEach(() => configureVaultRuntime(null));

test('capturePrintAppearance: светлые цвета палитры даже в тёмном режиме, шрифт, интерлиньяж и язык', async () => {
  const { capturePrintAppearance } = await import('./print.js');
  const { themes } = await import('./themes.js');
  const originalDocument = globalThis.document;
  globalThis.document = { documentElement: { lang: 'ru', dataset: { theme: 'fjord', mode: 'dark' } } };
  try {
    const appearance = capturePrintAppearance({ font: 'Source Serif 4', lineHeight: 'spaced' });
    assert.equal(appearance.colors['--text-primary'], themes.fjord.light['--text-primary']);
    assert.equal(appearance.colors['--blue'], themes.fjord.light['--blue']);
    assert.ok(Object.values(appearance.colors).every((color) => /^#[0-9a-f]{6}$/i.test(color)), 'the server takes six hex digits only');
    assert.equal(appearance.font, 'Source Serif 4');
    assert.equal(appearance.lineHeight, 1.8);
    assert.equal(appearance.locale, 'ru');
    assert.equal(capturePrintAppearance({ theme: 'nord' }).colors['--blue'], themes.fjord.light['--blue'], 'an old palette name still works');
  } finally {
    globalThis.document = originalDocument;
  }
});

test('openPrintView открывает Cloud print URL с appearance для заметки и дерева', async () => {
  const { openPrintView } = await import('./print.js');
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = {
    documentElement: {
      dataset: { theme: 'washi', mode: 'dark' },
      style: { getPropertyValue: () => '' },
    },
  };
  const opened = [];
  globalThis.window = { open: (url) => { opened.push(url); return {}; } };
  try {
    openPrintView({ scope: 'note', path: 'notes/a b.md', id: '123e4567-e89b-42d3-a456-426614174000' });
    openPrintView({ scope: 'tree', path: 'base/Topic' });
    openPrintView({ scope: 'tree' });
    const noteUrl = new URL(opened[0], 'http://localhost');
    assert.equal(noteUrl.pathname, '/api/cloud/print/note');
    assert.equal(noteUrl.searchParams.get('id'), '123e4567-e89b-42d3-a456-426614174000');
    assert.equal(JSON.parse(noteUrl.searchParams.get('appearance')).lineHeight, 1.625);
    const folderUrl = new URL(opened[1], 'http://localhost');
    assert.equal(folderUrl.pathname, '/api/cloud/print/tree');
    assert.equal(folderUrl.searchParams.get('path'), 'base/Topic');
    const treeUrl = new URL(opened[2], 'http://localhost');
    assert.equal(treeUrl.pathname, '/api/cloud/print/tree');
    assert.equal(treeUrl.searchParams.has('path'), false);
  } finally {
    globalThis.document = originalDocument;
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
