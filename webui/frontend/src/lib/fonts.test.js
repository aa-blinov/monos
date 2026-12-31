import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FONT,
  UI_FONT_FAMILY,
  currentFontName,
  fontOptions,
  fontSizeOptions,
  lineHeightOptions,
  contentWidthOptions,
  editorFontSizeOptions,
} from './fonts.js';

test('fontOptions содержит известные семейства с категориями', () => {
  assert.ok(Array.isArray(fontOptions));
  assert.ok(fontOptions.length >= 4);
  for (const opt of fontOptions) {
    assert.ok(opt.name);
    assert.ok(opt.family);
    assert.ok(['mono', 'sans', 'serif', 'display', 'system'].includes(opt.category), `unexpected category ${opt.category}`);
  }
  assert.equal(DEFAULT_FONT, 'Golos Text');
  assert.match(UI_FONT_FAMILY, /'Manrope'/);
  assert.ok(fontOptions.some((o) => o.name === 'Golos Text'));
  assert.ok(fontOptions.some((o) => o.name === 'Manrope'));
  assert.ok(fontOptions.some((o) => o.name === 'JetBrains Mono'));
  assert.ok(fontOptions.some((o) => o.name === 'IBM Plex Sans'));
  assert.ok(fontOptions.some((o) => o.name === 'Source Serif 4'));
  assert.ok(fontOptions.some((o) => o.name === 'System'));
  assert.ok(!fontOptions.some((o) => o.name.startsWith('Medeo')));
});

test('currentFontName переводит старые и удалённые имена на встроенные шрифты', () => {
  assert.equal(currentFontName('Medeo Mono'), 'JetBrains Mono');
  assert.equal(currentFontName('Fira Code'), 'JetBrains Mono');
  assert.equal(currentFontName('Medeo Sans'), 'Golos Text');
  assert.equal(currentFontName('Inter'), 'Golos Text');
  assert.equal(currentFontName('Roboto'), 'Golos Text');
  assert.equal(currentFontName('Medeo Pixel'), 'Source Serif 4');
  assert.equal(currentFontName('Georgia'), 'Source Serif 4');
  assert.equal(currentFontName('JetBrains Mono'), 'JetBrains Mono');
  assert.equal(currentFontName('Source Serif 4'), 'Source Serif 4');
  assert.equal(currentFontName('IBM Plex Sans'), 'IBM Plex Sans');
});

test('fontSizeOptions покрывает small/medium/large', () => {
  const values = fontSizeOptions.map((o) => o.value);
  assert.ok(values.includes('small'));
  assert.ok(values.includes('medium'));
  assert.ok(values.includes('large'));
});

test('lineHeightOptions покрывает compact/cozy/normal/spaced/relaxed', () => {
  const values = lineHeightOptions.map((o) => o.value);
  assert.ok(values.length >= 5);
  assert.ok(values.includes('compact'));
  assert.ok(values.includes('cozy'));
  assert.ok(values.includes('normal'));
  assert.ok(values.includes('spaced'));
  assert.ok(values.includes('relaxed'));
});

test('contentWidthOptions включает medium/wide', () => {
  const values = contentWidthOptions.map((o) => o.value);
  assert.ok(values.includes('medium'));
  assert.ok(values.includes('wide'));
});

test('editorFontSizeOptions покрывает xs/sm/md/lg', () => {
  const values = editorFontSizeOptions.map((o) => o.value);
  assert.ok(values.includes('xs'));
  assert.ok(values.includes('sm'));
  assert.ok(values.includes('md'));
  assert.ok(values.includes('lg'));
});

test('fontOptions: есть системный шрифт, и он находится по имени', () => {
  const system = fontOptions.find((o) => o.name === 'System');
  assert.ok(system);
  assert.match(system.family, /^system-ui/);
});

test('applyTypographyVars: UI и заголовки остаются Manrope, тело заметки следует выбору', async () => {
  const { applyTypographyVars } = await import('./app-shell.js');
  const props = {};
  globalThis.document = { documentElement: { style: { setProperty: (key, value) => { props[key] = value; } } } };
  const base = { lineHeight: 'normal', contentWidth: 'wide', editorFontSize: 'md', fontSize: 'medium', lineHeightOptions: [], contentWidthOptions: [], editorFontSizeOptions: [], fontSizeOptions: [], fontOptions };

  applyTypographyVars({ ...base, fontFamily: 'Golos Text' });
  assert.equal(props['--ui-font'], UI_FONT_FAMILY);
  assert.equal(props['--font-heading'], UI_FONT_FAMILY);
  assert.equal(props['--font-note-heading'], UI_FONT_FAMILY);
  assert.match(props['--font-family'], /^'Golos Text'/);

  applyTypographyVars({ ...base, fontFamily: 'Source Serif 4' });
  assert.equal(props['--ui-font'], UI_FONT_FAMILY);
  assert.equal(props['--font-heading'], UI_FONT_FAMILY);
  assert.match(props['--font-note-heading'], /^'Source Serif 4'/);
  assert.match(props['--font-family'], /^'Source Serif 4'/);

  applyTypographyVars({ ...base, fontFamily: 'System' });
  assert.match(props['--font-family'], /^system-ui/);

  // Неизвестное имя не должно совпадать по подстроке со стеком System.
  applyTypographyVars({ ...base, fontFamily: 'Roboto' });
  assert.equal(props['--font-family'], 'Roboto');
  assert.equal(props['--font-note-heading'], UI_FONT_FAMILY);
  delete globalThis.document;
});
