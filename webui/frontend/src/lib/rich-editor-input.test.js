import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownBurstContent, insertMarkdownBurst, applyUrlPrompt, urlPromptCopy, createUrlPromptController } from './rich-editor-input.js';

function fakeEditor() {
  const calls = [];
  const chain = {
    focus: () => chain,
    setTextSelection: (range) => { calls.push(['setTextSelection', range]); return chain; },
    insertContent: (content) => { calls.push(['insertContent', content]); return chain; },
    extendMarkRange: (name) => { calls.push(['extendMarkRange', name]); return chain; },
    setLink: (attrs) => { calls.push(['setLink', attrs]); return chain; },
    setImage: (attrs) => { calls.push(['setImage', attrs]); return chain; },
    run: () => { calls.push(['run']); },
  };
  return { calls, chain: () => chain };
}

test('markdownBurstContent парсит burst с разметкой и отказывается от обычного текста', () => {
  const content = markdownBurstContent('# Title\n\nhello **world**\n');
  assert.ok(Array.isArray(content) && content.length > 0);
  assert.equal(content[0].type, 'heading');
  assert.equal(markdownBurstContent('plain words typed one by one'), null);
  assert.equal(markdownBurstContent('#'), null);
  assert.equal(markdownBurstContent(''), null);
});

test('insertMarkdownBurst заменяет ровно названный диапазон и сообщает, что обработал', () => {
  const editor = fakeEditor();
  assert.equal(insertMarkdownBurst(editor, 3, 9, '# Heading\n'), true);
  assert.deepEqual(editor.calls.map(([name]) => name), ['setTextSelection', 'insertContent', 'run']);
  assert.deepEqual(editor.calls[0][1], { from: 3, to: 9 });

  const plain = fakeEditor();
  assert.equal(insertMarkdownBurst(plain, 0, 0, 'just text'), false);
  assert.deepEqual(plain.calls, []);
});

test('applyUrlPrompt ставит ссылку через extendMarkRange, картинку — узлом', () => {
  const link = fakeEditor();
  assert.equal(applyUrlPrompt(link, 'link', 'https://example.com'), true);
  assert.deepEqual(link.calls, [
    ['extendMarkRange', 'link'],
    ['setLink', { href: 'https://example.com' }],
    ['run'],
  ]);

  const image = fakeEditor();
  assert.equal(applyUrlPrompt(image, 'image', 'https://example.com/x.png'), true);
  assert.deepEqual(image.calls, [
    ['setImage', { src: 'https://example.com/x.png', alt: '' }],
    ['run'],
  ]);
});

test('applyUrlPrompt отказывается без вида, адреса или редактора', () => {
  const editor = fakeEditor();
  assert.equal(applyUrlPrompt(editor, null, 'https://example.com'), false);
  assert.equal(applyUrlPrompt(editor, 'link', ''), false);
  assert.equal(applyUrlPrompt(null, 'link', 'https://example.com'), false);
  assert.deepEqual(editor.calls, []);
});

test('urlPromptCopy выбирает пару по виду запроса', () => {
  const texts = { insertLink: 'L', linkPrompt: 'LP', insertImage: 'I', imagePrompt: 'IP' };
  assert.deepEqual(urlPromptCopy('link', texts), { title: 'L', label: 'LP' });
  assert.deepEqual(urlPromptCopy('image', texts), { title: 'I', label: 'IP' });
});

test('контроллер URL-prompt: open ставит запрос, take отвечает и закрывает, cancel только закрывает', () => {
  const ctl = createUrlPromptController();
  assert.equal(ctl.state.pending, null);
  ctl.open('link');
  assert.deepEqual(ctl.state.pending, { kind: 'link' });
  assert.equal(ctl.take(), 'link');
  assert.equal(ctl.state.pending, null);
  assert.equal(ctl.take(), null);
  ctl.open('image');
  ctl.cancel();
  assert.equal(ctl.state.pending, null);
});

test('контроллер URL-prompt: подписка видит каждое состояние', () => {
  const ctl = createUrlPromptController();
  const seen = [];
  const unsubscribe = ctl.subscribe((state) => seen.push(state.pending?.kind ?? null));
  ctl.open('image');
  ctl.take();
  unsubscribe();
  ctl.open('link');
  assert.deepEqual(seen, [null, 'image', null]);
});

// Merged from markdown-burst.test.js
import { isMarkdownBurst } from './rich-editor-input.js';

test('одиночный символ и обычный текст не считаются разметкой', () => {
  assert.equal(isMarkdownBurst('a'), false);
  assert.equal(isMarkdownBurst(' '), false);
  assert.equal(isMarkdownBurst('обычная фраза без разметки'), false);
  assert.equal(isMarkdownBurst('snake_case_name и 5 * 3'), false);
});

test('заголовок, список, цитата и код в одной вставке распознаются', () => {
  assert.equal(isMarkdownBurst('# Heading one'), true);
  assert.equal(isMarkdownBurst('## Раздел'), true);
  assert.equal(isMarkdownBurst('- first item'), true);
  assert.equal(isMarkdownBurst('* second'), true);
  assert.equal(isMarkdownBurst('> quoted line'), true);
  assert.equal(isMarkdownBurst('```js\nconst a = 1;\n```'), true);
});

test('жирный, код и ссылка внутри строки распознаются', () => {
  assert.equal(isMarkdownBurst('это **важно** для релиза'), true);
  assert.equal(isMarkdownBurst('вызов `npm test` прошёл'), true);
  assert.equal(isMarkdownBurst('см. [сайт](https://example.com)'), true);
});

test('хэштег и дата без пробела после маркера не считаются разметкой', () => {
  assert.equal(isMarkdownBurst('#project'), false);
  assert.equal(isMarkdownBurst('2024. Отчёт'), false);
});

test('нумерованный список распознаётся только в многострочной вставке', () => {
  assert.equal(isMarkdownBurst('1. first\n2. second'), true);
  assert.equal(isMarkdownBurst('1. first'), false);
});

