import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaveWriter } from './editor-save-writer.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeWriter(overrides = {}) {
  const state = {
    loadedPath: 'notes/a.md',
    requestedPath: 'notes/a.md',
    content: 'old',
    title: 'Old',
    editedContent: 'new body',
    editedTitle: 'New',
    saving: false,
    conflict: false,
    diskVersion: '',
    renameCleared: false,
    calls: [],
  };
  const record = (name) => (...args) => state.calls.push([name, ...args]);
  const writer = createSaveWriter({
    getFilePath: () => state.loadedPath || state.requestedPath,
    getLoadedFilePath: () => state.loadedPath,
    getEditedContent: () => state.editedContent,
    getEditedTitle: () => state.editedTitle,
    setEditedContent: (text) => { state.calls.push(['setEditedContent', text]); state.editedContent = text; },
    setContent: (text) => { state.calls.push(['setContent', text]); state.content = text; },
    setTitle: (title) => { state.calls.push(['setTitle', title]); state.title = title; },
    hasUnsavedChanges: () => state.editedContent !== state.content || state.editedTitle !== state.title,
    isSaving: () => state.saving,
    setSaving: (value) => { state.calls.push(['setSaving', value]); state.saving = value; },
    inConflict: () => state.conflict,
    flushEditor: record('flushEditor'),
    normalizeTabs: (text) => text,
    write: async (filePath, text) => { state.calls.push(['write', filePath, text]); return { version: 'v2' }; },
    markFileSaved: record('markFileSaved'),
    beginSave: record('beginSave'),
    showSaved: record('showSaved'),
    showFailure: record('showFailure'),
    stampSaved: record('stampSaved'),
    now: () => 4242,
    noteSaved: record('noteSaved'),
    cancelTimers: record('cancelTimers'),
    scheduleAutosave: record('scheduleAutosave'),
    logError: record('logError'),
    flushPending: async () => { state.calls.push(['flushPending']); },
    renameAttachment: async (filePath, imagePath, newName) => {
      state.calls.push(['renameAttachment', filePath, imagePath, newName]);
      return { updatedPaths: [], oldRelativePath: 'img/a.png', relativePath: 'img/b.png' };
    },
    loadFileContent: async (filePath) => {
      state.calls.push(['loadFileContent', filePath]);
      return { content: 'server text', version: 'v9' };
    },
    replaceImagePath: (text, oldPath, newPath) => text.split(oldPath).join(newPath),
    setDiskVersion: (version) => { state.calls.push(['setDiskVersion', version]); state.diskVersion = version; },
    showInEditor: record('showInEditor'),
    clearRename: () => { state.calls.push(['clearRename']); state.renameCleared = true; },
    cancelAutosave: record('cancelAutosave'),
    renameFailed: record('renameFailed'),
    ...overrides,
  });
  return { writer, state };
}

const names = (state) => state.calls.map(([name]) => name);

test('saveContent без файла выходит до сброса редактора', async () => {
  const { writer, state } = makeWriter();
  state.loadedPath = '';
  state.requestedPath = '';
  assert.equal(await writer.saveContent(), false);
  assert.deepEqual(state.calls, []);
});

test('saveContent на чистом тексте сбрасывает редактора и отвечает true, не записывая', async () => {
  const { writer, state } = makeWriter();
  state.content = state.editedContent;
  state.title = state.editedTitle;
  assert.equal(await writer.saveContent(), true);
  assert.deepEqual(state.calls, [['flushEditor']]);
});

test('saveContent отказывает при летящем сохранении и при конфликте, уже сбросив редактора', async () => {
  for (const mutate of [(s) => { s.saving = true; }, (s) => { s.conflict = true; }]) {
    const { writer, state } = makeWriter();
    mutate(state);
    assert.equal(await writer.saveContent(), false);
    assert.deepEqual(state.calls, [['flushEditor']]);
  }
});

test('saveContent счастливый путь: порядок, принятие снимка, штамп по внедрённым часам', async () => {
  const { writer, state } = makeWriter();
  assert.equal(await writer.saveContent(), true);
  assert.deepEqual(names(state), [
    'flushEditor', 'cancelTimers', 'setSaving', 'beginSave', 'write',
    'setContent', 'setTitle', 'markFileSaved', 'showSaved', 'stampSaved', 'noteSaved', 'setSaving',
  ]);
  assert.deepEqual(state.calls.find(([n]) => n === 'write'), ['write', 'notes/a.md', 'new body']);
  assert.deepEqual(state.calls.find(([n]) => n === 'stampSaved'), ['stampSaved', 4242]);
  assert.equal(state.saving, false);
  // Текст принят как файловый: грязным больше не является, автосейв в finally не встаёт.
  assert.equal(state.content, 'new body');
  assert.ok(!names(state).includes('scheduleAutosave'));
});

test('saveContent нормализует табы до снимка и пишет уже нормализованное', async () => {
  const { writer, state } = makeWriter({ normalizeTabs: () => 'normalized' });
  state.editedContent = 'a\tb';
  assert.equal(await writer.saveContent(), true);
  assert.equal(state.editedContent, 'normalized');
  assert.deepEqual(state.calls.find(([n]) => n === 'write'), ['write', 'notes/a.md', 'normalized']);
  assert.ok(names(state).indexOf('setEditedContent') < names(state).indexOf('write'));
});

test('печать во время записи не затирается старым снимком, а автосейв встаёт снова', async () => {
  let writerRef;
  const { writer, state } = makeWriter({
    write: async () => { state.editedContent = 'typed during'; return { version: 'v2' }; },
  });
  writerRef = writer;
  assert.equal(await writerRef.saveContent(), true);
  assert.ok(!names(state).includes('setContent'));
  assert.equal(state.content, 'old');
  assert.deepEqual(names(state).at(-1), 'scheduleAutosave');
});

test('уход с заметки во время записи не принимает снимок в чужую заметку', async () => {
  const { writer, state } = makeWriter({
    write: async () => { state.loadedPath = 'notes/other.md'; return { version: 'v2' }; },
  });
  assert.equal(await writer.saveContent(), true);
  assert.ok(!names(state).includes('setContent'));
  assert.ok(!names(state).includes('setTitle'));
  assert.ok(names(state).includes('markFileSaved'));
});

test('упавшая запись показывает отказ, логирует, снимает флаг и отвечает false; с rethrow бросает', async () => {
  const boom = new Error('403');
  const { writer, state } = makeWriter({ write: async () => { throw boom; } });
  assert.equal(await writer.saveContent(), false);
  assert.deepEqual(state.calls.find(([n]) => n === 'showFailure'), ['showFailure', boom]);
  assert.deepEqual(state.calls.find(([n]) => n === 'logError'), ['logError', 'Save failed:', boom]);
  assert.equal(state.saving, false);
  assert.ok(names(state).includes('scheduleAutosave'));

  const again = makeWriter({ write: async () => { throw boom; } });
  await assert.rejects(again.writer.saveContent({ rethrow: true }), boom);
});

test('saveOnDestroy при любом гарде не пишет и флаг не трогает', async () => {
  for (const mutate of [
    (s) => { s.loadedPath = ''; },
    (s) => { s.content = s.editedContent; s.title = s.editedTitle; },
    (s) => { s.saving = true; },
    (s) => { s.conflict = true; },
  ]) {
    const { writer, state } = makeWriter();
    mutate(state);
    assert.equal(writer.saveOnDestroy(), false);
    assert.deepEqual(state.calls, []);
    await tick();
  }
});

test('saveOnDestroy пишет без сообщений и нормализации, принимает снимок и штампует часы', async () => {
  const { writer, state } = makeWriter({ normalizeTabs: () => { throw new Error('must not normalize'); } });
  assert.equal(writer.saveOnDestroy(), true);
  assert.equal(state.calls[0][0], 'setSaving');
  await tick();
  assert.deepEqual(names(state), ['setSaving', 'write', 'setContent', 'setTitle', 'markFileSaved', 'stampSaved', 'setSaving']);
  assert.deepEqual(state.calls.find(([n]) => n === 'stampSaved'), ['stampSaved', 4242]);
  assert.equal(state.saving, false);
});

test('saveOnDestroy при упавшей записи только логирует и снимает флаг', async () => {
  const boom = new Error('gone');
  const { writer, state } = makeWriter({ write: async () => { throw boom; } });
  assert.equal(writer.saveOnDestroy(), true);
  await tick();
  assert.deepEqual(state.calls.find(([n]) => n === 'logError'), ['logError', 'Save on destroy failed:', boom]);
  assert.equal(state.saving, false);
  assert.ok(!names(state).includes('markFileSaved'));
});

test('saveContent и saveOnDestroy подавляют сетевой обрыв при выгрузке страницы и передают keepalive', async () => {
  const netErr = Object.assign(new Error('Failed to fetch'), { status: 0 });
  const seenOpts = [];
  const { writer, state } = makeWriter({
    isUnloading: () => true,
    write: async (_filePath, _text, opts) => { seenOpts.push(opts); throw netErr; },
  });
  assert.equal(await writer.saveContent(), false);
  assert.ok(!names(state).includes('logError'));
  assert.ok(!names(state).includes('showFailure'));

  assert.equal(writer.saveOnDestroy(), true);
  await tick();
  assert.deepEqual(seenOpts.at(-1), { keepalive: true });
  assert.ok(!names(state).includes('logError'));
});

test('saveContent вызывает onLocked при ответе 423 и не показывает общую ошибку сохранения', async () => {
  const lockedErr = Object.assign(new Error('Locked'), { status: 423 });
  const lockedPaths = [];
  const { writer, state } = makeWriter({
    write: async () => { throw lockedErr; },
    onLocked: (filePath, error) => {
      if (error?.status !== 423) return false;
      lockedPaths.push(filePath);
      return true;
    },
  });
  assert.equal(await writer.saveContent(), false);
  assert.deepEqual(lockedPaths, ['notes/a.md']);
  assert.ok(!names(state).includes('showFailure'));
  assert.ok(!names(state).includes('logError'));
});

const renameArgs = { filePath: 'notes/a.md', imagePath: 'img/a.png', newName: 'b.png', hasProblem: false };

test('saveImageRename при любом гарде не трогает сервер', async () => {
  for (const args of [
    { ...renameArgs, filePath: '' },
    { ...renameArgs, imagePath: '' },
    { ...renameArgs, newName: '' },
    { ...renameArgs, hasProblem: true },
  ]) {
    const { writer, state } = makeWriter();
    assert.equal(await writer.saveImageRename(args), false);
    assert.deepEqual(state.calls, []);
  }
});

test('saveImageRename: сервер сам переписал заметку — читаем обратно, второй записи нет', async () => {
  const { writer, state } = makeWriter({
    renameAttachment: async () => ({ updatedPaths: ['notes/a.md'], oldRelativePath: 'img/a.png', relativePath: 'img/b.png' }),
  });
  state.editedContent = '![a](img/a.png)';
  assert.equal(await writer.saveImageRename(renameArgs), true);
  assert.equal(state.content, 'server text');
  assert.equal(state.editedContent, 'server text');
  assert.equal(state.diskVersion, 'v9');
  assert.equal(state.renameCleared, true);
  assert.ok(!names(state).includes('write'));
  assert.deepEqual(names(state).at(-1), 'setSaving');
});

test('saveImageRename: уход с заметки после переименования останавливает обе ветки', async () => {
  const { writer, state } = makeWriter({
    renameAttachment: async () => { state.loadedPath = 'notes/other.md'; return { updatedPaths: ['notes/a.md'] }; },
  });
  assert.equal(await writer.saveImageRename(renameArgs), false);
  assert.ok(!names(state).includes('loadFileContent'));
  assert.ok(!names(state).includes('write'));
  assert.equal(state.renameCleared, false);
});

test('saveImageRename локальная ветка: ссылка заменена, хвост записи общий, диалог закрыт', async () => {
  const { writer, state } = makeWriter();
  state.editedContent = '![a](img/a.png) and text';
  assert.equal(await writer.saveImageRename(renameArgs), true);
  assert.deepEqual(names(state), [
    'flushPending', 'renameAttachment', 'setEditedContent', 'showInEditor',
    'cancelAutosave', 'setSaving', 'beginSave', 'write',
    'setContent', 'markFileSaved', 'showSaved', 'stampSaved', 'noteSaved', 'clearRename', 'setSaving',
  ]);
  assert.deepEqual(state.calls.find(([n]) => n === 'write'), ['write', 'notes/a.md', '![a](img/b.png) and text']);
  assert.deepEqual(state.calls.find(([n]) => n === 'stampSaved'), ['stampSaved', 4242]);
  assert.equal(state.content, '![a](img/b.png) and text');
  assert.equal(state.renameCleared, true);
});

test('saveImageRename: уход с заметки во время записи не принимает результат и не закрывает диалог', async () => {
  const { writer, state } = makeWriter({
    write: async () => { state.loadedPath = 'notes/other.md'; return { version: 'v2' }; },
  });
  state.editedContent = '![a](img/a.png)';
  assert.equal(await writer.saveImageRename(renameArgs), true);
  assert.ok(!names(state).includes('setContent'));
  assert.ok(!names(state).includes('markFileSaved'));
  assert.equal(state.renameCleared, false);
});

test('saveImageRename при упавшем переименовании или записи зовёт renameFailed и снимает флаг', async () => {
  const boom = new Error('rename failed');
  for (const overrides of [
    { renameAttachment: async () => { throw boom; } },
    { write: async () => { throw boom; } },
  ]) {
    const { writer, state } = makeWriter(overrides);
    state.editedContent = '![a](img/a.png)';
    assert.equal(await writer.saveImageRename(renameArgs), false);
    assert.deepEqual(state.calls.find(([n]) => n === 'renameFailed'), ['renameFailed', boom]);
    assert.equal(state.saving, false);
    assert.equal(state.renameCleared, false);
  }
});
