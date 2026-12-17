import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SEARCH_CLEAR_CLASS, SEARCH_ICON_CLASS, SEARCH_INPUT_CLASS } from './search-field.js';

test('поиск выглядит как на доске: фон, рамка, высота, отступ под лупу', () => {
  for (const part of ['bg-[var(--bg-secondary)]', 'border-[var(--border-subtle)]', 'pl-10', 'text-sm', 'focus:border-[var(--text-primary)]']) {
    assert.ok(SEARCH_INPUT_CLASS.includes(part), part);
  }
  assert.match(SEARCH_ICON_CLASS, /left-3/);
  assert.match(SEARCH_CLEAR_CLASS, /h-8 w-8/);
});

test('поля поиска в приложении — одно и то же поле кита, а не свои копии', () => {
  const read = (name) => fs.readFileSync(new URL(`../components/${name}.svelte`, import.meta.url), 'utf-8');
  for (const name of ['HelpView', 'PropertiesView', 'TemplateManager', 'TagPanel', 'Header', 'CommandPalette', 'TerminalPanel']) {
    assert.match(read(name), /<SearchField\b/, name);
    assert.match(read(name), /from '@monos\/ui'/, `${name}: SearchField приходит из кита`);
    assert.doesNotMatch(read(name), /from '\.\/SearchField\.svelte'/, `${name}: своей обёртки поля нет`);
  }
  // Телефонная высота кнопок внутри поля живёт в app.css по классу monos-search-field.
  const css = fs.readFileSync(new URL('../app.css', import.meta.url), 'utf-8');
  assert.match(css, /\.monos-search-field button\s*\{\s*min-height:\s*2\.75rem/);
});
