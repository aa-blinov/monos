import test from 'node:test';
import assert from 'node:assert/strict';
import { createWikiBarController } from './rich-editor-wiki-bar.js';

function fakeEditor({ from = 5, empty = true, focused = true } = {}) {
  return {
    state: { selection: { from, empty } },
    view: { hasFocus: () => focused },
  };
}

function makeBar(overrides = {}) {
  const calls = { open: [], create: [], focusAmbiguous: [], resolved: [] };
  const bar = createWikiBarController({
    readLink: () => ({ from: 2, to: 9, target: 'Plan' }),
    readExternal: () => null,
    statusOf: () => ({ kind: 'found', path: 'notes/Plan.md', name: 'Plan' }),
    resolveStatus: async (target) => {
      calls.resolved.push(target);
      return { kind: 'missing' };
    },
    focusAmbiguous: (editor, target) => calls.focusAmbiguous.push([editor, target]),
    measure: () => ({
      rect: { left: 100, top: 50, width: 800 },
      coordsAtPos: (pos) => (pos === 2 ? { left: 140, bottom: 90 } : { left: 200, bottom: 90 }),
      barWidth: 288,
    }),
    onOpen: (status) => calls.open.push(status),
    onCreate: (target) => calls.create.push(target),
    ...overrides,
  });
  return { bar, calls };
}

test('update читает ссылку под кареткой, ставит статус и размещает бар под ссылкой', () => {
  const { bar } = makeBar();
  const link = bar.update(fakeEditor(), true);
  assert.equal(link.target, 'Plan');
  assert.equal(link.status.kind, 'found');
  assert.equal(bar.state.link, link);
  // left: start.left - rect.left = 40 (внутри поверхности), top: низ строки - rect.top + 6 = 46.
  assert.deepEqual(bar.state.position, { left: 40, top: 46 });
});

test('update без редактора убирает бар; не редактируется / нет фокуса / выделение непусто — бара нет', () => {
  const { bar } = makeBar();
  bar.update(fakeEditor(), true);
  assert.ok(bar.state.link);
  assert.equal(bar.update(null, true), null);
  assert.equal(bar.state.link, null);

  assert.equal(bar.update(fakeEditor(), false), null);
  assert.equal(bar.update(fakeEditor({ focused: false }), true), null);
  assert.equal(bar.update(fakeEditor({ empty: false }), true), null);
});

test('без вики-ссылки бар берётся из веб-адреса под кареткой', () => {
  const externalReads = [];
  const { bar } = makeBar({
    readLink: () => null,
    readExternal: (editor, caret) => {
      externalReads.push(caret);
      return { from: 3, to: 12, href: 'https://example.com' };
    },
  });
  const link = bar.update(fakeEditor({ from: 7 }), true);
  assert.deepEqual(externalReads, [7]);
  assert.equal(link.status.kind, 'external');
  assert.equal(link.target, 'https://example.com');
  assert.deepEqual([link.from, link.to], [3, 12]);
});

test('ошибка замера или его отсутствие не двигают бар с последнего места', () => {
  const { bar } = makeBar();
  bar.update(fakeEditor(), true);
  const placed = bar.state.position;

  const throwing = makeBar({
    measure: () => ({
      rect: { left: 0, top: 0, width: 800 },
      coordsAtPos: () => { throw new Error('no layout'); },
      barWidth: 288,
    }),
  }).bar;
  throwing.update(fakeEditor(), true);
  assert.deepEqual(throwing.state.position, { left: 0, top: 0 });

  const unmeasured = makeBar({ measure: () => null }).bar;
  unmeasured.update(fakeEditor(), true);
  assert.deepEqual(unmeasured.state.position, { left: 0, top: 0 });
  assert.deepEqual(bar.state.position, placed);
});

test('activate с известным статусом found открывает заметку и убирает бар, не спрашивая сервер', async () => {
  const { bar, calls } = makeBar();
  const editor = fakeEditor();
  bar.update(editor, true);
  await bar.activate(editor, 'Plan');
  assert.deepEqual(calls.open.map((s) => s.path), ['notes/Plan.md']);
  assert.deepEqual(calls.resolved, []);
  assert.equal(bar.state.link, null);
});

test('activate с pending/unknown добирает статус и дальше ведёт себя как обычно', async () => {
  const { bar, calls } = makeBar({
    statusOf: () => ({ kind: 'pending' }),
  });
  const editor = fakeEditor();
  bar.update(editor, true);
  await bar.activate(editor, 'Plan');
  assert.deepEqual(calls.resolved, ['Plan']);
  assert.deepEqual(calls.create, ['Plan']);
  assert.equal(bar.state.link, null);
});

test('activate при упавшем разрешении молчит: ничего не открывает и не убирает бар', async () => {
  const { bar, calls } = makeBar({
    statusOf: () => ({ kind: 'unknown' }),
    resolveStatus: async () => { throw new Error('offline'); },
  });
  const editor = fakeEditor();
  bar.update(editor, true);
  await bar.activate(editor, 'Plan');
  assert.deepEqual(calls.open, []);
  assert.deepEqual(calls.create, []);
  assert.ok(bar.state.link);
});

test('activate с ambiguous ставит каретку в ссылку и не убирает бар', async () => {
  const { bar, calls } = makeBar({
    statusOf: () => ({ kind: 'ambiguous' }),
  });
  const editor = fakeEditor();
  bar.update(editor, true);
  await bar.activate(editor, 'Plan');
  assert.equal(calls.focusAmbiguous.length, 1);
  assert.equal(calls.focusAmbiguous[0][0], editor);
  assert.equal(calls.focusAmbiguous[0][1], 'Plan');
  assert.ok(bar.state.link);
});
