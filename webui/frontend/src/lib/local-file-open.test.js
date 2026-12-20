import test from 'node:test';
import assert from 'node:assert/strict';
import { openLocalPath, openFailureText } from './local-file-open.js';
import { configureVaultRuntime, createCloudRuntime, createLocalRuntime } from './vault/runtime.js';

// The wrapper reads the explicit vault runtime at call time: every test
// installs the runtime it means to exercise.
test.beforeEach(() => configureVaultRuntime(createLocalRuntime()));
test.after(() => configureVaultRuntime(null));

const words = { missing: 'Файл не найден', refused: 'Не удалось открыть', unavailable: 'Только в приложении' };

test('путь уходит оболочке, и её ответ возвращается как есть', async () => {
  const asked = [];
  const shell = { openPath: async (path) => { asked.push(path); return { ok: true, kind: 'file' }; } };
  assert.deepEqual(await openLocalPath('notes/Trip.mp4', { shell }), { ok: true, kind: 'file' });
  assert.deepEqual(asked, ['notes/Trip.mp4']);
});

test('отказ оболочки доезжает до страницы', async () => {
  const shell = { openPath: async () => ({ ok: false, code: 'missing' }) };
  assert.deepEqual(await openLocalPath('notes/gone.mp4', { shell }), { ok: false, code: 'missing' });
});

test('сломанный вызов — не падение страницы', async () => {
  const shell = { openPath: async () => { throw new Error('no shell'); } };
  assert.deepEqual(await openLocalPath('notes/a.mp4', { shell }), { ok: false, code: 'failed' });
});

test('пустая строка не открывает ничего', async () => {
  const shell = { openPath: async () => ({ ok: true, kind: 'file' }) };
  assert.deepEqual(await openLocalPath('  ', { shell }), { ok: false, code: 'invalid' });
});

test('в браузере файл из заметок предлагается скачать, а папка недоступна', async () => {
  const opened = [];
  const win = { open: (url) => { opened.push(url); return {}; } };
  assert.deepEqual(await openLocalPath('notes/Docs/a.pdf', { shell: null, win }), { ok: true, kind: 'download' });
  assert.equal(opened[0], '/api/attachments/raw?path=notes%2FDocs%2Fa.pdf');
  assert.deepEqual(await openLocalPath('/Users/me/Documents', { shell: null, win }), { ok: false, code: 'unavailable' });
  assert.deepEqual(await openLocalPath('notes/a.pdf', { shell: null, win: { open: () => null } }),
    { ok: false, code: 'unavailable' }, 'всплывающее окно, которое не открылось, — это неудача, а не успех');
});

test('openFailureText называет причину, а при успехе молчит', () => {
  assert.equal(openFailureText({ ok: true, kind: 'file' }, words), '');
  assert.equal(openFailureText({ ok: false, code: 'missing' }, words), 'Файл не найден');
  assert.equal(openFailureText({ ok: false, code: 'unavailable' }, words), 'Только в приложении');
  assert.equal(openFailureText({ ok: false, code: 'failed' }, words), 'Не удалось открыть');
  assert.equal(openFailureText(null, words), '');
});

test('resolveLocalFilePath: свой путь остаётся своим, путь вложения — от заметки', async () => {
  const { resolveLocalFilePath } = await import('./local-file-open.js');
  assert.equal(resolveLocalFilePath('notes/Docs/Plan.md', '/Users/me/report.pdf'), '/Users/me/report.pdf');
  assert.equal(resolveLocalFilePath('notes/Docs/Plan.md', '~/Documents/Trip'), '~/Documents/Trip');
  assert.equal(resolveLocalFilePath('notes/Docs/Plan.md', 'C:\\Files\\a.docx'), 'C:\\Files\\a.docx');
  assert.equal(resolveLocalFilePath('notes/Docs/Plan.md', 'file:///Users/me/a.pdf'), 'file:///Users/me/a.pdf');
  assert.equal(resolveLocalFilePath('notes/Docs/Plan.md', '_attachments/Trip.mp4'), 'notes/Docs/_attachments/Trip.mp4');
  assert.equal(resolveLocalFilePath('notes/Docs/Plan.md', ''), '');
});

test('Cloud: открытие локального файла отклоняется capability_required до оболочки и окна', async () => {
  configureVaultRuntime(createCloudRuntime({ vaultId: 'v1', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update'] }));
  const asked = [];
  const shell = { openPath: async (path) => { asked.push(path); return { ok: true, kind: 'file' }; } };
  await assert.rejects(openLocalPath('notes/Trip.mp4', { shell }), { code: 'capability_required' });
  assert.deepEqual(asked, [], 'the shell is never touched');
  const opened = [];
  const win = { open: (url) => { opened.push(url); return {}; } };
  await assert.rejects(openLocalPath('notes/Docs/a.pdf', { shell: null, win }), { code: 'capability_required' });
  assert.deepEqual(opened, [], 'the browser download fallback is not reached either');
});

test('без runtime открытие отклоняется vault_runtime_missing до оболочки и окна; explicit Local остаётся живым', async () => {
  configureVaultRuntime(null);
  const asked = [];
  const opened = [];
  const shell = { openPath: async (path) => { asked.push(path); return { ok: true, kind: 'file' }; } };
  const win = { open: (url) => { opened.push(url); return {}; } };

  await assert.rejects(openLocalPath('notes/Trip.mp4', { shell, win }), { code: 'vault_runtime_missing' });
  await assert.rejects(openLocalPath('notes/Docs/a.pdf', { shell: null, win }), { code: 'vault_runtime_missing' });
  assert.deepEqual(asked, [], 'no runtime means the shell is never touched');
  assert.deepEqual(opened, [], 'no runtime means the browser fallback is never touched');

  // Live control: the same wrapper still opens through an explicitly installed Local runtime.
  configureVaultRuntime(createLocalRuntime());
  assert.deepEqual(await openLocalPath('notes/Trip.mp4', { shell, win }), { ok: true, kind: 'file' });
  assert.deepEqual(asked, ['notes/Trip.mp4']);
  assert.deepEqual(opened, []);
});
