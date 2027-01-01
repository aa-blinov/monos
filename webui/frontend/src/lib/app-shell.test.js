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
  let nativeCall = null;
  const doc = {
    documentElement: { dataset: {} },
    defaultView: {
      MonosAndroid: {
        setSystemBars: (bg, dark) => { nativeCall = { bg, dark }; },
      },
    },
    querySelector: (selector) => (selector === 'meta[name="theme-color"]'
      ? { setAttribute: (_name, value) => { content = value; } }
      : null),
  };
  applyTheme('nord', false, doc);
  assert.equal(doc.documentElement.dataset.theme, 'fjord');
  assert.equal(doc.documentElement.dataset.mode, 'light');
  assert.equal(content, themes.fjord.light['--bg-primary']);
  assert.deepEqual(nativeCall, { bg: themes.fjord.light['--bg-primary'], dark: false });
});

// Merged from service-worker.test.js
import { shouldRegisterServiceWorker, hasBootSplash, dismissBootSplash } from './app-shell.js';

const installable = { production: true, secureContext: true, protocol: 'https:', supported: true };

test('сервис-воркер регистрируется только в сборке, по HTTPS и в браузере, который его умеет', () => {
  assert.equal(shouldRegisterServiceWorker(installable), true);
  assert.equal(shouldRegisterServiceWorker({ ...installable, production: false }), false);
  assert.equal(shouldRegisterServiceWorker({ ...installable, protocol: 'http:' }), false);
  assert.equal(shouldRegisterServiceWorker({ ...installable, secureContext: false }), false);
  assert.equal(shouldRegisterServiceWorker({ ...installable, supported: false }), false);
});

test('на этом компьютере и по адресу сети по HTTP воркер не регистрируется', () => {
  assert.equal(shouldRegisterServiceWorker({ production: true, secureContext: true, protocol: 'http:', supported: true }), false);
});

test('hasBootSplash и dismissBootSplash безопасно работают при наличии и отсутствии #boot-splash', () => {
  assert.equal(hasBootSplash(null), false);
  assert.doesNotThrow(() => dismissBootSplash(null));

  let node = { removed: false, remove() { this.removed = true; node = null; } };
  const doc = { getElementById: (id) => (id === 'boot-splash' ? node : null) };
  assert.equal(hasBootSplash(doc), true);
  dismissBootSplash(doc);
  assert.equal(hasBootSplash(doc), false);
  assert.doesNotThrow(() => dismissBootSplash(doc));
});

