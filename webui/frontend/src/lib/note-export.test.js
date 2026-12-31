import test from 'node:test';
import assert from 'node:assert/strict';
import { exportFileName, fetchExportBundle, fetchNoteHtml, markdownToPlainText } from './note-export.js';
import { configureVaultRuntime, createCloudRuntime } from './vault/runtime.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
test.beforeEach(() => configureVaultRuntime(createCloudRuntime({
  vaultId: 'v1',
  capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'export'],
})));
test.afterEach(() => configureVaultRuntime(null));

const withFetch = async (impl, fn) => {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = original; }
};

test('имя файла берётся из заголовка и не содержит запрещённых символов', () => {
  assert.equal(exportFileName('Plan: Q4 / draft?', 'md'), 'Plan_ Q4 _ draft_.md');
  assert.equal(exportFileName('  ..hidden  ', 'txt'), 'hidden.txt');
  assert.equal(exportFileName('Заметка про чай.', 'html'), 'Заметка про чай.html');
  assert.equal(exportFileName('', 'pdf'), 'note.pdf');
});

test('plain text keeps the words and drops the markup', () => {
  const text = markdownToPlainText([
    '# Title',
    '',
    'Some **bold** and *soft* text with a [link](https://example.com) and `code`.',
    '',
    '- first item',
    '- [x] done task',
    '',
    '1. one',
    '2. two',
    '',
    '> quoted line',
    '',
    '```',
    'const a = 1;',
    '```',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| Alpha | 42 |',
  ].join('\n'));

  assert.match(text, /^Title\n\nSome bold and soft text with a link and code\.\n/);
  assert.ok(text.includes('- first item'));
  assert.ok(text.includes('- [x] done task'));
  assert.ok(text.includes('1. one\n2. two'));
  assert.ok(text.includes('quoted line'));
  assert.ok(text.includes('const a = 1;'));
  assert.ok(text.includes('Name\tValue'));
  assert.ok(text.includes('Alpha\t42'));
  assert.doesNotMatch(text, /\*\*|\[link\]|https:\/\/|`|^#/m);
  assert.ok(text.endsWith('\n'));
});

test('empty Markdown gives an empty text file, not a stray newline run', () => {
  assert.equal(markdownToPlainText(''), '\n');
  assert.equal(markdownToPlainText(undefined), '\n');
});

test('fetchNoteHtml asks the Cloud print view for the note and returns its document', async () => {
  const calls = [];
  const html = await withFetch(async (url) => {
    calls.push(url);
    return { ok: true, async text() { return '<!doctype html><title>Note</title>'; } };
  }, () => fetchNoteHtml({ id: UUID, path: 'notes/work/a b.md' }));

  assert.equal(calls[0], `/api/cloud/print/note?id=${UUID}`);
  assert.match(html, /<title>Note<\/title>/);
});

test('fetchNoteHtml reports the backend message when the note is missing', async () => {
  await withFetch(async () => ({
    ok: false,
    status: 404,
    async json() { return { detail: 'Note not found' }; },
  }), async () => {
    await assert.rejects(() => fetchNoteHtml({ id: UUID, path: 'notes/missing.md' }), /Note not found/);
  });
});

const installCloudRuntime = () => configureVaultRuntime(createCloudRuntime({
  vaultId: 'v1',
  capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'],
}));
const emptyOkResponse = () => ({ ok: true, status: 204, async text() { return ''; } });

test('fetchExportBundle sends Cloud POST shape', async () => {
  let call;
  const result = await withFetch(async (url, init) => {
    call = { url, init };
    return { ok: true, status: 204 };
  }, () => fetchExportBundle({ id: UUID, path: 'notes/a.md' }, 'a.zip', 'body'));
  assert.equal(result, null);
  assert.equal(call.url, '/api/cloud/print/bundle');
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(JSON.parse(call.init.body), {
    ids: [UUID], fileName: 'a.zip', content: 'body',
  });
});

test('fetchNoteHtml refuses Cloud before fetch', async () => {
  installCloudRuntime();
  let calls = 0;
  await withFetch(async () => { calls += 1; return emptyOkResponse(); }, async () => {
    await assert.rejects(() => fetchNoteHtml('notes/a.md'), { code: 'capability_required' });
  });
  assert.equal(calls, 0);
});

test('fetchExportBundle refuses Cloud before fetch', async () => {
  installCloudRuntime();
  let calls = 0;
  await withFetch(async () => { calls += 1; return emptyOkResponse(); }, async () => {
    await assert.rejects(() => fetchExportBundle('notes/a.md', 'a.zip', 'body'), { code: 'capability_required' });
  });
  assert.equal(calls, 0);
});

test('fetchNoteHtml refuses an unconfigured runtime before fetch', async () => {
  configureVaultRuntime(null);
  let calls = 0;
  await withFetch(async () => { calls += 1; return emptyOkResponse(); }, async () => {
    await assert.rejects(() => fetchNoteHtml('notes/a.md'), { code: 'vault_runtime_missing' });
  });
  assert.equal(calls, 0);
});

test('fetchExportBundle refuses an unconfigured runtime before fetch', async () => {
  configureVaultRuntime(null);
  let calls = 0;
  await withFetch(async () => { calls += 1; return emptyOkResponse(); }, async () => {
    await assert.rejects(() => fetchExportBundle('notes/a.md', 'a.zip', 'body'), { code: 'vault_runtime_missing' });
  });
  assert.equal(calls, 0);
});
