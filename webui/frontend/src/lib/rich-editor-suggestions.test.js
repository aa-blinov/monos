import test from 'node:test';
import assert from 'node:assert/strict';
import {
  slashSearchText,
  matchesSlashQuery,
  findSlashTrigger,
  slashQueryBetween,
  wikiLinkContextAt,
  computeMenuPosition,
  stepSuggestionIndex,
  createLatestSuggestionFetcher,
  wikiLinkHereFor,
  wikiBarPositionFor,
  shouldRefreshWikiSuggestions,
  wikiSelectionFor,
  advanceSlashQuery,
  clampWikiSuggestionIndex,
  createSlashMenuController,
  createWikiSuggestionController,
  refreshSlashQuery,
} from './rich-editor-suggestions.js';

const docOf = (text) => ({ textBetween: (from, to) => text.slice(from, to) });

test('matchesSlashQuery находит по подстроке, подпоследовательности и кириллице', () => {
  const table = { id: 'table', markdown: '' };
  assert.equal(matchesSlashQuery(table, 'tab', 'Table'), true);
  assert.equal(matchesSlashQuery(table, 'таб', 'Таблица'), true);
  assert.equal(matchesSlashQuery({ id: 'heading3', markdown: '###' }, 'h3', 'Heading 3'), true);
  assert.equal(matchesSlashQuery({ id: 'heading1', markdown: '#' }, 'zzz', 'Heading 1'), false);
  assert.equal(matchesSlashQuery(table, '', 'Table'), true);
  assert.match(slashSearchText(table, 'Table'), /^table  table$/);
});

test('findSlashTrigger идёт назад от каретки только по символам запроса', () => {
  assert.equal(findSlashTrigger(docOf('/tab'), 4), 0);
  assert.equal(findSlashTrigger(docOf('hello /tab'), 10), 6);
  assert.equal(findSlashTrigger(docOf('/'), 1), 0);
  assert.equal(findSlashTrigger(docOf('a/b c'), 5), null);
  assert.equal(findSlashTrigger(docOf('CI/CD'), 5), null);
  assert.equal(findSlashTrigger(docOf('src/lib'), 7), null);
  assert.equal(findSlashTrigger(docOf('https://'), 8), null);
  assert.equal(findSlashTrigger(docOf('plain words'), 11), null);
  assert.equal(findSlashTrigger(docOf(''), 0), null);
});

test('slashQueryBetween читает запрос между триггером и кареткой', () => {
  assert.equal(slashQueryBetween(docOf('/tab'), 0, 4), 'tab');
  assert.equal(slashQueryBetween(docOf('x /h3'), 2, 5), 'h3');
});

test('wikiLinkContextAt разбирает открытый [[ и отвергает готовые/битые ссылки', () => {
  assert.deepEqual(wikiLinkContextAt('see [[Wel', 9), { from: 6, to: 9, query: 'Wel' });
  assert.deepEqual(wikiLinkContextAt('[[', 2), { from: 2, to: 2, query: '' });
  assert.equal(wikiLinkContextAt('[[Wel]]', 7), null);
  assert.equal(wikiLinkContextAt('[[a\nb', 5), null);
  assert.equal(wikiLinkContextAt('[[a|b', 5), null);
  assert.equal(wikiLinkContextAt('[[a[b', 5), null);
  assert.equal(wikiLinkContextAt('no link here', 12), null);
});

test('computeMenuPosition ставит меню под каретку, когда место есть', () => {
  const pos = computeMenuPosition({
    surface: { left: 0, top: 0, width: 800, height: 600 },
    anchor: { left: 100, bottom: 50 },
    caret: { top: 30, bottom: 50 },
    menuWidth: 256,
    menuHeight: 200,
  });
  assert.deepEqual(pos, { left: 100, top: 56, maxHeight: null });
});

test('computeMenuPosition уезжает над строкой, когда снизу не помещается', () => {
  const pos = computeMenuPosition({
    surface: { left: 0, top: 0, width: 800, height: 600 },
    anchor: { left: 100, bottom: 580 },
    caret: { top: 560, bottom: 580 },
    menuWidth: 256,
    menuHeight: 200,
  });
  assert.deepEqual(pos, { left: 100, top: 354, maxHeight: null });
});

test('computeMenuPosition ограничивает высоту длинного списка вместо подъёма', () => {
  const pos = computeMenuPosition({
    surface: { left: 0, top: 0, width: 800, height: 300 },
    anchor: { left: 700, bottom: 40 },
    caret: { top: 20, bottom: 40 },
    menuWidth: 256,
    menuHeight: 280,
  });
  // Снизу не помещается и сверху места нет: меню остаётся под кареткой и листается; слева — у правого края.
  assert.deepEqual(pos, { left: 536, top: 46, maxHeight: 246 });
});

test('stepSuggestionIndex ходит по кругу в обе стороны', () => {
  assert.equal(stepSuggestionIndex(0, 1, 3), 1);
  assert.equal(stepSuggestionIndex(2, 1, 3), 0);
  assert.equal(stepSuggestionIndex(0, -1, 3), 2);
  assert.equal(stepSuggestionIndex(5, 1, 0), 5);
});

test('latest-only фетчер отбрасывает устаревшие ответы и гасит ошибки в пустой список', async () => {
  const pending = new Map();
  const fetchSuggestions = createLatestSuggestionFetcher((query) => new Promise((resolve, reject) => {
    pending.set(query, { resolve, reject });
  }));
  const first = fetchSuggestions('a');
  const second = fetchSuggestions('ab');
  pending.get('ab').resolve([{ name: 'AB' }]);
  assert.deepEqual(await second, [{ name: 'AB' }]);
  pending.get('a').resolve([{ name: 'A' }]);
  assert.equal(await first, null);

  const failing = createLatestSuggestionFetcher(async () => { throw new Error('boom'); });
  assert.deepEqual(await failing('x'), []);
});

test('wikiLinkHereFor показывает вики-ссылку со статусом, иначе внешний адрес, иначе ничего', () => {
  const base = {
    editable: true,
    hasFocus: true,
    selectionEmpty: true,
    link: null,
    external: null,
    statusOf: (target) => ({ kind: 'found', name: target }),
    caret: 5,
  };
  assert.equal(wikiLinkHereFor({ ...base, editable: false }), null);
  assert.equal(wikiLinkHereFor({ ...base, hasFocus: false }), null);
  assert.equal(wikiLinkHereFor({ ...base, selectionEmpty: false }), null);
  assert.deepEqual(
    wikiLinkHereFor({ ...base, link: { from: 2, to: 9, target: 'Welcome' } }),
    { from: 2, to: 9, target: 'Welcome', status: { kind: 'found', name: 'Welcome' } },
  );
  assert.deepEqual(
    wikiLinkHereFor({ ...base, external: { href: 'https://example.com/a' } }),
    { from: 5, to: 5, target: 'https://example.com/a', status: { kind: 'external', href: 'https://example.com/a' } },
  );
  assert.deepEqual(
    wikiLinkHereFor({ ...base, external: { from: 2, to: 8, href: 'https://example.com/a' } }).from,
    2,
  );
  assert.equal(wikiLinkHereFor({ ...base, external: { href: 'javascript:alert(1)' } }), null);
  assert.equal(wikiLinkHereFor(base), null);
});

test('wikiBarPositionFor ставит бар под ссылкой и не даёт уехать за край поверхности', () => {
  const surface = { left: 100, top: 50, width: 800, height: 600 };
  assert.deepEqual(
    wikiBarPositionFor(surface, { left: 180, bottom: 90 }, { left: 260, bottom: 92 }, 288),
    { left: 80, top: 48 },
  );
  // Ссылка у правого края: бар прижат внутрь поверхности.
  assert.equal(wikiBarPositionFor(surface, { left: 850, bottom: 90 }, { left: 900, bottom: 92 }, 288).left, 504);
});

const fakeDoc = (text) => ({
  content: { size: text.length + 2 },
  // Document positions account for the paragraph wrapper: pos 1 is the first character.
  textBetween: (from, to) => text.slice(Math.max(0, from - 1), Math.max(0, to - 1)),
});

test('shouldRefreshWikiSuggestions: закрытый список обновляется от любой клавиши, открытый — не от навигации', () => {
  assert.equal(shouldRefreshWikiSuggestions(false, 'ArrowDown'), true);
  assert.equal(shouldRefreshWikiSuggestions(false, 'a'), true);
  assert.equal(shouldRefreshWikiSuggestions(true, 'ArrowDown'), false);
  assert.equal(shouldRefreshWikiSuggestions(true, 'Enter'), false);
  assert.equal(shouldRefreshWikiSuggestions(true, 'Tab'), false);
  assert.equal(shouldRefreshWikiSuggestions(true, 'w'), true);
});

test('wikiSelectionFor продолжает существующий закрывающий ]] и предпочитает insertText имени', () => {
  const doc = fakeDoc('[[Wel]]');
  assert.deepEqual(
    wikiSelectionFor({ name: 'Welcome', insertText: 'Wel' }, { from: 1, to: 6 }, doc),
    { from: 1, to: 8, text: 'Wel]]' },
  );
  assert.deepEqual(
    wikiSelectionFor({ name: 'Welcome' }, { from: 1, to: 6 }, doc),
    { from: 1, to: 8, text: 'Welcome]]' },
  );
});

test('wikiSelectionFor у конца документа не читает за пределы и отказывается без текста', () => {
  const doc = fakeDoc('[[Wel]]');
  assert.deepEqual(
    wikiSelectionFor({ name: 'Welcome' }, { from: 1, to: 8 }, doc),
    { from: 1, to: 8, text: 'Welcome]]' },
  );
  assert.equal(wikiSelectionFor({}, { from: 1, to: 6 }, doc), null);
  assert.equal(wikiSelectionFor(null, { from: 1, to: 6 }, doc), null);
  assert.equal(wikiSelectionFor({ name: 'Welcome' }, null, doc), null);
});

test('advanceSlashQuery: без изменений — null, смена запроса сбрасывает индекс, бесплодный запрос закрывает меню', () => {
  assert.equal(advanceSlashQuery('ta', 'ta', true), null);
  assert.deepEqual(advanceSlashQuery('t', 'ta', true), { open: true, query: 'ta', activeIndex: 0 });
  assert.deepEqual(advanceSlashQuery('tab', 'tabx', false), { open: false, query: '', activeIndex: 0 });
  assert.deepEqual(advanceSlashQuery('tab', '', true), { open: true, query: '', activeIndex: 0 });
});

test('clampWikiSuggestionIndex держит индекс внутри списка того же контекста', () => {
  assert.equal(clampWikiSuggestionIndex(2, true, 5), 2);
  assert.equal(clampWikiSuggestionIndex(9, true, 5), 4);
  assert.equal(clampWikiSuggestionIndex(3, true, 0), 0);
  assert.equal(clampWikiSuggestionIndex(3, false, 5), 0);
});

test('контроллер слэш-меню: open сбрасывает запрос и индекс, close сохраняет индекс', () => {
  const controller = createSlashMenuController();
  assert.deepEqual(controller.state, { open: false, from: null, query: '', activeIndex: 0 });
  controller.open(4);
  assert.deepEqual(controller.state, { open: true, from: 4, query: '', activeIndex: 0 });
  controller.step(1, 11);
  controller.step(1, 11);
  assert.equal(controller.state.activeIndex, 2);
  controller.close();
  assert.deepEqual(controller.state, { open: false, from: null, query: '', activeIndex: 2 });
});

test('контроллер слэш-меню: advance применяет запрос, без совпадений закрывает, без изменений молчит', () => {
  const controller = createSlashMenuController();
  controller.open(0);
  controller.step(1, 11);
  assert.equal(controller.advance('ta', true), true);
  assert.deepEqual(controller.state, { open: true, from: 0, query: 'ta', activeIndex: 0 });
  assert.equal(controller.advance('ta', true), false);
  assert.equal(controller.advance('tabx', false), true);
  assert.deepEqual(controller.state, { open: false, from: null, query: '', activeIndex: 0 });
});

test('контроллер слэш-меню: подписка получает каждое состояние и отписка останавливает', () => {
  const controller = createSlashMenuController();
  const seen = [];
  const unsubscribe = controller.subscribe((state) => seen.push({ ...state }));
  controller.open(2);
  controller.setFrom(5);
  controller.setActiveIndex(3);
  controller.close();
  unsubscribe();
  controller.open(9);
  assert.deepEqual(seen, [
    { open: false, from: null, query: '', activeIndex: 0 },
    { open: true, from: 2, query: '', activeIndex: 0 },
    { open: true, from: 5, query: '', activeIndex: 0 },
    { open: true, from: 5, query: '', activeIndex: 3 },
    { open: false, from: null, query: '', activeIndex: 3 },
  ]);
});

test('контроллер вики: begin ставит диапазон и снимок, apply хранит результат и клампит индекс', () => {
  const ctl = createWikiSuggestionController();
  assert.deepEqual(ctl.state, { range: null, suggestions: [], activeIndex: 0, lastKey: '' });
  const ctx = { from: 3, to: 6, query: 'Wel' };
  const snap = ctl.begin(ctx);
  assert.deepEqual(snap, { contextKey: '3:6:Wel', previousKey: '', previousIndex: 0 });
  assert.equal(ctl.state.range, ctx);
  assert.equal(ctl.apply([{ name: 'Welcome' }], snap), true);
  assert.deepEqual(ctl.state.suggestions, [{ name: 'Welcome' }]);
  assert.equal(ctl.state.lastKey, '3:6:Wel');
  assert.equal(ctl.state.activeIndex, 0);
});

test('контроллер вики: тот же контекст держит индекс (кламп), новый — сбрасывает на 0', () => {
  const ctl = createWikiSuggestionController();
  const first = ctl.begin({ from: 1, to: 4, query: 'Wel' });
  ctl.apply([{ name: 'A' }, { name: 'B' }, { name: 'C' }], first);
  ctl.step(1);
  assert.equal(ctl.state.activeIndex, 1);
  const sameCtx = ctl.begin({ from: 1, to: 5, query: 'Welc' });
  ctl.apply([{ name: 'A' }], sameCtx);
  assert.equal(ctl.state.activeIndex, 0);
  const before = ctl.state;
  assert.equal(ctl.apply(null, sameCtx), false);
  assert.equal(ctl.state, before);
});

test('контроллер вики: begin(null) и close очищают всё, emptyList только список', () => {
  const ctl = createWikiSuggestionController();
  const snap = ctl.begin({ from: 1, to: 4, query: 'Wel' });
  ctl.apply([{ name: 'A' }], snap);
  ctl.emptyList();
  assert.deepEqual(ctl.state.suggestions, []);
  assert.equal(ctl.state.range.query, 'Wel');
  assert.equal(ctl.begin(null), null);
  assert.deepEqual(ctl.state, { range: null, suggestions: [], activeIndex: 0, lastKey: '' });
  const snap2 = ctl.begin({ from: 1, to: 4, query: 'Wel' });
  ctl.apply([{ name: 'A' }], snap2);
  ctl.close();
  assert.deepEqual(ctl.state, { range: null, suggestions: [], activeIndex: 0, lastKey: '' });
});

test('контроллер вики: step ходит по списку, setActiveIndex двигает подсветку, подписка видит переходы', () => {
  const ctl = createWikiSuggestionController();
  const seen = [];
  const unsubscribe = ctl.subscribe((state) => seen.push(state.activeIndex));
  const snap = ctl.begin({ from: 1, to: 4, query: 'Wel' });
  ctl.apply([{ name: 'A' }, { name: 'B' }], snap);
  ctl.step(1);
  ctl.step(1);
  ctl.setActiveIndex(1);
  unsubscribe();
  ctl.step(-1);
  assert.equal(ctl.state.activeIndex, 0);
  assert.deepEqual(seen, [0, 0, 0, 1, 0, 1]);
});

function fakeSlashMenu({ open = true, from = null } = {}) {
  const calls = [];
  return {
    calls,
    open,
    from,
    setFrom(value) { calls.push(['setFrom', value]); this.from = value; },
    close() { calls.push(['close']); this.open = false; },
    advance(query, hasMatches) { calls.push(['advance', query, hasMatches]); },
  };
}

const COMMANDS = [{ id: 'table' }, { id: 'heading1' }];
const LABELS = { table: 'Table', heading1: 'Heading 1' };

test('refreshSlashQuery при закрытом меню ничего не делает', () => {
  const menu = fakeSlashMenu({ open: false });
  const acted = refreshSlashQuery({
    menu, caretFrom: 4, textBetween: docOf('/tab').textBetween, commands: COMMANDS, labelFor: (c) => LABELS[c.id],
  });
  assert.equal(acted, false);
  assert.deepEqual(menu.calls, []);
});

test('refreshSlashQuery без триггера восстанавливает его от каретки и продвигает запрос', () => {
  const menu = fakeSlashMenu();
  const acted = refreshSlashQuery({
    menu, caretFrom: 4, textBetween: docOf('/tab').textBetween, commands: COMMANDS, labelFor: (c) => LABELS[c.id],
  });
  assert.equal(acted, true);
  assert.deepEqual(menu.calls, [['setFrom', 0], ['advance', 'tab', true]]);
});

test('refreshSlashQuery сохраняет известный триггер и не спрашивает документ заново', () => {
  const menu = fakeSlashMenu({ from: 1 });
  const acted = refreshSlashQuery({
    menu, caretFrom: 5, textBetween: docOf('x/tab').textBetween, commands: COMMANDS, labelFor: (c) => LABELS[c.id],
  });
  assert.equal(acted, true);
  assert.deepEqual(menu.calls, [['advance', 'tab', true]]);
  assert.equal(menu.from, 1);
});

test('refreshSlashQuery без находимого слэша ставит null и выходит', () => {
  const menu = fakeSlashMenu();
  const acted = refreshSlashQuery({
    menu, caretFrom: 3, textBetween: docOf('abc').textBetween, commands: COMMANDS, labelFor: (c) => LABELS[c.id],
  });
  assert.equal(acted, false);
  assert.deepEqual(menu.calls, [['setFrom', null]]);
});

test('refreshSlashQuery закрывает меню, когда каретка вернулась к триггеру или раньше', () => {
  for (const caretFrom of [2, 1]) {
    const menu = fakeSlashMenu({ from: 2 });
    const acted = refreshSlashQuery({
      menu, caretFrom, textBetween: docOf('x/tab').textBetween, commands: COMMANDS, labelFor: (c) => LABELS[c.id],
    });
    assert.equal(acted, true);
    assert.deepEqual(menu.calls, [['close']]);
  }
});

test('refreshSlashQuery: запросу без совпадений продвигает hasMatches=false (меню закроется)', () => {
  const menu = fakeSlashMenu({ from: 0 });
  refreshSlashQuery({
    menu, caretFrom: 4, textBetween: docOf('/zzz').textBetween, commands: COMMANDS, labelFor: (c) => LABELS[c.id],
  });
  assert.deepEqual(menu.calls, [['advance', 'zzz', false]]);
});

test('refreshSlashQuery: пустой запрос после слэша всегда имеет совпадения', () => {
  const menu = fakeSlashMenu({ from: 0 });
  refreshSlashQuery({
    menu, caretFrom: 1, textBetween: docOf('/').textBetween, commands: COMMANDS, labelFor: (c) => LABELS[c.id],
  });
  assert.deepEqual(menu.calls, [['advance', '', true]]);
});

test('wikiBarPositionFor flips above the link when bottom overflows', () => {
  const pos = wikiBarPositionFor(
    { left: 0, top: 0, width: 600, height: 300 },
    { left: 40, top: 260, bottom: 280 },
    { left: 120, top: 260, bottom: 280 },
    260,
    44,
  );
  assert.equal(pos.left, 40);
  assert.equal(pos.top, 210);
});
