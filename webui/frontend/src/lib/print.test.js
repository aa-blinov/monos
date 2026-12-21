import test from 'node:test';
import assert from 'node:assert/strict';
import { configureVaultRuntime, createCloudRuntime, createLocalRuntime } from './vault/runtime.js';

// Local transport is explicit in these Node tests; refusal cases replace it per test.
test.beforeEach(() => configureVaultRuntime(createLocalRuntime()));
test.afterEach(() => configureVaultRuntime(null));

const jsonResponse = (data, ok = true) => ({ ok, async json() { return data; } });

const withFetch = async (impl, fn) => {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = original; }
};

test('printNoteToPdf отправляет scope=note и путь', async () => {
  await withFetch(async (url, init) => {
    assert.match(String(url), /\/api\/print\/pdf$/);
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), { scope: 'note', path: 'notes/a.md' });
    return jsonResponse({ filePath: '/tmp/a.pdf' });
  }, async () => {
    const { printNoteToPdf } = await import('./print.js');
    const result = await printNoteToPdf('notes/a.md');
    assert.equal(result.filePath, '/tmp/a.pdf');
  });
});

test('printTreeToPdf по умолчанию печатает всё дерево', async () => {
  await withFetch(async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), { scope: 'tree', path: '' });
    return jsonResponse({ filePath: '/tmp/all.pdf' });
  }, async () => {
    const { printTreeToPdf } = await import('./print.js');
    assert.equal((await printTreeToPdf()).filePath, '/tmp/all.pdf');
  });
});

test('печать сообщает, что PDF доступен только в десктопном приложении', async () => {
  await withFetch(async () => jsonResponse({ detail: 'PDF export needs the desktop app' }, false), async () => {
    const { printNoteToPdf } = await import('./print.js');
    await assert.rejects(() => printNoteToPdf('notes/a.md'), /desktop app/);
  });
});

test('capturePrintAppearance берёт цветовые токены, радиус и интерлиньяж из документа', async () => {
  const { capturePrintAppearance } = await import('./print.js');
  const originalDocument = globalThis.document;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  globalThis.document = {
    documentElement: {
      lang: 'ru',
      dataset: { theme: 'nord', mode: 'dark' },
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
    assert.equal(appearance.colors['--code-keyword'], themes.nord.dark['--code-keyword']);
    assert.equal(appearance.radius, 8);
    assert.equal(appearance.lineHeight, 1.8);
    // The sheet declares the language the interface is drawn in, not a fixed English.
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
      dataset: { theme: 'gruvbox', mode: 'light' },
      style: { getPropertyValue: () => '' },
    },
  };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (key) => key === '--bg-primary' ? '#fbf1c7' : '',
  });
  try {
    const { themes } = await import('./themes.js');
    const appearance = capturePrintAppearance({ theme: 'nord', mode: 'dark', lineHeight: 'normal' });
    assert.equal(appearance.colors['--bg-primary'], themes.nord.dark['--bg-primary']);
    assert.equal(appearance.colors['--code-keyword'], themes.nord.dark['--code-keyword']);
  } finally {
    globalThis.document = originalDocument;
    globalThis.getComputedStyle = originalGetComputedStyle;
  }
});

test('PDF и print-view передают Appearance интерфейса', async () => {
  const { printNoteToPdf, openPrintView } = await import('./print.js');
  const originalDocument = globalThis.document;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const originalWindow = globalThis.window;
  globalThis.document = {
    documentElement: {
      dataset: { theme: 'gruvbox', mode: 'dark' },
      style: { getPropertyValue: () => '' },
    },
  };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (key) => ({
      '--bg-primary': '#282828',
      '--radius': '6px',
    }[key] || ''),
  });
  const opened = [];
  globalThis.window = { open: (url) => { opened.push(url); return {}; } };
  try {
    await withFetch(async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.appearance.mode, 'dark');
      assert.equal(body.appearance.colors['--bg-primary'], '#282828');
      return jsonResponse({ filePath: '/tmp/a.pdf' });
    }, () => printNoteToPdf('notes/a.md'));
    openPrintView({ scope: 'note', path: 'notes/a b.md' });
    openPrintView({ scope: 'tree' });
    const url = new URL(opened[0], 'http://localhost');
    assert.equal(url.pathname, '/api/print/note');
    assert.equal(url.searchParams.get('path'), 'notes/a b.md');
    assert.equal(JSON.parse(url.searchParams.get('appearance')).mode, 'dark');
    const treeUrl = new URL(opened[1], 'http://localhost');
    assert.equal(treeUrl.pathname, '/api/print/tree');
    assert.equal(treeUrl.searchParams.has('path'), false);
    assert.equal(JSON.parse(treeUrl.searchParams.get('appearance')).mode, 'dark');
  } finally {
    globalThis.document = originalDocument;
    globalThis.getComputedStyle = originalGetComputedStyle;
    globalThis.window = originalWindow;
  }
});

test('openPrintView собирает корректный адрес для обоих режимов', async () => {
  await withFetch(async () => jsonResponse({}), async () => {
    const { openPrintView } = await import('./print.js');
    // node:test has no window; the printer only uses window.open.
    const seen = [];
    const originalWindow = globalThis.window;
    globalThis.window = { open: (url) => { seen.push(url); return {}; } };
    try {
      openPrintView({ scope: 'note', path: 'notes/a b.md' });
      openPrintView({ scope: 'tree', path: 'base/Topic' });
      openPrintView({ scope: 'tree' });
    } finally {
      globalThis.window = originalWindow;
    }
    assert.equal(seen[0], '/api/print/note?path=notes%2Fa%20b.md');
    assert.equal(seen[1], '/api/print/tree?path=base%2FTopic');
    assert.equal(seen[2], '/api/print/tree');
  });
});

const installCloudRuntime = () => configureVaultRuntime(createCloudRuntime({
  vaultId: 'v1',
  capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
}));

test('printNoteToPdf refuses Cloud before fetch', async () => {
  installCloudRuntime();
  let calls = 0;
  await withFetch(async () => { calls += 1; return jsonResponse({}); }, async () => {
    const { printNoteToPdf } = await import('./print.js');
    await assert.rejects(() => printNoteToPdf('notes/a.md'), { code: 'capability_required' });
  });
  assert.equal(calls, 0);
});

test('printTreeToPdf refuses Cloud before fetch', async () => {
  installCloudRuntime();
  let calls = 0;
  await withFetch(async () => { calls += 1; return jsonResponse({}); }, async () => {
    const { printTreeToPdf } = await import('./print.js');
    await assert.rejects(() => printTreeToPdf(''), { code: 'capability_required' });
  });
  assert.equal(calls, 0);
});

test('printNoteToPdf refuses an unconfigured runtime before fetch', async () => {
  configureVaultRuntime(null);
  let calls = 0;
  await withFetch(async () => { calls += 1; return jsonResponse({}); }, async () => {
    const { printNoteToPdf } = await import('./print.js');
    await assert.rejects(() => printNoteToPdf('notes/a.md'), { code: 'vault_runtime_missing' });
  });
  assert.equal(calls, 0);
});

test('printTreeToPdf refuses an unconfigured runtime before fetch', async () => {
  configureVaultRuntime(null);
  let calls = 0;
  await withFetch(async () => { calls += 1; return jsonResponse({}); }, async () => {
    const { printTreeToPdf } = await import('./print.js');
    await assert.rejects(() => printTreeToPdf(''), { code: 'vault_runtime_missing' });
  });
  assert.equal(calls, 0);
});

test('openPrintView refuses Cloud before window.open', async () => {
  installCloudRuntime();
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
