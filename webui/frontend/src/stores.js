import { writable } from 'svelte/store';
import { persisted, syncedWithStorage } from './lib/stores/persisted.js';
import { clampOutlineWidth } from './lib/outline.js';
import { DEFAULT_FONT, currentFontName } from './lib/fonts.js';
import { DEFAULT_THEME, normalizeThemeName } from './lib/themes.js';
export { tabsToSpaces } from './lib/tabs.js';

const THEME_MODES = ['system', 'light', 'dark'];

function isThemeMode(value) {
  return typeof value === 'string' && THEME_MODES.includes(value);
}

function initialThemeMode() {
  const saved = localStorage.getItem('themeMode');
  if (isThemeMode(saved)) return saved;
  const legacyDarkMode = localStorage.getItem('darkMode');
  if (legacyDarkMode === 'true') return 'dark';
  if (legacyDarkMode === 'false') return 'light';
  return 'system';
}

export const activeTheme = persisted('theme', DEFAULT_THEME, { deserialize: normalizeThemeName });
export const themeMode = writable(initialThemeMode());
export const fontFamily = persisted('fontFamily', DEFAULT_FONT, {
  server: true,
  deserialize: currentFontName,
  migrate: (saved, read) => {
    if (!saved) return DEFAULT_FONT;
    const normalized = currentFontName(saved);
    if (read('fontFamilyDefaultGolos') !== 'true' && normalized === 'IBM Plex Sans') return DEFAULT_FONT;
    return normalized;
  },
});
fontFamily.subscribe(() => {
  localStorage.setItem('fontFamilyDefaultGolos', 'true');
});
export const fontSize = persisted('fontSize', 'medium', { server: true });
export const lineHeight = persisted('lineHeight', 'normal', { server: true });
export const editorFontSize = persisted('editorFontSize', 'md', { server: true });
export const noteView = persisted('noteView', 'board', { server: true });
// «Только текст»: the choice is a setting, not a moment in one note — the next note opens the same way, and a person
// writing prose should not press the switch again at every chapter.
// A boolean kept on the server comes back as text, and the text "false" is truthy: the same two functions the colour
// grouping needs, for the same reason.
export const quietMode = persisted('quietMode', false, {
  server: true,
  serialize: (v) => String(v),
  deserialize: (s) => s === 'true',
});
// The native menu asks the open note to change its view: focus mode and the structure column.
export const editorViewCommand = writable(null);
// What the window shows right now: the native menu draws its checkmarks from this and greys out
// the items that need an open note.
export const menuState = writable({ hasNote: false, editable: true, outline: false, focus: false, sidebar: false, terminal: false, notePath: '', noteTitle: '', recent: [], printAppearance: null });

/** Report a part of the window's state to the menu. */
export function updateMenuState(patch) {
  menuState.update((state) => ({ ...state, ...patch }));
}
export const boardColumns = persisted('boardColumns', '3', { server: true });
// Show navigable folder tiles at the root and inside folders on the board.
export const boardBrowseFolders = persisted('boardBrowseFolders', true, {
  server: true,
  serialize: (v) => String(Boolean(v)),
  deserialize: (s) => s !== 'false',
});
// Two ways to read the same board: by colour, or by folder. One at a time, so a card never belongs to two headings.
export const boardGroupByFolder = persisted('boardGroupByFolder', false, {
  server: true,
  serialize: (v) => String(v),
  deserialize: (s) => s === 'true',
});
export const boardGroupByColor = persisted('boardGroupByColor', false, {
  server: true,
  serialize: (v) => String(v),
  deserialize: (s) => s === 'true',
});
// Оглавление на десктопе свёрнуто в узкую полоску; на телефоне не используется.
export const outlineHidden = persisted('outlineHidden', false, {
  server: true,
  serialize: (v) => String(v),
  deserialize: (s) => s === 'true',
});
// The Attachments page remembers how it was sorted and which type it showed.
export const attachmentsSort = persisted('attachmentsSort', 'new', { server: true, validate: (v) => ['new', 'size', 'name', 'notes'].includes(v) });
export const attachmentsKind = persisted('attachmentsKind', 'all', { server: true, validate: (v) => ['all', 'image', 'pdf', 'video', 'audio', 'file'].includes(v) });

// «Закреплённые» в боковой панели можно свернуть до одной строки; выбор помнится.
export const pinnedCollapsed = persisted('pinnedCollapsed', false, {
  serialize: (v) => String(v),
  deserialize: (s) => s === 'true',
});

// Ширина колонки «Структура» на десктопе: тянется за левый край, помнится между запусками.
export const outlineWidth = persisted('outlineWidth', clampOutlineWidth(), {
  server: true,
  deserialize: clampOutlineWidth,
});

// The default column is Snug (about 74 characters a line). Medium was about a hundred, and a hundred is not a measure
// to read prose in: two of six readers of a review asked for the narrow column of «Только текст» everywhere.
// People who never chose keep the default that moves with the app; a saved choice from the menu is kept as it is.
export const contentWidth = persisted('contentWidth', 'snug', {
  server: true,
  migrate: (saved, read) => {
    if (!saved) return 'snug';
    if (read('contentWidthDefaultSnug') !== 'true' && (saved === 'medium' || saved === 'wide')) return 'snug';
    return saved;
  },
});
contentWidth.subscribe(() => {
  localStorage.setItem('contentWidthDefaultSnug', 'true');
});

export const searchQuery = writable('');
export const searchResults = writable([]);
export const searchHasMore = writable(false);
export const searchTotal = writable(0);
export const searchLoadingMore = writable(false);
export const searchError = writable('');
export const isSearching = writable(false);
export const editorState = writable({ path: null, dirty: false, saving: false });
export const editorAction = writable(null);
// Id шаблона, из которого менеджер просит создать заметку: модалка создания откроется на нём.
export const templateRequest = writable(null);
// A Settings section to bring into view when Settings opens ('sync', 'storage'), set by whoever sent the person there.
export const settingsSection = writable('');
export const noteSaveSignal = writable(null);
// Raised whenever a note's properties change, so the sidebar can show the Properties table once the first one exists.
export const propertiesChanged = writable(0);
// The note just created: its editor puts the caret in the body once the note has loaded.
export const focusNoteBody = writable(null);

themeMode.subscribe(value => {
  const mode = isThemeMode(value) ? value : 'system';
  localStorage.setItem('themeMode', mode);
  if (mode === 'system') localStorage.removeItem('darkMode');
  else localStorage.setItem('darkMode', mode === 'dark' ? 'true' : 'false');
});

// Окно настроек живёт отдельно: смена темы в нём должна менять тему и в окне с заметками.
syncedWithStorage('themeMode', themeMode, () => {
  const saved = localStorage.getItem('themeMode');
  return isThemeMode(saved) ? saved : 'system';
});
