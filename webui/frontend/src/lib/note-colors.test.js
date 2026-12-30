import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTE_COLORS, getNoteColorOptions } from './note-colors.js';

test('каждая тема имеет палитру из 10 hex-цветов', () => {
  for (const [name, colors] of Object.entries(NOTE_COLORS)) {
    assert.equal(colors.length, 10, `${name} должен содержать 10 цветов`);
    for (const c of colors) {
      assert.match(c, /^#[0-9a-f]{6}$/i, `${name} цвет ${c} не валидный hex`);
    }
  }
});

test('getNoteColorOptions возвращает палитру для известной темы и старых псевдонимов', () => {
  assert.equal(getNoteColorOptions('washi'), NOTE_COLORS.washi);
  assert.equal(getNoteColorOptions('canvas'), NOTE_COLORS.canvas);
  assert.equal(getNoteColorOptions('fjord'), NOTE_COLORS.fjord);
  assert.equal(getNoteColorOptions('grove'), NOTE_COLORS.grove);
  assert.equal(getNoteColorOptions('indigo'), NOTE_COLORS.indigo);
  assert.equal(getNoteColorOptions('clay'), NOTE_COLORS.clay);
  assert.equal(getNoteColorOptions('nord'), NOTE_COLORS.fjord);
  assert.equal(getNoteColorOptions('gruvbox'), NOTE_COLORS.washi);
});

test('getNoteColorOptions возвращает washi для неизвестной темы', () => {
  assert.equal(getNoteColorOptions('unknown-theme'), NOTE_COLORS.washi);
  assert.equal(getNoteColorOptions(''), NOTE_COLORS.washi);
  assert.equal(getNoteColorOptions(null), NOTE_COLORS.washi);
  assert.equal(getNoteColorOptions(undefined), NOTE_COLORS.washi);
});

test('все темы содержат разные цвета (нет дублей в одной палитре)', () => {
  for (const [name, colors] of Object.entries(NOTE_COLORS)) {
    const unique = new Set(colors);
    assert.equal(unique.size, colors.length, `${name} содержит дубли`);
  }
});

test('washi палитра: первые 2 — серые, остальные — акценты', () => {
  const [g1, g2, ...accents] = NOTE_COLORS.washi;
  assert.match(g1.toLowerCase(), /^#(8|9|a|b)/i, 'g1 должен быть сероватый');
  assert.match(g2.toLowerCase(), /^#(8|9|a|b)/i, 'g2 должен быть сероватый');
  assert.equal(accents.length, 8);
});
