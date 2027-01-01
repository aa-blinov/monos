import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFooterMenuItems, pickFooterMenuAction, runFooterMenuPick, saveLineIsError, saveLineText } from './editor-footer-menu.js';

const ICONS = Object.fromEntries(
  ['Pin', 'Star', 'SlidersHorizontal', 'Palette', 'Lock', 'Share2', 'History', 'Download', 'FileText', 'Columns2', 'Copy', 'FolderOpen', 'Link2', 'TerminalSquare', 'AgentIcon', 'Focus', 'Trash2']
    .map((name) => [name, name]),
);

const TEXT = {
  pinUnpin: 'Unpin', pinDo: 'Pin',
  favoriteRemove: 'Remove favorite', favoriteAdd: 'Favorite',
  noteColor: 'Color', lockMenu: 'Lock', history: 'History',
  exportLabel: 'Export', richMode: 'Rich', rawMode: 'Raw', splitMode: 'Split view',
  copyFilePath: 'Copy path', showFileInFinder: 'Reveal',
  localNavigation: 'Links', focusOff: 'Focus off', focusOn: 'Focus on',
  moveToTrash: 'Trash',
};

function build(overrides = {}) {
  return buildFooterMenuItems({
    text: TEXT,
    propertiesTitle: 'Fields',
    terminalLabel: 'Terminal',
    askAgentLabel: 'Ask agent',
    icons: ICONS,
    pinned: false,
    favorite: false,
    locked: false,
    inConflict: false,
    hasPath: true,
    rawMode: false,
    focusMode: false,
    phone: false,
    canReveal: true,
    relatedCount: 0,
    hasTerminal: false,
    agentCommand: 'claude',
    ...overrides,
  });
}

const values = (items) => items.map((item) => item.value);
const byValue = (items, value) => items.find((item) => item.value === value);

test('полный десктопный набор: группы разделителями в прежнем порядке', () => {
  const items = build({ relatedCount: 2, hasTerminal: true });
  assert.deepEqual(values(items), [
    'pin', 'favorite', 'sep-state',
    'fields', 'color', 'lock', 'sep-note',
    'history', 'export', 'raw', 'copy-path', 'reveal-file', 'related', 'terminal', 'agent', 'sep-file',
    'focus', 'sep-view',
    'trash',
  ]);
  assert.equal(byValue(items, 'trash').danger, true);
  assert.equal(byValue(items, 'agent').iconProps.agent, 'claude');
  assert.equal(byValue(items, 'fields').label, 'Fields');
});

test('подписи и заливка иконок зависят от состояния', () => {
  const items = build({ pinned: true, favorite: true, rawMode: true, focusMode: true });
  assert.equal(byValue(items, 'pin').label, 'Unpin');
  assert.equal(byValue(items, 'pin').iconProps.fill, 'currentColor');
  assert.equal(byValue(items, 'pin').class, 'sm:hidden');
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

test('запертая заметка: нет избранного и агента, терминал остаётся', () => {
  const items = build({ locked: true, hasTerminal: true });
  assert.equal(byValue(items, 'favorite'), undefined);
  assert.equal(byValue(items, 'agent'), undefined);
  assert.ok(byValue(items, 'terminal'));
});

test('телефон: нет copy-path и reveal, остальное на месте', () => {
  const items = build({ phone: true, hasTerminal: true });
  assert.equal(byValue(items, 'copy-path'), undefined);
  assert.equal(byValue(items, 'reveal-file'), undefined);
  assert.ok(byValue(items, 'pin'));
  assert.ok(byValue(items, 'history'));
});

test('без reveal оболочки пункт «Показать файл» не появляется', () => {
  const items = build({ canReveal: false });
  assert.equal(byValue(items, 'reveal-file'), undefined);
  assert.ok(byValue(items, 'copy-path'));
});

test('конфликт прячет историю; без файла — историю, пути, агента и reveal', () => {
  assert.equal(byValue(build({ inConflict: true }), 'history'), undefined);

  const noPath = build({ hasPath: false, hasTerminal: true });
  for (const value of ['history', 'copy-path', 'reveal-file', 'agent']) {
    assert.equal(byValue(noPath, value), undefined, value);
  }
  assert.ok(byValue(noPath, 'export'));
});

test('cloudMode: pin доступен на десктопе, share сверху, нет дублей fields/related, split работает', () => {
  const items = build({ cloudMode: true, hasPath: true, splitMode: false, relatedCount: 3 });
  assert.equal(byValue(items, 'pin').class, '');
  assert.equal(values(items).indexOf('share'), 2);
  assert.equal(byValue(items, 'fields'), undefined);
  assert.equal(byValue(items, 'related'), undefined);
  assert.equal(byValue(items, 'split').label, 'Split view');
  assert.equal(byValue(items, 'split').icon, 'Columns2');
  assert.equal(byValue(items, 'split').testid, 'toggle-split-mode');

  const active = build({ cloudMode: true, hasPath: true, splitMode: true });
  assert.equal(byValue(active, 'split').label, 'Rich');

  assert.equal(byValue(build({ cloudMode: false, hasPath: true }), 'split'), undefined);
  assert.equal(byValue(build({ cloudMode: true, hasPath: true, inConflict: true }), 'split'), undefined);
  assert.equal(byValue(build({ cloudMode: true, hasPath: true, locked: true }), 'split'), undefined);

  const calls = [];
  const routed = runFooterMenuPick('split', {
    closeMenu: () => calls.push('closeMenu'),
    flushEditor: () => calls.push('flushEditor'),
    toggleSplit: () => calls.push('toggleSplit'),
  });
  assert.deepEqual(routed, { type: 'split' });
  assert.deepEqual(calls, ['closeMenu', 'flushEditor', 'toggleSplit']);
});

test('cloudMode использует copyNotePath вместо copyFilePath при наличии строки', () => {
  const items = buildFooterMenuItems({
    text: { ...TEXT, copyNotePath: 'Copy note path' },
    propertiesTitle: 'Fields',
    terminalLabel: 'Terminal',
    askAgentLabel: 'Ask agent',
    icons: ICONS,
    hasPath: true,
    cloudMode: true,
  });
  assert.equal(byValue(items, 'copy-path').label, 'Copy note path');
});

test('без оболочки нет терминала и агента; без связей нет related', () => {
  const items = build({ hasTerminal: false, relatedCount: 0 });
  assert.equal(byValue(items, 'terminal'), undefined);
  assert.equal(byValue(items, 'agent'), undefined);
  assert.equal(byValue(items, 'related'), undefined);
  assert.ok(byValue(build({ relatedCount: 1 }), 'related'));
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
      toggleTerminal: record('toggleTerminal'),
      askAgent: record('askAgent'),
      anchorPanel: record('anchorPanel'),
      togglePanel: record('togglePanel'),
      toggleFocus: record('toggleFocus'),
      flushEditor: record('flushEditor'),
      toggleRaw: record('toggleRaw'),
      showHistory: record('showHistory'),
      copyPath: record('copyPath'),
      revealFile: record('revealFile'),
      trash: record('trash'),
    },
  };
}

test('pickFooterMenuAction маршрутизирует каждое значение меню; неизвестное — nowhere', () => {
  assert.deepEqual(pickFooterMenuAction('pin'), { type: 'pin' });
  assert.deepEqual(pickFooterMenuAction('lock'), { type: 'panel', panel: 'lock', anchor: 'lock' });
  assert.deepEqual(pickFooterMenuAction('fields'), { type: 'panel', panel: 'properties', anchor: 'properties' });
  assert.deepEqual(pickFooterMenuAction('export'), { type: 'panel', panel: 'export', anchor: 'export' });
  assert.deepEqual(pickFooterMenuAction('related'), { type: 'panel', panel: 'related' });
  assert.deepEqual(pickFooterMenuAction('sep-state'), null);
  assert.deepEqual(pickFooterMenuAction('nope'), null);
  assert.deepEqual(pickFooterMenuAction(''), null);
});

test('runFooterMenuPick сначала закрывает меню, затем выполняет действие', () => {
  const { actions, calls } = recordingActions();
  runFooterMenuPick('pin', actions);
  assert.deepEqual(calls, [['closeMenu'], ['togglePinned']]);

  calls.length = 0;
  runFooterMenuPick('agent', actions);
  assert.deepEqual(calls, [['closeMenu'], ['askAgent']]);

  calls.length = 0;
  runFooterMenuPick('trash', actions);
  assert.deepEqual(calls, [['closeMenu'], ['trash']]);
});

test('runFooterMenuPick: якорная панель якорь ставится до открытия, обычная — без якоря', () => {
  const { actions, calls } = recordingActions();
  runFooterMenuPick('export', actions);
  assert.deepEqual(calls, [['closeMenu'], ['anchorPanel', 'export'], ['togglePanel', 'export']]);

  calls.length = 0;
  runFooterMenuPick('color', actions);
  assert.deepEqual(calls, [['closeMenu'], ['anchorPanel', 'color'], ['togglePanel', 'color']]);

  calls.length = 0;
  runFooterMenuPick('related', actions);
  assert.deepEqual(calls, [['closeMenu'], ['togglePanel', 'related']]);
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
