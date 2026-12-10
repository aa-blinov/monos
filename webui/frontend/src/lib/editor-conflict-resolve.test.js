import test from 'node:test';
import assert from 'node:assert/strict';
import { createConflictResolver } from './editor-conflict-resolve.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const TEXTS = {
  conflictWholeKeptDone: 'Kept whole.',
  conflictResolvedWaiting: (n) => `Waiting for ${n} more.`,
  conflictResolvedManual: 'Send it when ready.',
  conflictResolvedNewConflict: 'New conflict arrived.',
  conflictResolvedSent: 'Sent.',
  conflictResolvedLater: 'Later.',
  conflictDeletedDone: 'Deletion stands.',
  conflictSaving: 'Saving…',
  conflictPartlyResolved: (n) => `${n} left.`,
  conflictFailed: (m) => `Failed: ${m}`,
};

function makeResolver(overrides = {}) {
  const state = {
    path: 'notes/a.md',
    currentPath: 'notes/a.md',
    resolving: false,
    editedContent: 'plain',
    calls: [],
  };
  const record = (name) => (...args) => state.calls.push([name, ...args]);
  const resolver = createConflictResolver({
    getFilePath: () => state.path,
    sameNote: (p) => state.currentPath === p,
    applyEntry: record('applyEntry'),
    isResolving: () => state.resolving,
    setResolving: (v) => { state.calls.push(['setResolving', v]); state.resolving = v; },
    setLockedConflictEntry: record('setLockedConflictEntry'),
    setDeletedConflict: record('setDeletedConflict'),
    fetchJson: async () => [],
    postJson: async (url, payload) => { state.calls.push(['postJson', url, payload]); return { ok: true, status: 200, body: {} }; },
    syncNow: async () => { state.calls.push(['syncNow']); return { ok: true, body: {} }; },
    refreshConflicts: async () => { state.calls.push(['refreshConflicts']); },
    conflictsLeft: () => 0,
    uploadsChanges: () => true,
    reloadAfterPull: record('reloadAfterPull'),
    reloadNote: record('reloadNote'),
    saveText: async (p, t) => { state.calls.push(['saveText', p, t]); },
    getEditedContent: () => state.editedContent,
    setEditedContent: (t) => { state.calls.push(['setEditedContent', t]); state.editedContent = t; },
    setContent: record('setContent'),
    setConflictCount: record('setConflictCount'),
    setNotice: record('setNotice'),
    toast: record('toast'),
    goHome: record('goHome'),
    texts: () => TEXTS,
    failToast: record('failToast'),
    ...overrides,
  });
  return { resolver, state };
}

const names = (state) => state.calls.map(([n]) => n);

test('fetchConflictEntry находит свою запись по пути, чужую пропускает, мусор и ошибки дают null', async () => {
  const { resolver } = makeResolver({
    fetchJson: async () => [{ path: 'notes/other.md' }, { path: 'a.md' }, null],
  });
  assert.deepEqual(await resolver.fetchConflictEntry('notes/a.md'), { path: 'a.md' });
  assert.equal(await resolver.fetchConflictEntry('notes/missing.md'), null);

  const notList = makeResolver({ fetchJson: async () => ({ nope: true }) });
  assert.equal(await notList.resolver.fetchConflictEntry('notes/a.md'), null);

  const boom = makeResolver({ fetchJson: async () => { throw new Error('down'); } });
  assert.equal(await boom.resolver.fetchConflictEntry('notes/a.md'), null);
});

test('loadConflictSides применяет запись только пока заметка на экране', async () => {
  const entry = { path: 'notes/a.md', sides: [1] };
  const { resolver, state } = makeResolver({ fetchJson: async () => [entry] });
  await resolver.loadConflictSides('notes/a.md');
  assert.deepEqual(state.calls, [['applyEntry', entry]]);

  const away = makeResolver({ fetchJson: async () => [entry] });
  away.state.currentPath = 'notes/b.md';
  await away.resolver.loadConflictSides('notes/a.md');
  assert.deepEqual(away.state.calls, []);
});

test('sendResolution: остались конфликты — ждём и ничего не шлём', async () => {
  const { resolver, state } = makeResolver({ conflictsLeft: () => 2 });
  await resolver.sendResolution(false);
  assert.deepEqual(state.calls, [
    ['refreshConflicts'],
    ['toast', 'Waiting for 2 more.', 7000],
  ]);
});

test('sendResolution без автоотправки говорит, что уйдёт позже, по-человечески', async () => {
  const { resolver, state } = makeResolver({ uploadsChanges: () => false });
  await resolver.sendResolution(true);
  assert.deepEqual(state.calls.at(-1), ['toast', 'Send it when ready. Kept whole.', 7000]);
  assert.ok(!names(state).includes('syncNow'));
});

test('sendResolution успешная отправка: перечитать, отправить, перечитать, перезагрузить и сказать «ушло»', async () => {
  const { resolver, state } = makeResolver();
  await resolver.sendResolution(false);
  assert.deepEqual(names(state), ['refreshConflicts', 'syncNow', 'refreshConflicts', 'reloadAfterPull', 'toast']);
  assert.deepEqual(state.calls.at(-1), ['toast', 'Sent.', 7000]);
});

test('sendResolution: новый конфликт из синхронизации — главная новость, перезагрузки нет', async () => {
  const { resolver, state } = makeResolver({
    syncNow: async () => { state.calls.push(['syncNow']); return { ok: true, body: { conflicts: true } }; },
  });
  await resolver.sendResolution(false);
  assert.deepEqual(state.calls.at(-1), ['toast', 'New conflict arrived.', 7000]);
  assert.ok(!names(state).includes('reloadAfterPull'));
});

test('sendResolution: упавшая синхронизация уходит в «позже», а не в ошибку', async () => {
  const { resolver, state } = makeResolver({
    syncNow: async () => { throw new Error('offline'); },
  });
  await resolver.sendResolution(false);
  assert.deepEqual(state.calls.at(-1), ['toast', 'Later.', 7000]);
});

test('resolveLocked счастливый путь: пост, снять экран, отправить, перезагрузить заметку', async () => {
  const { resolver, state } = makeResolver();
  await resolver.resolveLocked({ keep: 'ours' });
  assert.deepEqual(state.calls.find(([n]) => n === 'postJson'), ['postJson', '/api/git/resolve-note', { path: 'notes/a.md', keep: 'ours' }]);
  assert.deepEqual(state.calls.find(([n]) => n === 'setLockedConflictEntry'), ['setLockedConflictEntry', null]);
  assert.ok(names(state).includes('reloadNote'));
  assert.equal(state.resolving, false);
});

test('resolveLocked при отказе сервера только тостит и флаг снимает', async () => {
  const { resolver, state } = makeResolver({
    postJson: async () => ({ ok: false, status: 500, body: { detail: 'boom' } }),
  });
  await resolver.resolveLocked({ content: 'merged' });
  assert.equal(state.calls.find(([n]) => n === 'failToast')[1].message, 'boom');
  assert.ok(!names(state).includes('setLockedConflictEntry'));
  assert.equal(state.resolving, false);
});

test('resolveLocked и resolveDeleted при активном разрешении или без файла не начинают работу', async () => {
  const busy = makeResolver();
  busy.state.resolving = true;
  await busy.resolver.resolveLocked({ keep: 'ours' });
  await busy.resolver.resolveDeleted('ours');
  assert.deepEqual(busy.state.calls, []);

  const noFile = makeResolver();
  noFile.state.path = '';
  await noFile.resolver.resolveLocked({ keep: 'ours' });
  assert.deepEqual(noFile.state.calls, []);
});

test('resolveDeleted с removed: домой, отправить, сказать об удалении; без removed — перезагрузить', async () => {
  const removed = makeResolver({
    postJson: async (url, payload) => { removedRef.state.calls.push(['postJson', url, payload]); return { ok: true, status: 200, body: { removed: true } }; },
  });
  const removedRef = removed;
  await removed.resolver.resolveDeleted('theirs');
  assert.deepEqual(removed.state.calls.find(([n]) => n === 'postJson'), ['postJson', '/api/git/resolve-note', { path: 'notes/a.md', keep: 'theirs' }]);
  assert.deepEqual(removed.state.calls.find(([n]) => n === 'setDeletedConflict'), ['setDeletedConflict', null]);
  assert.ok(names(removed.state).includes('goHome'));
  assert.deepEqual(removed.state.calls.find((c) => c[0] === 'toast' && c[1] === 'Deletion stands.'), ['toast', 'Deletion stands.', 7000]);
  // sendResolution внутри успел сказать своё перед финальным тостом.
  assert.ok(names(removed.state).includes('syncNow'));

  const kept = makeResolver();
  await kept.resolver.resolveDeleted('ours');
  assert.ok(names(kept.state).includes('reloadAfterPull'));
  assert.ok(!names(kept.state).includes('goHome'));
});

const conflicted = (mine, theirs) => ['head', '', '<<<<<<< HEAD', mine, '=======', theirs, '>>>>>>> other', '', 'tail'].join('\n');

function conflictedTwice() {
  return [
    'a', '<<<<<<< HEAD', 'one-mine', '=======', 'one-theirs', '>>>>>>> x',
    'mid', '<<<<<<< HEAD', 'two-mine', '=======', 'two-theirs', '>>>>>>> y', 'z',
  ].join('\n');
}

test('applyResolution применяет выборы от последней части и доводит текст до конца', async () => {
  const { resolver, state } = makeResolver();
  state.editedContent = conflictedTwice();
  await resolver.applyResolution({ choices: { 0: 'ours', 1: 'theirs' }, whole: false });
  assert.equal(state.editedContent, 'a\none-mine\nmid\ntwo-theirs\nz');
  assert.deepEqual(state.calls.find(([n]) => n === 'saveText')[2], 'a\none-mine\nmid\ntwo-theirs\nz');
  assert.deepEqual(state.calls.find(([n]) => n === 'setConflictCount'), ['setConflictCount', 0]);
  assert.deepEqual(state.calls.filter(([n]) => n === 'setNotice').at(-1), ['setNotice', '']);
  assert.ok(names(state).includes('syncNow'));
});

test('applyResolution без изменений текста не пишет ничего', async () => {
  const { resolver, state } = makeResolver();
  state.editedContent = 'clean text';
  await resolver.applyResolution({ choices: { 0: 'ours' }, whole: false });
  assert.deepEqual(state.calls, []);
});

test('applyResolution частично: оставшиеся маркеры названы, отправки нет', async () => {
  const { resolver, state } = makeResolver();
  state.editedContent = conflictedTwice();
  await resolver.applyResolution({ choices: { 1: 'ours' }, whole: false });
  assert.deepEqual(state.calls.filter(([n]) => n === 'setNotice').at(-1), ['setNotice', '1 left.']);
  assert.ok(!names(state).includes('syncNow'));
});

test('applyResolution без git-конфликта (409 и 400 Git not initialized) сохраняет текст как обычную правку', async () => {
  for (const response of [
    { ok: false, status: 409, body: {} },
    { ok: false, status: 400, body: { detail: 'Git not initialized' } },
  ]) {
    const { resolver, state } = makeResolver({ postJson: async () => response });
    state.editedContent = conflicted('mine', 'theirs');
    await resolver.applyResolution({ choices: { 0: 'ours' }, whole: true });
    assert.ok(names(state).includes('saveText'), response.status);
    assert.equal(state.calls.filter(([n]) => n === 'setNotice').at(-1)[1], '');
  }
});

test('applyResolution при настоящем отказе сервера показывает причину и не сохраняет', async () => {
  const { resolver, state } = makeResolver({
    postJson: async () => ({ ok: false, status: 500, body: { detail: 'git broke' } }),
  });
  state.editedContent = conflicted('mine', 'theirs');
  await resolver.applyResolution({ choices: { 0: 'ours' }, whole: false });
  assert.deepEqual(state.calls.at(-1), ['setNotice', 'Failed: git broke']);
  assert.ok(!names(state).includes('saveText'));
  await tick();
});
