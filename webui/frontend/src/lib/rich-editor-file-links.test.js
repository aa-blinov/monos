import test from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { collectLocalFileLinks, localFileLinkAt, LocalFileLinks } from './rich-editor-file-links.js';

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

// Merged from file-paths.test.js
import { findLocalPaths, looksLikeLocalPath, localPathFromHref } from './rich-editor-file-links.js';

const pathsOf = (text) => findLocalPaths(text).map((found) => found.path);

test('абсолютный путь в тексте находится целиком', () => {
  const text = 'Отчёт лежит тут /Users/me/Documents/report.pdf — посмотри';
  const [found] = findLocalPaths(text);
  assert.equal(found.path, '/Users/me/Documents/report.pdf');
  assert.equal(text.slice(found.from, found.to), '/Users/me/Documents/report.pdf');
});

test('точка и запятая в конце фразы в путь не попадают', () => {
  assert.deepEqual(pathsOf('Смотри /Users/me/report.pdf, страница 4.'), ['/Users/me/report.pdf']);
  assert.deepEqual(pathsOf('(/Users/me/folder)'), ['/Users/me/folder']);
  assert.deepEqual(pathsOf('«/Users/me/folder»'), ['/Users/me/folder']);
});

test('путь с домашней папкой и windows-путь тоже находятся', () => {
  assert.deepEqual(pathsOf('файлы в ~/Documents/Trip'), ['~/Documents/Trip']);
  assert.deepEqual(pathsOf('файлы в C:\\Files\\a.docx и всё'), ['C:\\Files\\a.docx']);
});

test('file:// — тоже путь', () => {
  assert.deepEqual(pathsOf('ссылка file:///Users/me/a%20b.pdf тут'), ['file:///Users/me/a%20b.pdf']);
});

test('адреса, даты и дроби путями не считаются', () => {
  assert.deepEqual(pathsOf('см. https://example.com/docs/page'), []);
  assert.deepEqual(pathsOf('дата 2026/10/14 в тексте'), []);
  assert.deepEqual(pathsOf('и/или, 5/8, http://a.b/c'), []);
  assert.deepEqual(pathsOf('сеть //example.com/share'), []);
});

test('несколько путей в одной строке', () => {
  assert.deepEqual(pathsOf('из /Users/me/a.txt в /Users/me/b.txt'), ['/Users/me/a.txt', '/Users/me/b.txt']);
});

test('одиночная косая черта — не путь', () => {
  assert.deepEqual(pathsOf('цена / качество'), []);
  assert.deepEqual(pathsOf('/'), []);
});

test('в обычном тексте пробел обрывает путь, а в коде — нет', () => {
  assert.deepEqual(pathsOf('/Users/me/My Notes/a.txt'), ['/Users/me/My']);
  assert.equal(looksLikeLocalPath('/Users/me/My Notes/a.txt'), false);
  assert.equal(looksLikeLocalPath('/Users/me/My Notes/a.txt', { allowSpaces: true }), true);
});

test('looksLikeLocalPath: что похоже на путь в инлайн-коде', () => {
  assert.equal(looksLikeLocalPath('~/Documents'), true);
  assert.equal(looksLikeLocalPath('/tmp'), true);
  assert.equal(looksLikeLocalPath('C:\\Files'), true);
  assert.equal(looksLikeLocalPath('file:///a/b'), true);
  assert.equal(looksLikeLocalPath(''), false);
  assert.equal(looksLikeLocalPath('просто текст'), false);
  assert.equal(looksLikeLocalPath('https://example.com'), false);
});

test('localPathFromHref: относительная ссылка — путь, адрес — нет', () => {
  assert.equal(localPathFromHref('_attachments/Trip.mp4'), '_attachments/Trip.mp4');
  assert.equal(localPathFromHref('a%20b.pdf'), 'a b.pdf');
  assert.equal(localPathFromHref('https://example.com'), null);
  assert.equal(localPathFromHref('#anchor'), null);
  assert.equal(localPathFromHref('mailto:me@example.com'), null);
  assert.equal(localPathFromHref(''), null);
});

test('в режиме чтения (editable=false) одиночный клик открывает локальную ссылку на файл', () => {
  const opened = [];
  const storage = { links: [] };
  const plugin = LocalFileLinks.config.addProseMirrorPlugins.call({
    storage,
    options: {
      resolve: (pathValue) => `notes/Work/${pathValue}`,
      onOpen: (resolved, meta) => opened.push({ resolved, meta }),
    },
  })[0];

  const doc = paragraphWith(t('Файл '), t('Trip.mp4', [link('_attachments/Trip.mp4')]));
  const state = EditorState.create({ doc, plugins: [plugin] });
  const linkPos = storage.links[0].from + 1;

  let prevented = 0;
  const event = {
    metaKey: false,
    ctrlKey: false,
    preventDefault() { prevented += 1; },
  };

  assert.equal(plugin.props.handleClick({ state, editable: true }, linkPos, event), false);
  assert.equal(opened.length, 0);
  assert.equal(plugin.props.handleClick({ state, editable: false }, linkPos, event), true);
  assert.deepEqual(opened, [{ resolved: 'notes/Work/_attachments/Trip.mp4', meta: { kind: 'link' } }]);
  assert.equal(prevented, 1);
});

