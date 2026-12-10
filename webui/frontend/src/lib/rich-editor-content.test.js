import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditorContentSync, shouldApplyExternal } from './rich-editor-content.js';

function fakeEditor() {
  const calls = [];
  const chain = {
    setMeta: (key, value) => { calls.push(['setMeta', key, value]); return chain; },
    setContent: (content, options) => { calls.push(['setContent', content, options]); return chain; },
    run: () => { calls.push(['run']); },
  };
  return {
    calls,
    chain: () => chain,
    storage: { wikiLinks: { statuses: { cleared: 0, clear() { this.cleared += 1; } } } },
  };
}

function makeSync(overrides = {}) {
  const emitted = [];
  const remembered = [];
  const sync = createEditorContentSync({
    emitUpdate: (md) => emitted.push(md),
    fallbackContent: () => 'prop-content',
    flushDelay: 10,
    createNoteMarkdown: () => ({
      serialize: () => 'serialized',
      remember: (md) => remembered.push(md),
    }),
    ...overrides,
  });
  return { sync, emitted, remembered };
}

test('serialize до bind и для чужого редактора берёт внешний fallback, после bind — сериализатор заметки', () => {
  const { sync } = makeSync();
  assert.equal(sync.serialize(), 'prop-content');
  const editor = fakeEditor();
  sync.bind(editor, '# Title\n');
  assert.equal(sync.serialize(editor), 'serialized');
  assert.equal(sync.serialize(fakeEditor()), 'prop-content');
  assert.equal(sync.lastAppliedContent, '# Title\n');
});

test('noteDirty дебаунсит: emit один раз после паузы и запоминает отправленное', async () => {
  const { sync, emitted } = makeSync();
  sync.bind(fakeEditor(), 'start');
  sync.noteDirty();
  sync.noteDirty();
  assert.deepEqual(emitted, []);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(emitted, ['serialized']);
  assert.equal(sync.lastEmittedMarkdown, 'serialized');
  assert.equal(sync.dirty, false);
});

test('flush отчётливо отдаёт накопленное сразу и повторно ничего не шлёт', async () => {
  const { sync, emitted } = makeSync();
  sync.bind(fakeEditor(), 'start');
  sync.flush();
  assert.deepEqual(emitted, []);
  sync.noteDirty();
  sync.flush();
  assert.deepEqual(emitted, ['serialized']);
  sync.flush();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(emitted, ['serialized']);
});

test('applyContent заменяет документ без истории, чистит статусы ссылок и запоминает источник блоков', () => {
  const { sync, remembered } = makeSync();
  const editor = fakeEditor();
  sync.bind(editor, 'old');
  sync.applyContent(editor, '# New\n\nbody\n');
  assert.equal(editor.storage.wikiLinks.statuses.cleared, 1);
  assert.deepEqual(editor.calls.map(([name]) => name), ['setMeta', 'setContent', 'run']);
  assert.deepEqual(editor.calls[0].slice(1), ['addToHistory', false]);
  assert.equal(editor.calls[1][1].type, 'doc');
  assert.deepEqual(editor.calls[1][2], { emitUpdate: false });
  assert.deepEqual(remembered, ['old', '# New\n\nbody\n']);
});

test('shouldApplyExternal отсекает эхо, уже применённое и уже показанное', () => {
  const base = { nextContent: 'next', lastAppliedContent: 'prev', lastEmittedMarkdown: 'echo', currentMarkdown: 'current' };
  assert.equal(shouldApplyExternal(base), true);
  assert.equal(shouldApplyExternal({ ...base, nextContent: 'prev' }), false);
  assert.equal(shouldApplyExternal({ ...base, nextContent: 'echo' }), false);
  assert.equal(shouldApplyExternal({ ...base, currentMarkdown: 'next' }), false);
});
