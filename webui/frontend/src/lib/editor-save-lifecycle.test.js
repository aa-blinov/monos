import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTOSAVE_DELAY, createSaveLifecycleController } from './editor-save-lifecycle.js';

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeLifecycle(overrides = {}) {
  const state = {
    path: true,
    dirty: true,
    saving: false,
    conflict: false,
    saves: [],
    flushed: 0,
    cleared: 0,
    order: [],
  };
  const lifecycle = createSaveLifecycleController({
    hasPath: () => state.path,
    hasUnsavedChanges: () => state.dirty,
    isSaving: () => state.saving,
    inConflict: () => state.conflict,
    flushEditor: () => { state.flushed += 1; state.order.push('flush'); },
    save: async (options) => {
      state.saves.push(options);
      state.order.push('save');
      state.dirty = false;
      return true;
    },
    clearSavedMessage: () => { state.cleared += 1; },
    autosaveDelay: 25,
    savedMessageMs: 30,
    flushWaitMs: 120,
    flushPollMs: 5,
    ...overrides,
  });
  return { lifecycle, state };
}

test('AUTOSAVE_DELAY с паузой сериализации редактора даёт прежние 1500 мс', () => {
  // Пауза сборки разметки (250 мс) живёт в rich-editor-content.js; сумма не должна расти.
  assert.equal(AUTOSAVE_DELAY, 1250);
});

test('scheduleAutosave ставит один таймер и сохраняет после паузы', async () => {
  const { lifecycle, state } = makeLifecycle();
  lifecycle.scheduleAutosave();
  lifecycle.scheduleAutosave();
  lifecycle.scheduleAutosave();
  assert.deepEqual(state.saves, []);
  await tick(60);
  assert.equal(state.saves.length, 1);
});

test('scheduleAutosave не встаёт без файла, без правок или во время сохранения', async () => {
  for (const mutate of [
    (s) => { s.path = false; },
    (s) => { s.dirty = false; },
    (s) => { s.saving = true; },
  ]) {
    const { lifecycle, state } = makeLifecycle();
    mutate(state);
    lifecycle.scheduleAutosave();
    await tick(50);
    assert.deepEqual(state.saves, []);
  }
});

test('cancelAutosave снимает поставленный таймер', async () => {
  const { lifecycle, state } = makeLifecycle();
  lifecycle.scheduleAutosave();
  lifecycle.cancelAutosave();
  await tick(50);
  assert.deepEqual(state.saves, []);
});

test('noteSaved гасит сообщение по таймеру; повторный вызов откладывает гашение', async () => {
  const { lifecycle, state } = makeLifecycle();
  lifecycle.noteSaved();
  await tick(20);
  lifecycle.noteSaved();
  await tick(20);
  assert.equal(state.cleared, 0);
  await tick(30);
  assert.equal(state.cleared, 1);
});

test('cancelSavedMessageTimer не даёт сообщению погаснуть по таймеру', async () => {
  const { lifecycle, state } = makeLifecycle();
  lifecycle.noteSaved();
  lifecycle.cancelSavedMessageTimer();
  await tick(50);
  assert.equal(state.cleared, 0);
});

test('flushPending на чистом тексте ничего не сохраняет и отвечает true', async () => {
  const { lifecycle, state } = makeLifecycle();
  state.dirty = false;
  assert.equal(await lifecycle.flushPending(), true);
  assert.deepEqual(state.saves, []);
  assert.equal(state.flushed, 1);
});

test('flushPending сначала отдаёт редактору разметку, затем сохраняет через тот же путь и смотрит чистоту', async () => {
  const { lifecycle, state } = makeLifecycle();
  assert.equal(await lifecycle.flushPending(), true);
  assert.deepEqual(state.order, ['flush', 'save']);
  assert.deepEqual(state.saves, [{ rethrow: true }]);
});

test('flushPending после сохранения отвечает по оставшейся грязи', async () => {
  const { lifecycle, state } = makeLifecycle({
    save: async () => true, // typing continued during the save: still dirty
  });
  assert.equal(await lifecycle.flushPending(), false);
  assert.ok(state.dirty);
});

test('flushPending при конфликте ничего не пишет', async () => {
  const { lifecycle, state } = makeLifecycle();
  state.conflict = true;
  assert.equal(await lifecycle.flushPending(), false);
  assert.deepEqual(state.saves, []);
});

test('flushPending дожидается летящего сохранения, затем сохраняет остатки', async () => {
  const { lifecycle, state } = makeLifecycle();
  state.saving = true;
  setTimeout(() => { state.saving = false; }, 20);
  assert.equal(await lifecycle.flushPending(), true);
  assert.equal(state.saves.length, 1);
});

test('flushPending не дождавшись летящего сохранения в срок, отвечает false и не пишет поверх', async () => {
  const { lifecycle, state } = makeLifecycle({ flushWaitMs: 30 });
  state.saving = true;
  assert.equal(await lifecycle.flushPending(), false);
  assert.deepEqual(state.saves, []);
});

test('flushPending при упавшем сохранении отвечает false', async () => {
  const { lifecycle } = makeLifecycle({
    save: async () => { throw new Error('403'); },
  });
  assert.equal(await lifecycle.flushPending(), false);
});

test('dispose снимает оба таймера и запрещает повторный запуск после размонтирования', async () => {
  const { lifecycle, state } = makeLifecycle({ autosaveDelay: 10, savedMessageMs: 10 });
  lifecycle.scheduleAutosave();
  lifecycle.noteSaved();
  lifecycle.dispose();
  lifecycle.scheduleAutosave(10);
  lifecycle.noteSaved();
  await tick(60);
  assert.deepEqual(state.saves, []);
  assert.equal(state.cleared, 0);
});

test('scheduleAutosave applies failure backoff and resets on success', async () => {
  const { lifecycle, state } = makeLifecycle({ autosaveDelay: 15 });
  lifecycle.recordSaveFailure();
  lifecycle.scheduleAutosave();
  await tick(50);
  assert.equal(state.saves.length, 0, 'failure backoff delays retry past base autosaveDelay');
  lifecycle.cancelAutosave();

  lifecycle.recordSaveSuccess();
  lifecycle.scheduleAutosave();
  await tick(40);
  assert.equal(state.saves.length, 1, 'success resets delay back to autosaveDelay');
});
