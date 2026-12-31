const test = require('node:test');
const assert = require('node:assert/strict');
const { menuLabels, buildMenuTemplate, buildDockTemplate, buildContextMenuTemplate } = require('./menu.cjs');

test('the menu speaks the interface language', () => {
  assert.equal(menuLabels('ru').newNote, 'Новая заметка');
  assert.equal(menuLabels('en').newNote, 'New Note');
  assert.equal(menuLabels('de'), menuLabels('en'));
});

test('the menu is the one a desktop app is expected to have', () => {
  const template = buildMenuTemplate('ru', () => {});
  assert.deepEqual(template.map((menu) => menu.label), [
    'Monos', 'Заметка', 'Правка', 'Формат', 'Вид', 'Окно', 'Справка',
  ]);
});

test('the format menu asks the editor to format the text', () => {
  const sent = [];
  const template = buildMenuTemplate('ru', (command) => sent.push(command), { hasNote: true });
  const format = template.find((menu) => menu.label === 'Формат');
  for (const item of format.submenu.filter((entry) => entry.label)) item.click();
  assert.deepEqual(sent, [
    'format-bold', 'format-italic', 'format-strikethrough', 'format-code',
    'format-heading-1', 'format-heading-2', 'format-bullet-list', 'format-numbered-list', 'format-task-list',
  ]);
  const withoutNote = buildMenuTemplate('ru', () => {}, { hasNote: false });
  assert.equal(withoutNote.find((menu) => menu.label === 'Формат').submenu.find((entry) => entry.label === 'Жирный').enabled, false);
  const locked = buildMenuTemplate('ru', () => {}, { hasNote: true, editable: false });
  assert.equal(locked.find((menu) => menu.label === 'Формат').submenu.find((entry) => entry.label === 'Жирный').enabled, false);
});

test('every accelerated item hands its work to the page', () => {
  const sent = [];
  const template = buildMenuTemplate('en', (command) => sent.push(command));
  const accelerated = template
    .flatMap((menu) => menu.submenu)
    .filter((item) => item.accelerator && item.click);
  for (const item of accelerated) item.click();
  assert.deepEqual(sent, ['settings', 'new-note', 'open-note', 'close-window', 'save', 'print', 'palette', 'help']);
});

test('the labels of the menu do not end with a full stop', () => {
  for (const language of ['en', 'ru']) {
    for (const [name, label] of Object.entries(menuLabels(language))) {
      assert.ok(!label.endsWith('.'), `${name}: ${label}`);
    }
  }
});

test('the items of a menu do not repeat their labels', () => {
  for (const language of ['en', 'ru']) {
    for (const menu of buildMenuTemplate(language, () => {})) {
      const labels = menu.submenu.filter((item) => item.label).map((item) => item.label);
      assert.equal(new Set(labels).size, labels.length, `${language}: ${menu.label}`);
    }
  }
});

test('the view menu shows Cloud-only items and window state', () => {
  const template = buildMenuTemplate('en', () => {}, {
    hasNote: true, outline: true, focus: false, sidebar: true,
  });
  const view = template.find((menu) => menu.label === 'View');
  const item = (label) => view.submenu.find((entry) => entry.label === label);
  assert.equal(item('Toggle Sidebar').checked, true);
  assert.equal(item('Outline').checked, true);
  assert.equal(item('Focus Mode').checked, false);
  assert.equal(item('Terminal'), undefined);
});

test('the note menu keeps Cloud-only order without Reveal in Finder', () => {
  const template = buildMenuTemplate('en', () => {}, { hasNote: true });
  const note = template.find((menu) => menu.label === 'Note');
  assert.deepEqual(
    note.submenu.filter((item) => item.label).map((item) => item.label),
    ['New Note', 'Open Note…', 'Open Recent', 'Close Note', 'Save', 'Print…'],
  );
  const windowMenu = template.find((menu) => menu.label === 'Window');
  assert.deepEqual(
    windowMenu.submenu.filter((item) => item.label).map((item) => item.label),
    ['Minimize', 'Zoom', 'Bring All to Front'],
  );
});

test('⌘W closes the note, and the window when there is no note', () => {
  const sent = [];
  const withNote = buildMenuTemplate('ru', (command) => sent.push(command), { hasNote: true });
  withNote.find((menu) => menu.label === 'Заметка').submenu.find((entry) => entry.label === 'Закрыть заметку').click();
  const withoutNote = buildMenuTemplate('ru', (command) => sent.push(command), { hasNote: false });
  withoutNote.find((menu) => menu.label === 'Заметка').submenu.find((entry) => entry.label === 'Закрыть окно').click();
  assert.deepEqual(sent, ['close-note', 'close-window']);
});

test('the recent notes submenu carries note id', () => {
  const sent = [];
  const template = buildMenuTemplate('en', (command, payload) => sent.push([command, payload]), {
    recent: [{ id: 'uuid-1', path: 'notes/A.md', name: 'Alpha', label: 'Alpha' }],
  });
  const recent = template.find((menu) => menu.label === 'Note').submenu.find((entry) => entry.label === 'Open Recent');
  assert.equal(recent.enabled, true);
  recent.submenu[0].click();
  assert.deepEqual(sent, [['open-recent', { id: 'uuid-1', path: 'notes/A.md', name: 'Alpha' }]]);
});

test('the dock menu and context menu work cleanly', () => {
  const sent = [];
  const dock = buildDockTemplate('ru', (command, payload) => sent.push([command, payload]), {
    recent: [{ id: 'uuid-1', path: 'notes/A.md', name: 'Alpha', label: 'Alpha' }],
  });
  dock[0].click();
  dock.find((item) => item.label === 'Недавние заметки').submenu[0].click();
  assert.deepEqual(sent, [['new-note', undefined], ['open-recent', { id: 'uuid-1', path: 'notes/A.md', name: 'Alpha' }]]);

  const ctxSent = [];
  const ctx = buildContextMenuTemplate('en', (command) => ctxSent.push(command));
  assert.deepEqual(ctx.map((item) => item.label), ['Cut', 'Copy', 'Paste', 'Delete', 'Select All']);
  ctx[3].click();
  ctx[4].click();
  assert.deepEqual(ctxSent, ['delete-selection', 'select-all']);
});
