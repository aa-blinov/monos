import test from 'node:test';
import assert from 'node:assert/strict';
import { keywordsFor, searchText } from './palette-keywords.js';

test('у каждой команды палитры есть слова для поиска', () => {
  const ids = ['quickOpen', 'continueWork', 'newNote', 'openSettings', 'toggleSidebar',
    'openTags', 'openProperties', 'openMap', 'openFavorites', 'openAttachments', 'openTemplates',
    'openSavedSearches', 'openTrash', 'toggleTheme', 'cycleTheme', 'shortcuts', 'openHelp'];
  for (const id of ids) assert.ok(keywordsFor(id).length > 0, `нет слов для ${id}`);
});

test('неизвестная команда — пустые слова, а не выдуманное название', () => {
  assert.equal(keywordsFor('nope'), '');
});

test('«граф» находит карту, хотя этого слова нет в подписи', () => {
  const item = { label: 'Карта', detail: 'Связи заметок', keywords: keywordsFor('openMap') };
  assert.ok(searchText(item).includes('граф'));
  const без = { label: 'Карта', detail: 'Связи заметок', keywords: '' };
  assert.ok(!searchText(без).includes('graph'));
});

test('поиск смотрит и на латинские слова', () => {
  const item = { label: 'Корзина', detail: '', keywords: keywordsFor('openTrash') };
  assert.ok(searchText(item).includes('deleted'));
});
