import test from 'node:test';
import assert from 'node:assert/strict';
import { bootVault } from './support/vault.js';

const darkAppearance = {
  mode: 'dark',
  radius: 9,
  lineHeight: 1.8,
  colors: {
    '--bg-primary': '#123456',
    '--bg-secondary': '#234567',
    '--text-primary': '#abcdef',
    '--text-secondary': '#b1b6c3',
    '--border-subtle': '#345678',
    '--blue': '#89b4fa',
    '--code-keyword': '#cba6f7',
  },
};

// config.js reads NOTES_ROOT once, so this file owns one vault for its whole run.
const vault = await bootVault({
  files: {
    'Doc.md': '# Doc\n\n```js\nconst x = 1;\n```\n',
    'Book/A.md': '# A',
    'Book/B.md': '# B',
  },
});
test.after(async () => vault.stop());

test('print note использует Appearance интерфейса для палитры, радиуса и интерлиньяжа', async () => {
  const response = await vault.get('/api/print/note', {
    query: { path: 'notes/Doc.md', appearance: JSON.stringify(darkAppearance) },
  });
  assert.equal(response.status, 200);
  assert.match(response.text, /color-scheme: dark/);
  assert.match(response.text, /--print-bg: #123456/);
  assert.match(response.text, /--print-surface: #234567/);
  assert.match(response.text, /--print-text: #abcdef/);
  assert.match(response.text, /--print-radius: 9px/);
  assert.match(response.text, /--print-leading: 1\.8/);
  assert.match(response.text, /--print-code-keyword: #cba6f7/);
  assert.match(response.text, /background: var\(--print-bg\)/);
  assert.match(response.text, /line-height: var\(--print-leading\)/);
});

test('print tree принимает тот же Appearance, что и одна заметка', async () => {
  const response = await vault.get('/api/print/tree', {
    query: { path: 'Book', appearance: JSON.stringify(darkAppearance) },
  });
  assert.equal(response.status, 200);
  assert.match(response.text, /--print-bg: #123456/);
  assert.match(response.text, /2 notes/);
});

test('старый клиент без Appearance получает светлую тему Бумага (washi)', async () => {
  const response = await vault.get('/api/print/note', { query: { path: 'notes/Doc.md' } });
  assert.equal(response.status, 200);
  assert.match(response.text, /color-scheme: light/);
  assert.match(response.text, /--print-bg: #fbf8f1/);
  assert.match(response.text, /--print-radius: 6px/);
  assert.match(response.text, /--print-leading: 1\.625/);
});

test('небезопасный Appearance получает 400 и не попадает в CSS', async () => {
  const response = await vault.get('/api/print/note', {
    query: {
      path: 'notes/Doc.md',
      appearance: JSON.stringify({ mode: 'dark', colors: { '--bg-primary': 'red; } body { display:none' } }),
    },
  });
  assert.equal(response.status, 400);
  assert.equal(response.data.code, 'invalid_print_appearance');
  assert.doesNotMatch(response.text, /display:none/);
});

test('битый JSON Appearance не превращается в 500', async () => {
  const response = await vault.get('/api/print/note', {
    query: { path: 'notes/Doc.md', appearance: '{broken' },
  });
  assert.equal(response.status, 400);
  assert.equal(response.data.code, 'invalid_print_appearance');
});

test('print note объявляет язык интерфейса из Appearance, а чужой язык отклоняет', async () => {
  const ru = await vault.get('/api/print/note', {
    query: { path: 'notes/Doc.md', appearance: JSON.stringify({ locale: 'ru' }) },
  });
  assert.equal(ru.status, 200);
  assert.match(ru.text, /<html lang="ru">/);

  const bad = await vault.get('/api/print/note', {
    query: { path: 'notes/Doc.md', appearance: JSON.stringify({ locale: 'fr' }) },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.code, 'invalid_print_appearance');
});

test('PDF проверяет Appearance до сообщения о десктопном рендерере', async () => {
  const response = await vault.post('/api/print/pdf', {
    body: { scope: 'note', path: 'notes/Doc.md', appearance: { mode: 'sideways' } },
  });
  assert.equal(response.status, 400);
  assert.equal(response.data.code, 'invalid_print_appearance');
});
