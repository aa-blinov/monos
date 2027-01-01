// The native menu bar of the Monos Cloud desktop app.
// Labels live here in both languages because the packaged wrapper ships no built frontend strings.

const APP_NAME = 'Monos';

const LABELS = {
  en: {
    about: 'About Monos',
    settings: 'Settings…',
    quickCapture: 'Quick Capture',
    services: 'Services',
    hide: 'Hide Monos',
    hideOthers: 'Hide Others',
    showAll: 'Show All',
    quit: 'Quit',
    note: 'Note',
    newNote: 'New Note',
    openNote: 'Open Note…',
    recent: 'Open Recent',
    save: 'Save',
    print: 'Print…',
    closeNote: 'Close Note',
    closeWindow: 'Close Window',
    edit: 'Edit',
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    pasteAndMatchStyle: 'Paste and Match Style',
    delete: 'Delete',
    selectAll: 'Select All',
    format: 'Format',
    bold: 'Bold',
    italic: 'Italic',
    strikethrough: 'Strikethrough',
    inlineCode: 'Inline Code',
    heading1: 'Heading 1',
    heading2: 'Heading 2',
    bulletList: 'Bullet List',
    numberedList: 'Numbered List',
    checklist: 'Checklist',
    find: 'Find…',
    view: 'View',
    toggleSidebar: 'Toggle Sidebar',
    outline: 'Outline',
    focus: 'Focus Mode',
    palette: 'Command Palette',
    actualSize: 'Actual Size',
    zoomIn: 'Zoom In',
    zoomOut: 'Zoom Out',
    fullScreen: 'Full Screen',
    window: 'Window',
    minimize: 'Minimize',
    zoom: 'Zoom',
    front: 'Bring All to Front',
    helpMenu: 'Help',
    help: 'Monos Help',
    shortcuts: 'Keyboard Shortcuts',
  },
  ru: {
    about: 'О Monos',
    settings: 'Настройки…',
    quickCapture: 'Быстрая заметка',
    services: 'Службы',
    hide: 'Скрыть Monos',
    hideOthers: 'Скрыть остальные',
    showAll: 'Показать все',
    quit: 'Завершить',
    note: 'Заметка',
    newNote: 'Новая заметка',
    openNote: 'Открыть заметку…',
    recent: 'Недавние заметки',
    save: 'Сохранить',
    print: 'Печать…',
    closeNote: 'Закрыть заметку',
    closeWindow: 'Закрыть окно',
    edit: 'Правка',
    undo: 'Отменить',
    redo: 'Повторить',
    cut: 'Вырезать',
    copy: 'Копировать',
    paste: 'Вставить',
    pasteAndMatchStyle: 'Вставить по образцу',
    delete: 'Удалить',
    selectAll: 'Выделить всё',
    format: 'Формат',
    bold: 'Жирный',
    italic: 'Курсив',
    strikethrough: 'Зачёркнутый',
    inlineCode: 'Код в строке',
    heading1: 'Заголовок 1',
    heading2: 'Заголовок 2',
    bulletList: 'Маркированный список',
    numberedList: 'Нумерованный список',
    checklist: 'Список задач',
    find: 'Найти…',
    view: 'Вид',
    toggleSidebar: 'Боковая панель',
    outline: 'Структура',
    focus: 'Режим фокуса',
    palette: 'Палитра команд',
    actualSize: 'Реальный размер',
    zoomIn: 'Увеличить',
    zoomOut: 'Уменьшить',
    fullScreen: 'Полный экран',
    window: 'Окно',
    minimize: 'Свернуть',
    zoom: 'Развернуть',
    front: 'Передвинуть всё на передний план',
    helpMenu: 'Справка',
    help: 'Справка Monos',
    shortcuts: 'Горячие клавиши',
  },
};

function menuLabels(locale) {
  return LABELS[locale] || LABELS.en;
}

function buildMenuTemplate(locale, send, state = {}) {
  const t = menuLabels(locale);
  const hasNote = state.hasNote === true;
  const canFormat = hasNote && state.editable !== false;
  const recent = Array.isArray(state.recent) ? state.recent : [];
  return [
    {
      label: APP_NAME,
      submenu: [
        { role: 'about', label: t.about },
        { type: 'separator' },
        { label: t.settings, accelerator: 'Cmd+,', click: () => send('settings') },
        { label: t.quickCapture, click: () => send('quick-capture') },
        { type: 'separator' },
        { role: 'services', label: t.services },
        { type: 'separator' },
        { role: 'hide', label: t.hide },
        { role: 'hideOthers', label: t.hideOthers },
        { role: 'unhide', label: t.showAll },
        { type: 'separator' },
        { role: 'quit', label: t.quit },
      ],
    },
    {
      label: t.note,
      submenu: [
        { label: t.newNote, accelerator: 'Cmd+N', click: () => send('new-note') },
        { label: t.openNote, accelerator: 'Cmd+O', click: () => send('open-note') },
        {
          label: t.recent,
          enabled: recent.length > 0,
          submenu: recent.map((note) => ({
            label: note.label,
            click: () => send('open-recent', { id: note.id, path: note.path, name: note.name }),
          })),
        },
        { type: 'separator' },
        { label: hasNote ? t.closeNote : t.closeWindow, accelerator: 'Cmd+W', click: () => send(hasNote ? 'close-note' : 'close-window') },
        { type: 'separator' },
        { label: t.save, accelerator: 'Cmd+S', enabled: hasNote, click: () => send('save') },
        { label: t.print, accelerator: 'Cmd+P', enabled: hasNote, click: () => send('print') },
      ],
    },
    {
      label: t.edit,
      submenu: [
        { role: 'undo', label: t.undo },
        { role: 'redo', label: t.redo },
        { type: 'separator' },
        { role: 'cut', label: t.cut },
        { role: 'copy', label: t.copy },
        { role: 'paste', label: t.paste },
        { role: 'pasteAndMatchStyle', label: t.pasteAndMatchStyle },
        { label: t.delete, click: () => send('delete-selection') },
        { label: t.selectAll, click: () => send('select-all') },
        { type: 'separator' },
        { label: t.find, enabled: hasNote, click: () => send('find') },
      ],
    },
    {
      label: t.format,
      submenu: [
        { label: t.bold, enabled: canFormat, click: () => send('format-bold') },
        { label: t.italic, enabled: canFormat, click: () => send('format-italic') },
        { label: t.strikethrough, enabled: canFormat, click: () => send('format-strikethrough') },
        { label: t.inlineCode, enabled: canFormat, click: () => send('format-code') },
        { type: 'separator' },
        { label: t.heading1, enabled: canFormat, click: () => send('format-heading-1') },
        { label: t.heading2, enabled: canFormat, click: () => send('format-heading-2') },
        { type: 'separator' },
        { label: t.bulletList, enabled: canFormat, click: () => send('format-bullet-list') },
        { label: t.numberedList, enabled: canFormat, click: () => send('format-numbered-list') },
        { label: t.checklist, enabled: canFormat, click: () => send('format-task-list') },
      ],
    },
    {
      label: t.view,
      submenu: [
        { label: t.toggleSidebar, type: 'checkbox', checked: state.sidebar === true, click: () => send('toggle-sidebar') },
        { label: t.outline, type: 'checkbox', checked: state.outline === true, enabled: hasNote, click: () => send('outline') },
        { label: t.focus, type: 'checkbox', checked: state.focus === true, enabled: hasNote, click: () => send('focus') },
        { type: 'separator' },
        { label: t.palette, accelerator: 'Cmd+K', click: () => send('palette') },
        { type: 'separator' },
        { role: 'resetZoom', label: t.actualSize },
        { role: 'zoomIn', label: t.zoomIn },
        { role: 'zoomOut', label: t.zoomOut },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t.fullScreen, accelerator: 'Cmd+Ctrl+F' },
      ],
    },
    {
      label: t.window,
      submenu: [
        { role: 'minimize', label: t.minimize },
        { role: 'zoom', label: t.zoom },
        { type: 'separator' },
        { role: 'front', label: t.front },
      ],
    },
    {
      role: 'help',
      label: t.helpMenu,
      submenu: [
        { label: t.help, accelerator: 'Cmd+/', click: () => send('help') },
        { label: t.shortcuts, click: () => send('shortcuts') },
      ],
    },
  ];
}

function buildDockTemplate(locale, send, state = {}) {
  const t = menuLabels(locale);
  const recent = Array.isArray(state.recent) ? state.recent : [];
  return [
    { label: t.newNote, click: () => send('new-note') },
    {
      label: t.recent,
      enabled: recent.length > 0,
      submenu: recent.map((note) => ({
        label: note.label,
        click: () => send('open-recent', { id: note.id, path: note.path, name: note.name }),
      })),
    },
    { type: 'separator' },
    { label: t.hide, click: () => send('hide-app') },
    { label: t.showAll, click: () => send('show-app') },
  ];
}

function buildContextMenuTemplate(locale, send) {
  const t = menuLabels(locale);
  return [
    { role: 'cut', label: t.cut },
    { role: 'copy', label: t.copy },
    { role: 'paste', label: t.paste },
    { label: t.delete, click: () => send('delete-selection') },
    { label: t.selectAll, click: () => send('select-all') },
  ];
}

module.exports = { APP_NAME, LABELS, menuLabels, buildMenuTemplate, buildDockTemplate, buildContextMenuTemplate };
