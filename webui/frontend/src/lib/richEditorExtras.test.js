import test from 'node:test';
import assert from 'node:assert/strict';
import { ExternalLinks, InlineMath, MathBlock, MermaidBlock, NoteEmbed, WikiLinks, embedHtml, externalLinksKey, resolveEmbed, wikiLinksKey } from './richEditorExtras.js';
import { EditorState } from '@tiptap/pm/state';
import { Schema } from '@tiptap/pm/model';

// TipTap tells the nodes apart by these names, so renaming one silently breaks
// every note that already uses it.
test('узлы формул, диаграмм и вложенных заметок сохраняют свои имена', () => {
  assert.deepEqual(
    [InlineMath, MathBlock, MermaidBlock, NoteEmbed].map((node) => node.name),
    ['inlineMath', 'mathBlock', 'mermaidBlock', 'noteEmbed'],
  );
});

test('вставка рендерит полный GFM: таблицы, списки, код и форматирование', () => {
  const html = embedHtml([
    '# Heading',
    '',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    '- **bold** and *italic*',
    '',
    '```js',
    'const x = "<tag>";',
    '```',
  ].join('\n'));
  assert.match(html, /<h3>Heading<\/h3>/);
  assert.match(html, /<table>/);
  assert.match(html, /<th>a<\/th>/);
  assert.match(html, /<td>2<\/td>/);
  assert.match(html, /<ul>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<pre class="embed-code"><code class="language-js">const x = &quot;&lt;tag&gt;&quot;;<\/code><\/pre>/);
});

test('картинка во вставке разрешается от папки встроенной заметки (в Local и Cloud)', async () => {
  const html = embedHtml('![alt](_attachments/pic.png "Title")', 'notes/Folder/Note.md');
  assert.equal(
    html,
    '<p><img src="/api/attachments/raw?path=notes%2FFolder%2F_attachments%2Fpic.png" alt="alt" title="Title" loading="lazy"></p>',
  );
  const { configureVaultRuntime, createCloudRuntime } = await import('./vault/runtime.js');
  try {
    configureVaultRuntime(createCloudRuntime({ vaultId: 'v1', capabilities: ['notes.list', 'notes.read', 'notes.create', 'notes.update', 'attachments'] }));
    const cloudHtml = embedHtml('![alt](_attachments/pic.png "Title")', 'notes/Folder/Note.md');
    assert.equal(
      cloudHtml,
      '<p><img src="/api/cloud/attachments/thumb?path=notes%2FFolder%2F_attachments%2Fpic.png&amp;w=1600" alt="alt" title="Title" loading="lazy"></p>',
    );
  } finally {
    configureVaultRuntime(null);
  }
});

test('внешняя картинка допустима, а javascript: и data:text/html удаляются', () => {
  assert.match(embedHtml('![alt](https://example.com/pic.png)'), /src="https:\/\/example\.com\/pic\.png"/);
  assert.equal(embedHtml('![alt](javascript:alert(1))'), '<p>alt</p>');
  assert.equal(embedHtml('![alt](data:text/html;base64,PHNjcmlwdD4=)'), '<p>alt</p>');
});

test('сырой HTML экранируется, опасные ссылки теряют href', () => {
  assert.equal(embedHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(embedHtml('[x](javascript:alert(1))'), '<p>x</p>');
  assert.equal(
    embedHtml('[x](../Other.md "T")'),
    '<p><a href="../Other.md" title="T" target="_blank" rel="noreferrer">x</a></p>',
  );
});

test('синхронный рендер оставляет блочный embed видимым, а inline embed не разрывает абзац', () => {
  assert.equal(embedHtml('inline ![[A]] text'), '<p>inline ![[A]] text</p>');
  assert.match(embedHtml('before\n\n![[A note]]\n\nafter'), /<div class="note-embed-inline">!\[\[A note\]\]<\/div>/);
});

function embedContext(loadNote, remaining = 32) {
  return { names: [], paths: [], depth: 0, budget: { remaining }, loadNote };
}

test('self-cycle обрывается плашкой внутри успешно загруженной заметки', async () => {
  const result = await resolveEmbed('A', embedContext(async (name) => (
    name === 'A' ? { ok: true, path: 'notes/A.md', content: '![[A]]' } : { ok: false, reason: 'missing' }
  )));
  assert.equal(result.ok, true);
  assert.match(result.html, /embed-cycle/);
  assert.match(result.html, /Циклическая ссылка/);
});

test('взаимный цикл ловится по canonical path, даже если последняя ссылка — alias', async () => {
  const notes = {
    A: { ok: true, path: 'notes/A.md', content: '![[B]]' },
    B: { ok: true, path: 'notes/B.md', content: '![[Alias A]]' },
    'Alias A': { ok: true, path: 'notes/A.md', content: '![[B]]' },
  };
  const result = await resolveEmbed('A', embedContext(async (name) => notes[name] || { ok: false, reason: 'missing' }));
  assert.equal(result.ok, true);
  assert.match(result.html, /embed-cycle/);
});

test('чрезмерная вложенность обрывается на восьмом уровне', async () => {
  const loadNote = async (name) => {
    const index = Number(name.slice(1));
    return {
      ok: true,
      path: `notes/N${index}.md`,
      content: index < 9 ? `![[N${index + 1}]]` : 'end',
    };
  };
  const result = await resolveEmbed('N0', embedContext(loadNote));
  assert.equal(result.ok, true);
  assert.match(result.html, /embed-depth/);
  assert.match(result.html, /Слишком глубокая вложенность/);
});

test('общий бюджет не даёт одному корню развернуть хранилище целиком', async () => {
  const content = Array.from({ length: 33 }, (_, index) => `![[N${index + 1}]]`).join('\n\n');
  const loadNote = async (name) => (
    name === 'Root'
      ? { ok: true, path: 'notes/Root.md', content }
      : { ok: true, path: `notes/${name}.md`, content: 'leaf' }
  );
  const result = await resolveEmbed('Root', embedContext(loadNote));
  assert.equal(result.ok, true);
  assert.match(result.html, /embed-limit/);
  assert.match(result.html, /Слишком много вложенных заметок/);
});

test('в режиме чтения (editable=false) одиночный клик открывает wiki-ссылки и внешние ссылки', () => {
  const linkSchema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      paragraph: { group: 'block', content: 'inline*' },
      text: { group: 'inline' },
    },
    marks: {
      link: { attrs: { href: {} } },
    },
  });

  const activated = [];
  const wikiPlugin = WikiLinks.configure({
    resolve: async () => ({ found: true, path: 'notes/Target.md' }),
    onActivate: (payload) => activated.push(payload),
  }).config.addProseMirrorPlugins.call({
    storage: { statuses: new Map() },
    options: {
      resolve: async () => ({ found: true, path: 'notes/Target.md' }),
      onActivate: (payload) => activated.push(payload),
    },
  })[0];

  const wikiDoc = linkSchema.node('doc', null, [
    linkSchema.node('paragraph', null, [linkSchema.text('Open [[Target]] now')]),
  ]);
  const wikiState = EditorState.create({ doc: wikiDoc, plugins: [wikiPlugin] });
  const wikiPos = wikiLinksKey.getState(wikiState).links[0].from + 2;

  let prevented = 0;
  const makeEvent = (overrides = {}) => ({
    metaKey: false,
    ctrlKey: false,
    target: null,
    preventDefault() { prevented += 1; },
    ...overrides,
  });

  assert.equal(wikiPlugin.props.handleClick({ state: wikiState, editable: true }, wikiPos, makeEvent()), false);
  assert.equal(activated.length, 0);
  assert.equal(wikiPlugin.props.handleClick({ state: wikiState, editable: false }, wikiPos, makeEvent()), true);
  assert.equal(activated.length, 1);
  assert.equal(activated[0].target, 'Target');
  assert.equal(prevented, 1);

  const opened = [];
  const externalPlugin = ExternalLinks.configure({
    onOpen: (href) => opened.push(href),
  }).config.addProseMirrorPlugins.call({
    options: { onOpen: (href) => opened.push(href) },
  })[0];

  const extDoc = linkSchema.node('doc', null, [
    linkSchema.node('paragraph', null, [
      linkSchema.text('Visit https://example.org or '),
      linkSchema.text('docs', [linkSchema.mark('link', { href: 'https://example.com/docs' })]),
    ]),
  ]);
  const extState = EditorState.create({ doc: extDoc, plugins: [externalPlugin] });
  const barePos = externalLinksKey.getState(extState).urls[0].from + 2;

  assert.equal(externalPlugin.props.handleClick({ state: extState, editable: true }, barePos, makeEvent()), false);
  assert.equal(opened.length, 0);
  assert.equal(externalPlugin.props.handleClick({ state: extState, editable: false }, barePos, makeEvent()), true);
  assert.equal(opened[0], 'https://example.org');

  const anchorEvent = makeEvent({
    target: {
      closest(selector) {
        return selector === 'a[href]' ? { getAttribute: () => 'https://example.com/docs' } : null;
      },
    },
  });
  assert.equal(externalPlugin.props.handleClick({ state: extState, editable: false }, 1, anchorEvent), true);
  assert.equal(opened[1], 'https://example.com/docs');
  assert.equal(prevented, 3);
});
