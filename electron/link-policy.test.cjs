const test = require('node:test');
const assert = require('node:assert/strict');

const { linkDecision, isOwnPage } = require('./link-policy.cjs');

const origin = 'http://127.0.0.1:64746';

test('своя страница открывается в своём окне', () => {
  assert.deepEqual(linkDecision(`${origin}/print?path=notes/A.md`, origin), { allow: true, external: null });
});

test('чужая страница уходит в браузер, а не в окно приложения', () => {
  assert.deepEqual(linkDecision('https://github.com/login/device', origin), {
    allow: false,
    external: 'https://github.com/login/device',
  });
});

test('даже тот же адрес на другом порту — чужая страница', () => {
  assert.deepEqual(linkDecision('http://127.0.0.1:5173/settings', origin), {
    allow: false,
    external: 'http://127.0.0.1:5173/settings',
  });
});

test('ссылка на почту открывает почтовое приложение', () => {
  assert.deepEqual(linkDecision('mailto:person@example.com', origin), {
    allow: false,
    external: 'mailto:person@example.com',
  });
});

test('программа из заметки не запускается и не открывается', () => {
  for (const targetUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<b>x</b>']) {
    assert.deepEqual(linkDecision(targetUrl, origin), { allow: false, external: null });
  }
});

test('адрес, который нельзя разобрать, не открывается вовсе', () => {
  assert.deepEqual(linkDecision('not a url', origin), { allow: false, external: null });
});

test('без своего адреса приложение не считает своей ни одну страницу', () => {
  assert.deepEqual(linkDecision(`${origin}/settings`, ''), {
    allow: false,
    external: `${origin}/settings`,
  });
});

test('своя ли страница: только свой адрес', () => {
  assert.equal(isOwnPage(`${origin}/notes`, origin), true);
  assert.equal(isOwnPage('https://github.com', origin), false);
  assert.equal(isOwnPage('not a url', origin), false);
});
