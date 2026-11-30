import test from 'node:test';
import assert from 'node:assert/strict';
import { keywordsFor, searchText } from './palette-keywords.js';

test('у каждой команды палитры есть слова для поиска', () => {
  const ids = ['quickOpen', 'continueWork', 'newNote', 'openSettings', 'syncNow', 'toggleSidebar',
    'openTags', 'openProperties', 'openMap', 'openFavorites', 'openAttachments', 'openTemplates',
    'openSavedSearches', 'openTrash', 'toggleTheme', 'cycleTheme', 'shortcuts', 'openTerminal',
    'launchAgent', 'revealFolder', 'openHelp'];
  for (const id of ids) assert.ok(keywordsFor(id).length > 0, `нет слов для ${id}`);
});

test('неизвестная команда — пустые слова, а не выдуманное название', () => {
  assert.equal(keywordsFor('nope'), '');
});

test('«коммит» находит синхронизацию, хотя этого слова нет в подписи', () => {
  const item = { label: 'Синхронизировать', detail: 'Отправить изменения и получить новые', keywords: keywordsFor('syncNow') };
  assert.ok(searchText(item).includes('коммит'));
  const без = { label: 'Синхронизировать', detail: 'Отправить изменения', keywords: '' };
  assert.ok(!searchText(без).includes('commit'));
});

test('поиск смотрит и на латинские слова', () => {
  const item = { label: 'Терминал', detail: '', keywords: keywordsFor('openTerminal') };
  assert.ok(searchText(item).includes('shell'));
});
