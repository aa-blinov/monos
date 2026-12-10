/**
 * The editor used to build the whole note's markdown on every keystroke.
 *
 * Measured: ~4.2 ms per character on a 18k-character note, and the cost grew
 * with note size. The markdown is now assembled once after a short pause, so
 * every place that reads the note *outside* the editor must flush it first —
 * otherwise the last keystrokes live in the editor but never reach the file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '..');
const rich = readFileSync(join(SRC, 'components', 'RichEditor.svelte'), 'utf8');
const editor = readFileSync(join(SRC, 'components', 'Editor.svelte'), 'utf8');
// The debounce and echo suppression moved to the content-sync module with the lifecycle extraction.
const contentSync = readFileSync(join(SRC, 'lib', 'rich-editor-content.js'), 'utf8');

test('разметка собирается не на каждое нажатие, а после паузы', () => {
  assert.match(contentSync, /MARKDOWN_FLUSH_DELAY/);
  assert.match(contentSync, /setTimeout\([\s\S]{0,120}flush\(\)/);
  assert.doesNotMatch(
    rich,
    /onUpdate: \(\{ editor: ed \}\) => \{\s*if \(!editable\) return;\s*onUpdate\(editorMarkdown\(ed\)\)/,
    'сериализация вернулась в обработчик обновления — ввод снова станет зависить от размера заметки',
  );
});

test('flushMarkdown отдаёт накопленное досрочно и сбрасывает таймер', () => {
  assert.match(rich, /export function flushMarkdown\(\)/);
  assert.match(contentSync, /function flush\(\) \{[\s\S]{0,200}clearTimeout\(timer\)/);
  assert.match(contentSync, /dirty = false/);
});

test('редактор сбрасывает разметку перед сохранением', () => {
  // The guarded writer moved to lib/editor-save-writer.js; the flush still runs before its
  // dirty check, and the editor's saveContent delegates to it with flushEditorMarkdown wired.
  const writer = readFileSync(join(SRC, 'lib', 'editor-save-writer.js'), 'utf8');
  assert.match(writer, /flushEditor\(\);[\s\S]{0,120}hasUnsavedChanges\(\)/,
    'без сброса Ctrl+S в первые 250 мс после нажатия записал бы старый текст');
  assert.match(editor, /async function saveContent\(options\) \{\s*return saveWriter\.saveContent\(options\);/);
  assert.match(editor, /flushEditor: flushEditorMarkdown/);
});

test('редактор сбрасывает разметку перед уходом из заметки', () => {
  const sw = editor.slice(editor.indexOf('async function savePendingLoadedFile'));
  assert.match(sw.slice(0, 400), /flushEditorMarkdown\(\)/);
});

test('редактор сбрасывает разметку при выгрузке', () => {
  const od = editor.slice(editor.indexOf('onDestroy('));
  assert.match(od.slice(0, 200), /flushEditorMarkdown\(\)/);
});

test('переключение в сырой режим показывает свежий текст', () => {
  // Режим переключается из меню «ещё», которое тут же закрывается; сбор разметки идёт первым.
  // The flush-before-toggle order moved to runFooterMenuPick (lib/editor-footer-menu.js) with the
  // footer-menu extraction; the editor still wires flushEditorMarkdown/chooseRawMode as its actions.
  const footerMenu = readFileSync(join(SRC, 'lib', 'editor-footer-menu.js'), 'utf8');
  assert.match(footerMenu, /case 'raw': actions\.flushEditor\(\); actions\.toggleRaw\(\);/);
  assert.match(editor, /flushEditor: flushEditorMarkdown/);
  assert.match(editor, /toggleRaw: \(\) => chooseRawMode\(!rawMode\)/);
});

test('окно до автосохранения не удлинилось', () => {
  // Пауза на сбор разметки складывается с задержкой автосохранения: если не
  // вычесть её, правка перестаёт попадать в файл на 250 мс позже прежнего.
  // The delay moved to the save-lifecycle module with the autosave extraction.
  const saveLifecycle = readFileSync(join(SRC, 'lib', 'editor-save-lifecycle.js'), 'utf8');
  const delay = /export const AUTOSAVE_DELAY = (\d+);/.exec(saveLifecycle);
  assert.ok(delay, 'не найдена задержка автосохранения');
  const pause = /const MARKDOWN_FLUSH_DELAY = (\d+);/.exec(contentSync);
  assert.ok(pause, 'не найдена задержка сборки разметки');
  assert.equal(
    Number(delay[1]) + Number(pause[1]),
    1500,
    `окно от последнего нажатия до записи выросло до ${Number(delay[1]) + Number(pause[1])} мс вместо прежних 1500`,
  );
});

test('собственная разметка не применяется обратно в документ', () => {
  // Раньше на каждое нажатие документ пересобирался из markdown, который мы
  // же только что отдали. Это лишняя полная пересборка на каждое нажатие.
  // The echo check itself is shouldApplyExternal in the content-sync module now; the component
  // still consults it before applying external content.
  assert.match(contentSync, /nextContent === lastEmittedMarkdown/);
  assert.match(rich, /shouldApplyExternal\(/);
});
