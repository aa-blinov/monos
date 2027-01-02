import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFooterMenuItems, pickFooterMenuAction, runFooterMenuPick, saveLineIsError, saveLineText } from './editor-footer-menu.js';

const ICONS = Object.fromEntries(
  ['Pin', 'Star', 'Palette', 'Lock', 'Share2', 'History', 'Download', 'FileText', 'Columns2', 'Copy', 'Focus', 'Trash2']
    .map((name) => [name, name]),
);

const TEXT = {
  pinUnpin: 'Unpin', pinDo: 'Pin',
  favoriteRemove: 'Remove favorite', favoriteAdd: 'Favorite',
  noteColor: 'Color', lockMenu: 'Lock', history: 'History',
  exportLabel: 'Export', richMode: 'Rich', rawMode: 'Raw', splitMode: 'Split view',
  copyNotePath: 'Copy path', shareNote: 'Share', focusOff: 'Focus off', focusOn: 'Focus on',
  moveToTrash: 'Trash',
};

function build(overrides = {}) {
  return buildFooterMenuItems({
    text: TEXT,
    icons: ICONS,
    pinned: false,
    favorite: false,
    locked: false,
    inConflict: false,
    hasPath: true,
    rawMode: false,
    focusMode: false,
    phone: false,
    ...overrides,
  });
}

const values = (items) => items.map((item) => item.value);
const byValue = (items, value) => items.find((item) => item.value === value);

test('полный десктопный набор: группы разделителями в прежнем порядке', () => {
  const items = build();
  assert.deepEqual(values(items), [
    'pin', 'favorite', 'share', 'sep-state',
    'color', 'lock', 'sep-note',
    'history', 'export', 'raw', 'split', 'copy-path', 'sep-file',
    'focus', 'sep-view',
    'trash',
  ]);
  assert.equal(byValue(items, 'trash').danger, true);
});

test('подписи и заливка иконок зависят от состояния', () => {
  const items = build({ pinned: true, favorite: true, rawMode: true, focusMode: true });
  assert.equal(byValue(items, 'pin').label, 'Unpin');
  assert.equal(byValue(items, 'pin').iconProps.fill, 'currentColor');
  assert.equal(byValue(items, 'favorite').label, 'Remove favorite');
  assert.equal(byValue(items, 'favorite').iconProps.fill, 'currentColor');
  assert.equal(byValue(items, 'raw').label, 'Rich');
  assert.equal(byValue(items, 'focus').label, 'Focus off');

  const plain = build();
  assert.equal(byValue(plain, 'pin').label, 'Pin');
  assert.equal(byValue(plain, 'pin').iconProps.fill, 'none');
  assert.equal(byValue(plain, 'favorite').label, 'Favorite');
  assert.equal(byValue(plain, 'raw').label, 'Raw');
  assert.equal(byValue(plain, 'focus').label, 'Focus on');
});

test('запертая заметка: нет избранного и ссылки', () => {
  const items = build({ locked: true });
  assert.equal(byValue(items, 'favorite'), undefined);
  assert.equal(byValue(items, 'share'), undefined);
});

test('телефон: нет copy-path, остальное на месте', () => {
  const items = build({ phone: true });
  assert.equal(byValue(items, 'copy-path'), undefined);
  assert.ok(byValue(items, 'pin'));
  assert.ok(byValue(items, 'history'));
});

test('конфликт прячет историю; без файла нет истории и пути', () => {
  assert.equal(byValue(build({ inConflict: true }), 'history'), undefined);

  const noPath = build({ hasPath: false });
  for (const value of ['history', 'copy-path']) {
    assert.equal(byValue(noPath, value), undefined, value);
  }
  assert.ok(byValue(noPath, 'export'));
});

test('раздельный вид: подпись, когда его нет, и порядок действий', () => {
  const items = build();
  assert.equal(byValue(items, 'split').label, 'Split view');
  assert.equal(byValue(items, 'split').icon, 'Columns2');
  assert.equal(byValue(items, 'split').testid, 'toggle-split-mode');

  const active = build({ splitMode: true });
  assert.equal(byValue(active, 'split').label, 'Rich');

  assert.equal(byValue(build({ inConflict: true }), 'split'), undefined);
  assert.equal(byValue(build({ locked: true }), 'split'), undefined);

  const calls = [];
  const routed = runFooterMenuPick('split', {
    closeMenu: () => calls.push('closeMenu'),
    flushEditor: () => calls.push('flushEditor'),
    toggleSplit: () => calls.push('toggleSplit'),
  });
  assert.deepEqual(routed, { type: 'split' });
  assert.deepEqual(calls, ['closeMenu', 'flushEditor', 'toggleSplit']);
});

function recordingActions() {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    actions: {
      closeMenu: record('closeMenu'),
      togglePinned: record('togglePinned'),
      toggleFavorite: record('toggleFavorite'),
      anchorPanel: record('anchorPanel'),
      togglePanel: record('togglePanel'),
      toggleFocus: record('toggleFocus'),
      flushEditor: record('flushEditor'),
      toggleRaw: record('toggleRaw'),
      showHistory: record('showHistory'),
      copyPath: record('copyPath'),
      trash: record('trash'),
    },
  };
}

test('pickFooterMenuAction маршрутизирует каждое значение меню; неизвестное — nowhere', () => {
  assert.deepEqual(pickFooterMenuAction('pin'), { type: 'pin' });
  assert.deepEqual(pickFooterMenuAction('lock'), { type: 'panel', panel: 'lock', anchor: 'lock' });
  assert.deepEqual(pickFooterMenuAction('export'), { type: 'panel', panel: 'export', anchor: 'export' });
  assert.deepEqual(pickFooterMenuAction('sep-state'), null);
  assert.deepEqual(pickFooterMenuAction('nope'), null);
  assert.deepEqual(pickFooterMenuAction(''), null);
});

test('runFooterMenuPick сначала закрывает меню, затем выполняет действие', () => {
  const { actions, calls } = recordingActions();
  runFooterMenuPick('pin', actions);
  assert.deepEqual(calls, [['closeMenu'], ['togglePinned']]);

  calls.length = 0;
  runFooterMenuPick('copy-path', actions);
  assert.deepEqual(calls, [['closeMenu'], ['copyPath']]);

  calls.length = 0;
  runFooterMenuPick('trash', actions);
  assert.deepEqual(calls, [['closeMenu'], ['trash']]);
});

test('runFooterMenuPick: якорь панели ставится до открытия', () => {
  const { actions, calls } = recordingActions();
  runFooterMenuPick('export', actions);
  assert.deepEqual(calls, [['closeMenu'], ['anchorPanel', 'export'], ['togglePanel', 'export']]);

  calls.length = 0;
  runFooterMenuPick('color', actions);
  assert.deepEqual(calls, [['closeMenu'], ['anchorPanel', 'color'], ['togglePanel', 'color']]);
});

test('runFooterMenuPick: сырой режим сначала отдаёт разметку редактора, потом переключается', () => {
  const { actions, calls } = recordingActions();
  const routed = runFooterMenuPick('raw', actions);
  assert.deepEqual(routed, { type: 'raw' });
  assert.deepEqual(calls, [['closeMenu'], ['flushEditor'], ['toggleRaw']]);
});

test('runFooterMenuPick: неизвестное значение только закрывает меню', () => {
  const { actions, calls } = recordingActions();
  assert.equal(runFooterMenuPick('sep-view', actions), null);
  assert.deepEqual(calls, [['closeMenu']]);
});

test('saveLineIsError: ошибка — всё, кроме «сохраняется»/«сохранено» и пустой', () => {
  const labels = { saving: 'Saving…', saved: 'Saved', savedOffline: 'Saved offline' };
  assert.equal(saveLineIsError('', labels), false);
  assert.equal(saveLineIsError('Saving…', labels), false);
  assert.equal(saveLineIsError('Saved', labels), false);
  assert.equal(saveLineIsError('Saved offline', labels), false);
  assert.equal(saveLineIsError('Failed: 403', labels), true);
});

test('saveLineText: явное сообщение побеждает, дальше — состояние, потом часы сохранения', () => {
  const base = { message: '', savingNow: false, dirty: false, savedClock: 'Saved 12:00', savingLabel: 'Saving…', notSavedLabel: 'Not saved' };
  assert.equal(saveLineText({ ...base, message: 'Failed', savingNow: true, dirty: true }), 'Failed');
  assert.equal(saveLineText({ ...base, savingNow: true, dirty: true }), 'Saving…');
  assert.equal(saveLineText({ ...base, dirty: true }), 'Not saved');
  assert.equal(saveLineText(base), 'Saved 12:00');
});
