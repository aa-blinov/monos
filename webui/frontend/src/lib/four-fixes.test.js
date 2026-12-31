import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeObsidianEmbeds, markdownToEditorContent } from './markdown-editor-content.js';
import { formatAttachmentSize } from './attachments.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '..');
const CLOUD_VAULT = join(SRC, '..', '..', '..', 'cloud', 'api', 'src', 'vault');
const read = (...parts) => readFileSync(join(...parts), 'utf8');

const printSource = read(CLOUD_VAULT, 'print.js');
const notesSource = read(CLOUD_VAULT, 'routes-notes.js');
const attachmentsSource = read(CLOUD_VAULT, 'routes-attachments.js');

test('Cloud печать содержит стили подсветки и санитизацию HTML', () => {
  assert.match(printSource, /renderPrintableNote/);
  assert.match(printSource, /escapeHtml/);
});

test('вставка картинки превращается в узел изображения', () => {
  const nodes = normalizeObsidianEmbeds('![[diagram.png]]');
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].type, 'image');
  assert.equal(nodes[0].attrs.src, '_attachments/diagram.png');
  assert.equal(nodes[0].attrs.alt, 'diagram');
});

test('несколько вставок в одном абзаце разбираются все', () => {
  const nodes = normalizeObsidianEmbeds('![[a.png]]![[b.png]]![[c.png]]');
  assert.equal(nodes.filter((n) => n.type === 'image').length, 3);
});

test('текст между вставками не пропадает', () => {
  const nodes = normalizeObsidianEmbeds('![[a.png]] и ещё ![[b.png]] в конце');
  assert.deepEqual(nodes.map((n) => n.type), ['image', 'text', 'image', 'text']);
  assert.equal(nodes[1].text, ' и ещё ');
  assert.equal(nodes[3].text, ' в конце');
});

test('вставка внутри предложения сохраняет окружающий текст', () => {
  const nodes = normalizeObsidianEmbeds('Смотри ![[diagram.png]] тут');
  assert.deepEqual(nodes.map((n) => n.type), ['text', 'image', 'text']);
  assert.equal(nodes[0].text, 'Смотри ');
  assert.equal(nodes[2].text, ' тут');
});

test('имя файла с пробелами не разваливается', () => {
  const nodes = normalizeObsidianEmbeds('![[Pasted image 20260116142058.png]]');
  assert.equal(nodes[0].attrs.src, '_attachments/Pasted image 20260116142058.png');
  assert.equal(nodes[0].attrs.alt, 'Pasted image 20260116142058');
});

test('вложенный путь сохраняется', () => {
  assert.equal(normalizeObsidianEmbeds('![[sub/pic.png]]')[0].attrs.src, '_attachments/sub/pic.png');
});

test('wiki-ссылка на заметку не превращается в картинку', () => {
  const nodes = normalizeObsidianEmbeds('![[Заметка]]');
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].type, 'noteEmbed');
  assert.equal(nodes[0].attrs.name, 'Заметка');
  assert.equal(normalizeObsidianEmbeds('обычный текст'), null);
});

test('картинка и вставка заметки разбираются в одном проходе', () => {
  const nodes = normalizeObsidianEmbeds('![[a.png]] и ![[Заметка]]');
  assert.deepEqual(nodes.map((n) => n.type), ['image', 'text', 'noteEmbed']);
});

test('вставка доходит до документа целиком', () => {
  const doc = markdownToEditorContent('![[image-2.png]]');
  assert.equal(doc.content[0].content[0].type, 'image');
  assert.equal(doc.content[0].content[0].attrs.src, '_attachments/image-2.png');
});

test('Cloud API содержит маршруты resolve-link и orphans', () => {
  assert.match(notesSource, /\/notes\/resolve-link/);
  assert.match(attachmentsSource, /\/attachments\/orphans/);
});

test('пикер показывает пометку дубля', () => {
  const picker = read(SRC, 'components', 'WikiSuggestionsMenu.svelte');
  assert.match(picker, /#if suggestion\.duplicate/);
  assert.match(picker, /duplicateNameShort/);
});

test('вложения вынесены на свою страницу с форматированием размера', () => {
  const view = read(SRC, 'components', 'AttachmentsView.svelte');
  assert.match(view, /formatAttachmentSize\(item\.size, \$locale\)/);
  assert.match(view, /item\.usedBy/);
});

test('форматтер размера не врёт на границах', () => {
  assert.equal(formatAttachmentSize(0), '0 B');
  assert.equal(formatAttachmentSize(999), '999 B');
  assert.equal(formatAttachmentSize(1024), '1 KB');
  assert.equal(formatAttachmentSize(1536), '1.5 KB');
  assert.equal(formatAttachmentSize(5 * 1024 * 1024), '5 MB');
  assert.equal(formatAttachmentSize(NaN), '—');
});

test('загрузка списка идёт на /api/cloud/attachments/orphans', () => {
  assert.match(read(SRC, 'lib', 'attachments.js'), /\/api\/cloud\/attachments\/orphans/);
  assert.match(read(SRC, 'lib', 'attachments.js'), /export async function fetchOrphanAttachments/);
});
