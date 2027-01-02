import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoadLifecycle, createMetadataSaver, createReloadAfterPull, metadataInfoAfterSave, rawModeTransition } from './editor-load-lifecycle.js';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function makeLoad(overrides = {}) {
  const state = {
    currentFile: { path: 'notes/a.md', name: 'a.md', isDir: false, ref: { id: 'uuid-1', path: 'notes/a.md' } },
    loadedPath: 'notes/old.md',
    content: '',
    editedContent: '',
    title: '',
    editedTitle: '',
    fileInfo: null,
    color: 'unset',
    tags: null,
    category: null,
    backlinks: null,
    mentions: null,
    graph: null,
    loading: null,
    isLoading: false,
    raw: { rawMode: false, rawForHtml: false, rawModeBeforeHtml: false },
    failed: null,
    lockedPath: 'unset',
    displayed: null,
    calls: [],
  };
  const record = (name) => (...args) => state.calls.push([name, ...args]);
  const lifecycle = createLoadLifecycle({
    getCurrentFile: () => state.currentFile,
    getLoadedFilePath: () => state.loadedPath,
    hasDisplayedFile: () => Boolean(state.displayed),
    getRawModeState: () => ({ ...state.raw }),
    setLoadingFilePath: (p) => { state.calls.push(['setLoadingFilePath', p]); state.loading = p; },
    setFailedLoadPath: (p) => { state.failed = p; },
    setIsLoading: (v) => { state.calls.push(['setIsLoading', v]); state.isLoading = v; },
    setLockedFilePath: (p) => { state.lockedPath = p; },
    setLoadedFilePath: (p) => { state.loadedPath = p; },
    setDisplayedFile: (f) => { state.displayed = f; },
    setContent: (t) => { state.content = t; },
    setEditedContent: (t) => { state.editedContent = t; },
    setTitle: (t) => { state.title = t; },
    setEditedTitle: (t) => { state.editedTitle = t; },
    setDiskVersion: record('setDiskVersion'),
    setRawModeState: (next) => { state.raw = { ...next }; },
    setFileInfo: (f) => { state.fileInfo = f; },
    setCurrentNoteColor: (c) => { state.color = c; },
    setEditableTags: (t) => { state.tags = t; },
    setEditableCategory: (c) => { state.category = c; },
    setBacklinks: (b) => { state.backlinks = b; },
    setUnlinkedMentions: (m) => { state.mentions = m; },
    setNeighborhood: (g) => { state.graph = g; },
    setLinkMentionFailed: record('setLinkMentionFailed'),
    dispatchOpened: record('dispatchOpened'),
    dispatchDeleted: record('dispatchDeleted'),
    focusNoteBodyIf: record('focusNoteBodyIf'),
    logError: record('logError'),
    savePendingLoadedFile: async (p) => { state.calls.push(['savePending', p]); return true; },
    readNote: async (noteRef) => {
      state.calls.push(['readNote', noteRef]);
      return {
        ref: { id: 'uuid-1', path: 'notes/a.md', version: 'v7' },
        content: 'cloud body',
        info: { color: null, metadata: { title: 'Cloud A', tags: ['c'], category: 'Work', pinned: false } },
      };
    },
    loadCloudConnections: async (ref) => { state.calls.push(['loadCloudConnections', ref]); },
    ...overrides,
  });
  return { lifecycle, state };
}

const names = (state) => state.calls.map(([n]) => n);

test('load без заметки или на папке не делает ничего', async () => {
  for (const file of [null, { path: 'notes/d', name: 'd', isDir: true }]) {
    const { lifecycle, state } = makeLoad();
    state.currentFile = file;
    await lifecycle.load();
    assert.deepEqual(state.calls, []);
  }
});

test('load не перезагружает прежнюю, когда путь тот же', async () => {
  const { lifecycle, state } = makeLoad();
  state.loadedPath = 'notes/a.md';
  await lifecycle.load();
  assert.ok(!names(state).includes('savePending'));
});

test('load прерывается, когда прежняя заметка не сохранилась', async () => {
  const { lifecycle, state } = makeLoad({ savePendingLoadedFile: async () => false });
  await lifecycle.load();
  assert.ok(!names(state).includes('readNote'));
  assert.equal(state.failed, 'notes/a.md', 'failedLoadPath stops immediate retry loops');
  assert.equal(state.content, '');
  // Но loading всё равно снят последним запросом.
  assert.equal(state.isLoading, false);
  assert.equal(state.loading, null);
});

test('load прерывается, когда за время чтения заметку сменили', async () => {
  const { lifecycle, state } = makeLoad({
    readNote: async () => { state.currentFile = { path: 'notes/b.md', name: 'b.md', isDir: false }; return { content: 'hello', version: 'v1' }; },
  });
  await lifecycle.load();
  assert.equal(state.content, '');
  assert.ok(!names(state).includes('dispatchOpened'));
});

test('load 423 показывает парольную форму; прочие ошибки чистят пустой экран и зовут fileDeleted', async () => {
  const locked = makeLoad({ readNote: async () => { const e = new Error('locked'); e.status = 423; throw e; } });
  await locked.lifecycle.load();
  assert.equal(locked.state.lockedPath, 'notes/a.md');
  assert.equal(locked.state.loadedPath, null);
  assert.equal(locked.state.failed, 'notes/a.md');
  assert.ok(!names(locked.state).includes('dispatchDeleted'));

  const plain = makeLoad({ readNote: async () => { throw new Error('gone'); } });
  await plain.lifecycle.load();
  assert.equal(plain.state.failed, 'notes/a.md');
  assert.ok(names(plain.state).includes('dispatchDeleted'));
  assert.ok(names(plain.state).some((n) => n === 'logError'));
});

test('load при ошибке с уже показанной заметкой текст не чистит', async () => {
  const { lifecycle, state } = makeLoad({ readNote: async () => { throw new Error('gone'); } });
  state.displayed = { path: 'notes/old.md' };
  state.content = 'previous';
  state.editedContent = 'previous';
  await lifecycle.load();
  assert.equal(state.content, 'previous');
  assert.equal(state.editedContent, 'previous');
  assert.ok(names(state).includes('dispatchDeleted'));
});

test('устаревшая загрузка не снимает loading новой', async () => {
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  let first = true;
  const { lifecycle, state } = makeLoad({
    readNote: async () => {
      if (first) { first = false; await gate; return { content: 'stale', version: 'v0' }; }
      return { content: 'fresh', version: 'v1' };
    },
  });
  const stale = lifecycle.load();
  await tick(10);
  state.currentFile = { path: 'notes/b.md', name: 'b.md', isDir: false };
  const fresh = lifecycle.load();
  await fresh;
  releaseFirst();
  await stale;
  assert.equal(state.content, 'fresh');
  assert.equal(state.isLoading, false);
  assert.equal(state.loading, null);
  assert.equal(state.calls.filter(([n, v]) => n === 'setIsLoading' && v === false).length, 1);
});

test('rawModeTransition: HTML включает сырой и запоминает прежний; выход восстанавливает один раз', () => {
  assert.deepEqual(
    rawModeTransition({ hasHtml: true, rawForHtml: false, rawModeBeforeHtml: false, rawMode: false }),
    { rawMode: true, rawModeBeforeHtml: false, rawForHtml: true },
  );
  assert.deepEqual(
    rawModeTransition({ hasHtml: true, rawForHtml: true, rawModeBeforeHtml: false, rawMode: true }),
    { rawMode: true, rawModeBeforeHtml: false, rawForHtml: true },
  );
  assert.deepEqual(
    rawModeTransition({ hasHtml: false, rawForHtml: true, rawModeBeforeHtml: false, rawMode: true }),
    { rawMode: false, rawModeBeforeHtml: false, rawForHtml: false },
  );
  assert.deepEqual(
    rawModeTransition({ hasHtml: false, rawForHtml: false, rawModeBeforeHtml: true, rawMode: true }),
    { rawMode: true, rawModeBeforeHtml: true, rawForHtml: false },
  );
});

test('metadataInfoAfterSave сливает ответ поверх прежнего и читает pinned из текста', () => {
  const before = { metadata: { title: 'Old', category: 'OldCat', tags: ['a'], pinned: false, due: '2026-01-01' } };
  const after = metadataInfoAfterSave(before, ['a'], { title: 'New', tags: ['b'] }, '---\npinned: true\n---\nbody');
  assert.deepEqual(after.metadata, { title: 'New', category: '', tags: ['b'], pinned: true, due: '2026-01-01' });
  const kept = metadataInfoAfterSave(before, ['keep'], {}, 'body');
  assert.deepEqual(kept.metadata.tags, ['keep']);
  assert.equal(kept.metadata.title, '');
});

function makeSaver(overrides = {}) {
  const state = {
    path: 'notes/a.md',
    fileInfo: { metadata: { title: 'Old', tags: [], category: '', pinned: false } },
    editedContent: 'body',
    editedTitle: 'New',
    category: 'Work',
    tags: ['x'],
    pinned: true,
    conflict: false,
    changes: true,
    content: 'body',
    title: 'Old',
    diskVersion: '',
    calls: [],
  };
  const record = (name) => (...args) => state.calls.push([name, ...args]);
  const saver = createMetadataSaver({
    getCurrentFilePath: () => state.path,
    getFileInfo: () => state.fileInfo,
    hasMetadataChanges: () => state.changes,
    inConflict: () => state.conflict,
    getEditedContent: () => state.editedContent,
    setEditedContent: (t) => { state.calls.push(['setEditedContent', t]); state.editedContent = t; },
    getEditedTitle: () => state.editedTitle,
    getEditableCategory: () => state.category,
    getEditableTags: () => state.tags,
    getPinned: () => state.pinned,
    baseFor: (p) => `base:${p}`,
    saveFileMetadata: async (p, payload) => { state.calls.push(['saveFileMetadata', p, payload]); return { title: 'Saved', tags: ['y'], version: 'v3' }; },
    setTitle: (t) => { state.calls.push(['setTitle', t]); state.title = t; },
    setEditableTags: (t) => { state.calls.push(['setEditableTags', t]); state.tags = t; },
    setFileInfo: (f) => { state.fileInfo = f; },
    setContent: (t) => { state.calls.push(['setContent', t]); state.content = t; },
    setDiskVersion: (v) => { state.calls.push(['setDiskVersion', v]); state.diskVersion = v; },
    logError: record('logError'),
    delay: 20,
    ...overrides,
  });
  return { saver, state };
}

test('metadata schedule: без изменений не встаёт; с изменениями сохраняет один раз после паузы', async () => {
  const clean = makeSaver();
  clean.state.changes = false;
  clean.saver.schedule();
  await tick(40);
  assert.deepEqual(clean.state.calls, []);

  const { saver, state } = makeSaver();
  saver.schedule();
  saver.schedule();
  assert.deepEqual(state.calls, []);
  await tick(45);
  assert.equal(state.calls.filter(([n]) => n === 'saveFileMetadata').length, 1);
});

test('metadata save: гарды (конфликт, нет изменений, нет файла) не пишут', async () => {
  for (const mutate of [
    (s) => { s.conflict = true; },
    (s) => { s.changes = false; },
    (s) => { s.path = ''; },
    (s) => { s.fileInfo = null; },
  ]) {
    const { saver, state } = makeSaver();
    mutate(state);
    await saver.save();
    assert.deepEqual(state.calls, []);
  }
});

test('metadata save: шапка в текст, payload с base_version, ответ принят обратно', async () => {
  const { saver, state } = makeSaver();
  await saver.save();
  const [, , payload] = state.calls.find(([n]) => n === 'saveFileMetadata');
  assert.equal(payload.title, 'New');
  assert.deepEqual(payload.tags, ['x']);
  assert.equal(payload.base_version, 'base:notes/a.md');
  assert.match(payload.content, /title: "New"/);
  assert.match(payload.content, /pinned: true/);
  assert.equal(state.editedContent, payload.content);
  assert.equal(state.title, 'Saved');
  assert.deepEqual(state.tags, ['y']);
  assert.equal(state.fileInfo.metadata.title, 'Saved');
  assert.equal(state.fileInfo.metadata.pinned, true);
  assert.equal(state.diskVersion, 'v3');
});

test('metadata save: meta.content принимается только если текст за время записи не менялся', async () => {
  const { saver, state } = makeSaver({
    saveFileMetadata: async () => { state.editedContent = 'typed meanwhile'; return { content: 'server', version: 'v4' }; },
  });
  await saver.save();
  assert.ok(!state.calls.some(([n]) => n === 'setContent'));
  assert.equal(state.editedContent, 'typed meanwhile');
});

test('metadata save: уход с заметки во время записи отменяет принятие', async () => {
  const { saver, state } = makeSaver({
    saveFileMetadata: async () => { state.path = 'notes/other.md'; return { title: 'Saved', tags: [] }; },
  });
  await saver.save();
  assert.ok(!state.calls.some(([n]) => n === 'setFileInfo'));
  assert.equal(state.title, 'Old');
});

test('metadata save: прочие ошибки только логируются', async () => {
  const boom = new Error('boom');
  const failed = makeSaver({ saveFileMetadata: async () => { throw boom; } });
  await failed.saver.save();
  assert.deepEqual(failed.state.calls.find(([n]) => n === 'logError'), ['logError', 'Metadata save failed:', boom]);
});

test('metadata save: 409 note_changed зовёт onNoteChanged и ничего не сливает сам', async () => {
  const noteChanged = Object.assign(new Error('conflict'), { status: 409, body: { code: 'note_changed', currentVersion: 'v9' } });
  const seen = [];
  const { saver, state } = makeSaver({
    saveFileMetadata: async () => { throw noteChanged; },
    onNoteChanged: (error) => { seen.push(error); },
  });
  await saver.save();
  assert.deepEqual(seen, [noteChanged], 'the editor is told about the stale write');
  assert.ok(!state.calls.some(([n]) => n === 'logError'));
});

function makeReload(overrides = {}) {
  const state = {
    loadedPath: 'notes/a.md',
    dirty: false,
    saving: false,
    diskVersion: 'v1',
    content: 'old text',
    editedContent: 'old text',
    calls: [],
  };
  const record = (name) => (...args) => state.calls.push([name, ...args]);
  const { reloadAfterPull } = createReloadAfterPull({
    getLoadedFilePath: () => state.loadedPath,
    hasUnsavedChanges: () => state.dirty,
    isSaving: () => state.saving,
    loadFileContent: async (p) => { state.calls.push(['loadFileContent', p]); return { content: 'fresh text', version: 'v2', info: { color: 'blue', metadata: { tags: ['t'], category: 'C' } } }; },
    getDiskVersion: () => state.diskVersion,
    setContent: (t) => { state.calls.push(['setContent', t]); state.content = t; },
    setEditedContent: (t) => { state.calls.push(['setEditedContent', t]); state.editedContent = t; },
    setDiskVersion: (v) => { state.calls.push(['setDiskVersion', v]); state.diskVersion = v; },
    setFileInfo: record('setFileInfo'),
    setEditableTags: record('setEditableTags'),
    setEditableCategory: record('setEditableCategory'),
    setCurrentNoteColor: record('setCurrentNoteColor'),
    deletedElsewhere: record('deletedElsewhere'),
    goHome: record('goHome'),
    ...overrides,
  });
  return { reloadAfterPull, state };
}

const reloadNames = (state) => state.calls.map(([n]) => n);

test('reloadAfterPull без заметки, с правками или во время сохранения не читает файл', async () => {
  for (const mutate of [
    (s) => { s.loadedPath = ''; },
    (s) => { s.dirty = true; },
    (s) => { s.saving = true; },
  ]) {
    const { reloadAfterPull, state } = makeReload();
    mutate(state);
    await reloadAfterPull();
    assert.deepEqual(state.calls, []);
  }
});

test('reloadAfterPull принимает свежий текст и детали из одного снимка', async () => {
  const { reloadAfterPull, state } = makeReload();
  await reloadAfterPull();
  assert.equal(state.content, 'fresh text');
  assert.equal(state.editedContent, 'fresh text');
  assert.equal(state.diskVersion, 'v2');
  assert.deepEqual(state.calls.find(([n]) => n === 'setEditableTags'), ['setEditableTags', ['t']]);
  assert.deepEqual(state.calls.find(([n]) => n === 'setCurrentNoteColor'), ['setCurrentNoteColor', 'blue']);
});

test('reloadAfterPull с той же или отсутствующей версией ничего не принимает', async () => {
  const same = makeReload({ loadFileContent: async () => ({ content: 'x', version: 'v1' }) });
  await same.reloadAfterPull();
  assert.equal(same.state.content, 'old text');

  const noVersion = makeReload({ loadFileContent: async () => ({ content: 'x' }) });
  await noVersion.reloadAfterPull();
  assert.equal(noVersion.state.content, 'old text');
});

test('reloadAfterPull отбрасывает результат, если за время чтения заметку сменили или начали печатать', async () => {
  const switched = makeReload({
    loadFileContent: async () => { switchedState.loadedPath = 'notes/b.md'; return { content: 'fresh', version: 'v2' }; },
  });
  const switchedState = switched.state;
  await switched.reloadAfterPull();
  assert.equal(switched.state.content, 'old text');

  const typed = makeReload({
    loadFileContent: async () => { typedState.dirty = true; return { content: 'fresh', version: 'v2' }; },
  });
  const typedState = typed.state;
  await typed.reloadAfterPull();
  assert.equal(typed.state.content, 'old text');
});

test('reloadAfterPull сбрасывает буфер редактора до проверки dirty (до и после чтения), не затирая ввод', async () => {
  let flushedBefore = 0;
  const before = makeReload({
    flushEditor: () => { flushedBefore += 1; beforeState.dirty = true; },
  });
  const beforeState = before.state;
  await before.reloadAfterPull();
  assert.equal(flushedBefore, 1);
  assert.equal(before.state.content, 'old text');
  assert.equal(reloadNames(before.state).includes('loadFileContent'), false);

  let flushedDuring = 0;
  const during = makeReload({
    flushEditor: () => { flushedDuring += 1; if (flushedDuring === 2) duringState.dirty = true; },
  });
  const duringState = during.state;
  await during.reloadAfterPull();
  assert.equal(flushedDuring, 2);
  assert.equal(during.state.content, 'old text');
});

test('reloadAfterPull 404 на той же заметке уводит домой; после смены заметки — молча', async () => {
  const gone = Object.assign(new Error('gone'), { status: 404 });
  const same = makeReload({ loadFileContent: async () => { throw gone; } });
  await same.reloadAfterPull();
  assert.deepEqual(reloadNames(same.state), ['deletedElsewhere', 'goHome']);

  const away = makeReload({
    loadFileContent: async () => { awayState.loadedPath = 'notes/b.md'; throw gone; },
  });
  const awayState = away.state;
  await away.reloadAfterPull();
  assert.deepEqual(away.state.calls, []);
});

test('reloadAfterPull при не-404 ошибке чтения молча выходит', async () => {
  const { reloadAfterPull, state } = makeReload({
    loadFileContent: async () => { throw new Error('boom'); },
  });
  await reloadAfterPull();
  assert.deepEqual(state.calls, []);
});

test('load: один readNote целым ref, content/version/info приняты вместе', async () => {
  const { lifecycle, state } = makeLoad();
  await lifecycle.load();
  const readCalls = state.calls.filter(([n]) => n === 'readNote');
  assert.equal(readCalls.length, 1, 'exactly one readNote');
  assert.deepEqual(readCalls[0][1], { id: 'uuid-1', path: 'notes/a.md' }, 'the whole ref is the identity');
  assert.equal(state.content, 'cloud body');
  assert.equal(state.editedContent, 'cloud body');
  assert.deepEqual(state.calls.find(([n]) => n === 'setDiskVersion'), ['setDiskVersion', 'v7']);
  assert.equal(state.fileInfo.metadata.title, 'Cloud A');
  assert.equal(state.title, 'Cloud A');
  assert.equal(state.editedTitle, 'Cloud A');
  assert.deepEqual(state.tags, ['c']);
  assert.equal(state.category, 'Work');
  assert.equal(state.loadedPath, 'notes/a.md');
  assert.equal(state.lockedPath, null);
  assert.ok(names(state).includes('dispatchOpened'));
  assert.equal(state.isLoading, false);
});

test('load: связи приходят отдельно и текст их не ждёт', async () => {
  const { lifecycle, state } = makeLoad({ loadCloudConnections: () => new Promise(() => {}) });
  await lifecycle.load();
  assert.equal(state.content, 'cloud body');
  assert.deepEqual(state.backlinks, []);
  assert.deepEqual(state.mentions, []);
  assert.deepEqual(state.graph, { nodes: [], edges: [] });
});

test('load: заметка с HTML открывается в исходнике, обычная после неё возвращает прежний вид', async () => {
  let content = '<table><tr><td>x</td></tr></table>';
  const { lifecycle, state } = makeLoad({ readNote: async () => ({ content, version: 'v1', info: { metadata: {} } }) });
  await lifecycle.load();
  assert.equal(state.raw.rawMode, true);
  content = 'plain';
  await lifecycle.load();
  assert.equal(state.raw.rawMode, false);
});

test('load: прежняя заметка сохраняется первой', async () => {
  const { lifecycle, state } = makeLoad();
  await lifecycle.load();
  assert.ok(names(state).indexOf('savePending') < names(state).indexOf('readNote'));
  assert.deepEqual(state.calls.find(([n]) => n === 'savePending'), ['savePending', 'notes/old.md']);
});

test('load: устаревший ответ не принимается, ошибка readNote ведёт тем же хвостом', async () => {
  const stale = makeLoad({
    readNote: async () => {
      staleState.currentFile = { path: 'notes/b.md', name: 'b.md', isDir: false, ref: { id: 'uuid-2', path: 'notes/b.md' } };
      return { ref: { id: 'uuid-1', version: 'v7' }, content: 'stale', info: { metadata: {} } };
    },
  });
  const staleState = stale.state;
  await stale.lifecycle.load();
  assert.equal(staleState.content, '', 'a stale answer never lands');

  const boom = new Error('gone');
  const failed = makeLoad({ readNote: async () => { throw boom; } });
  await failed.lifecycle.load();
  assert.equal(failed.state.failed, 'notes/a.md');
  assert.ok(names(failed.state).includes('dispatchDeleted'));
  assert.ok(names(failed.state).some((n) => n === 'logError'));
});

test('load: заблокированная заметка ставит lockedFilePath и failedLoadPath без цикла перезагрузки', async () => {
  const { lifecycle, state } = makeLoad({
    readNote: async () => ({
      ref: { id: 'uuid-1', path: 'notes/a.md', version: 'v7' },
      content: '',
      info: { locked: true, unlocked: false, e2ee: true, ciphertext: '---\nmonos-e2ee: v1\n---\ncipher', metadata: {} },
    }),
  });
  await lifecycle.load();
  assert.equal(state.lockedPath, 'notes/a.md');
  assert.equal(state.loadedPath, null);
  assert.equal(state.failed, 'notes/a.md');
  assert.equal(state.content, '');
  assert.ok(!names(state).includes('dispatchOpened'), 'locked note must not dispatchOpened');
});

test('metadata save flushes pending edits, cancels autosave, and waits while isSaving is true', async () => {
  let saving = true;
  const events = [];
  const { saver, state } = makeSaver({
    flushEditor: () => events.push('flush'),
    cancelAutosave: () => events.push('cancelAutosave'),
    isSaving: () => saving,
    setSaving: (v) => { events.push(['setSaving', v]); saving = v; },
  });
  await saver.save();
  assert.equal(state.calls.filter(([n]) => n === 'saveFileMetadata').length, 0, 'waits while save is active');
  assert.ok(events.includes('flush'));
  assert.ok(events.includes('cancelAutosave'));

  saving = false;
  await tick(180);
  assert.equal(state.calls.filter(([n]) => n === 'saveFileMetadata').length, 1, 'retries once save completes');
  assert.deepEqual(events.slice(-2), [['setSaving', true], ['setSaving', false]]);
});
