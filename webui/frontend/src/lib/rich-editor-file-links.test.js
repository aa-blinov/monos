import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { collectLocalFileLinks, localFileLinkAt } from './rich-editor-file-links.js';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    codeBlock: { group: 'block', content: 'text*', code: true, marks: '' },
    image: { group: 'inline', inline: true, atom: true },
    text: { group: 'inline' },
  },
  marks: { code: { code: true }, bold: {}, link: { attrs: { href: {} } } },
});

const p = (...parts) => schema.node('paragraph', null, parts);
const t = (text, marks = []) => schema.text(text, marks.map((mark) => (typeof mark === 'string' ? schema.mark(mark) : mark)));
const link = (href) => schema.mark('link', { href });

const paragraphWith = (...texts) => schema.node('doc', null, [p(...texts)]);

test('путь в обычном тексте размечен целиком и не задевает соседние слова', () => {
  const doc = paragraphWith(t('Отчёт в /Users/me/report.pdf лежит'));
  const [found] = collectLocalFileLinks(doc);
  assert.equal(found.path, '/Users/me/report.pdf');
  assert.equal(found.kind, 'text');
  assert.equal(doc.textBetween(found.from, found.to), '/Users/me/report.pdf');
});

test('ссылка на файл заметок — тоже путь, и берётся вся ссылка', () => {
  const doc = paragraphWith(t('файл', []), t(' Trip.mp4 ', [link('_attachments/Trip.mp4')]));
  const [found] = collectLocalFileLinks(doc);
  assert.equal(found.path, '_attachments/Trip.mp4');
  assert.equal(found.kind, 'link');
  assert.equal(doc.textBetween(found.from, found.to), ' Trip.mp4 ');
});

test('адрес в ссылке путём не считается', () => {
  const doc = paragraphWith(t('сайт', []), t(' example.com ', [link('https://example.com')]));
  assert.deepEqual(collectLocalFileLinks(doc), []);
});

test('путь в инлайн-коде не режется пробелами', () => {
  const doc = paragraphWith(t('/Users/me/My Notes/a.txt', ['code']));
  const [found] = collectLocalFileLinks(doc);
  assert.equal(found.path, '/Users/me/My Notes/a.txt');
  assert.equal(found.kind, 'code');
});

test('код, который не похож на путь, не подсвечивается', () => {
  assert.deepEqual(collectLocalFileLinks(paragraphWith(t('npm run dev', ['code']))), []);
});

test('блок кода путём не становится', () => {
  const doc = schema.node('doc', null, [schema.node('codeBlock', null, [t('/Users/me/a.txt')])]);
  assert.deepEqual(collectLocalFileLinks(doc), []);
});

test('несколько путей в абзаце, и localFileLinkAt находит нужный по позиции', () => {
  const doc = paragraphWith(t('из /Users/me/a.txt в /Users/me/b.txt'));
  const links = collectLocalFileLinks(doc);
  assert.deepEqual(links.map((linkItem) => linkItem.path), ['/Users/me/a.txt', '/Users/me/b.txt']);
  const second = links[1];
  assert.equal(localFileLinkAt(links, second.from + 1).path, '/Users/me/b.txt');
  assert.equal(localFileLinkAt(links, 0), null);
});
