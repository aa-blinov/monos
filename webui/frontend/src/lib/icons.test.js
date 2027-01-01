import test from 'node:test';
import assert from 'node:assert/strict';
import { emojiOptions, folderIcons, iconOptions, isEmojiIcon, isNamedIcon, normalizeEmojiIcon, noteIconOptions } from './icons.js';

test('iconOptions — массив из 36 непустых строк-имён lucide иконок', () => {
  assert.ok(Array.isArray(iconOptions));
  assert.equal(iconOptions.length, 36);
  for (const name of iconOptions) {
    assert.equal(typeof name, 'string');
    assert.ok(name.length > 0);
    // lucide имена — kebab-case
    assert.match(name, /^[a-z][a-z0-9-]*$/, `${name} не похоже на lucide icon name`);
    assert.equal(isNamedIcon(name), true);
  }
  assert.equal(isNamedIcon('🚀'), false);
  assert.equal(isNamedIcon('unknown-icon'), false);
});

test('iconOptions содержит базовые иконки (folder, file-text, archive)', () => {
  assert.ok(iconOptions.includes('folder'));
  assert.ok(iconOptions.includes('file-text'));
  assert.ok(iconOptions.includes('archive'));
});

test('noteIconOptions не предлагает папки: они остаются папкам', () => {
  assert.deepEqual(folderIcons, ['folder', 'folder-open']);
  for (const icon of folderIcons) {
    assert.ok(iconOptions.includes(icon), `${icon} должен остаться в общем наборе для папок`);
    assert.ok(!noteIconOptions.includes(icon), `${icon} не должен предлагаться заметке`);
  }
  assert.equal(noteIconOptions.length, iconOptions.length - folderIcons.length);
  assert.ok(noteIconOptions.includes('file-text'));
});

test('emojiOptions — 36 валидных одиночных эмодзи', () => {
  assert.equal(emojiOptions.length, 36);
  for (const emoji of emojiOptions) {
    assert.equal(isEmojiIcon(emoji), true, `${emoji} должен определяться как эмодзи`);
    assert.equal(isNamedIcon(emoji), false);
    assert.equal(normalizeEmojiIcon(emoji), emoji);
  }
});

test('normalizeEmojiIcon и isEmojiIcon обрабатывают ZWJ, флаги, вставку текста и отклоняют обычный текст', () => {
  assert.equal(normalizeEmojiIcon('  🚀  '), '🚀');
  assert.equal(normalizeEmojiIcon('👨‍💻'), '👨‍💻');
  assert.equal(normalizeEmojiIcon('🧘‍♂️'), '🧘‍♂️');
  assert.equal(normalizeEmojiIcon('🇷🇺'), '🇷🇺');
  assert.equal(normalizeEmojiIcon('💡 Ideas'), '💡');
  assert.equal(normalizeEmojiIcon('\u0007🎯'), '🎯');
  assert.equal(normalizeEmojiIcon('abc'), null);
  assert.equal(normalizeEmojiIcon('123'), null);
  assert.equal(normalizeEmojiIcon('   '), null);
  assert.equal(normalizeEmojiIcon(null), null);

  assert.equal(isEmojiIcon('👨‍💻'), true);
  assert.equal(isEmojiIcon('🧘‍♂️'), true);
  assert.equal(isEmojiIcon('🇷🇺'), true);
  assert.equal(isEmojiIcon('folder'), false);
  assert.equal(isEmojiIcon('💡 Ideas'), false);
  assert.equal(isEmojiIcon('abc'), false);
  assert.equal(isEmojiIcon(''), false);
});
