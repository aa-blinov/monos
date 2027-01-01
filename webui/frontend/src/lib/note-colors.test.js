import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTE_COLORS, getNoteColorOptions } from './note-colors.js';
import { MONOS_PALETTES } from './themes.js';

function hexToLuminance(hex) {
  const num = parseInt(hex.slice(1), 16);
  const channels = [(num >> 16) & 255, (num >> 8) & 255, num & 255].map((value) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(a, b) {
  const la = hexToLuminance(a);
  const lb = hexToLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('каждая тема имеет палитру из 15 hex-цветов', () => {
  for (const [name, colors] of Object.entries(NOTE_COLORS)) {
    assert.equal(colors.length, 15, `${name} должен содержать 15 цветов`);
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

test('washi палитра: первые 2 — нейтральные, остальные 13 — акценты', () => {
  const [g1, g2, ...accents] = NOTE_COLORS.washi;
  assert.match(g1.toLowerCase(), /^#(7|8|9|a|b)/i, 'g1 должен быть нейтральным');
  assert.match(g2.toLowerCase(), /^#(7|8|9|a|b)/i, 'g2 должен быть нейтральным');
  assert.equal(accents.length, 13);
});

test('каждый цвет во всех 6 темах проходит контраст >= 3.0 на светлой и тёмной теме', () => {
  for (const [theme, colors] of Object.entries(NOTE_COLORS)) {
    const palette = MONOS_PALETTES[theme];
    assert.ok(palette, `нет базовой палитры для ${theme}`);
    for (const color of colors) {
      for (const [label, bg] of [
        ['light.bg', palette.light.bg],
        ['light.surface', palette.light.surface],
        ['dark.bg', palette.dark.bg],
        ['dark.surface', palette.dark.surface],
      ]) {
        const ratio = contrastRatio(color, bg);
        assert.ok(ratio >= 3.0, `${theme} ${color} на ${label} (${bg}) дал контраст ${ratio.toFixed(2)} < 3.0`);
      }
    }
  }
});
