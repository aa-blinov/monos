import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTheme, detectDarkMode, normalizeNotePath, themeColorFor } from './app-shell.js';
import { themes } from './themes.js';

test('normalizeNotePath убирает лидирующий notes/ и ведущий слэш', () => {
  assert.equal(normalizeNotePath('notes/Foo/Bar.md'), 'Foo/Bar.md');
  assert.equal(normalizeNotePath('Foo/Bar.md'), 'Foo/Bar.md');
  assert.equal(normalizeNotePath('/Foo.md'), 'Foo.md');
  // пустая строка возвращается как есть (реальный API не проверяет на null)
  assert.equal(normalizeNotePath(''), '');
});

test('detectDarkMode возвращает true для dark и false для light', () => {
  // node:test без window/matchMedia, проверяем только явные режимы
  assert.equal(detectDarkMode('light'), false);
  assert.equal(detectDarkMode('dark'), true);
});

test('themeColorFor и applyTheme синхронизируют meta[name="theme-color"] с палитрой и переводят старые имена', () => {
  assert.equal(themeColorFor('washi', true), themes.washi.dark['--bg-primary']);
  assert.equal(themeColorFor('fjord', false), themes.fjord.light['--bg-primary']);
  assert.equal(themeColorFor('nord', false), themes.fjord.light['--bg-primary']);
  assert.equal(themeColorFor('unknown', true), themes.washi.dark['--bg-primary']);

  let content = '';
  const doc = {
    documentElement: { dataset: {} },
    querySelector: (selector) => (selector === 'meta[name="theme-color"]'
      ? { setAttribute: (_name, value) => { content = value; } }
      : null),
  };
  applyTheme('nord', false, doc);
  assert.equal(doc.documentElement.dataset.theme, 'fjord');
  assert.equal(doc.documentElement.dataset.mode, 'light');
  assert.equal(content, themes.fjord.light['--bg-primary']);
});
