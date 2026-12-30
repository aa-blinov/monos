import test from 'node:test';
// The palette is the kit's own (@monos/ui/themes); lib/themes.js only projects
// it onto Monos's variable names. These tests pin that projection and the AA
// guarantees the app relies on: `--text-secondary` (body text) clears 4.5:1 on
// every working surface including a note card with the 13% `--note-tint`, and
// `--text-tertiary` (the kit's ink-faint, used for the metadata whisper) clears
// 4.5:1 on the surfaces the kit itself guarantees — page and card.
// On a tinted card the kit's ink-faint is not walked to AA (catppuccin light
// falls to ~4.1:1 there); the colours stay the kit's originals by decision.
import assert from 'node:assert/strict';
import { themes, contrastRatio, nextThemeName, themeNames } from './themes.js';
import { themes as kitThemes } from '@monos/ui/themes';
import fs from 'node:fs';

// Monos themes.js is a projection of the kit palette, not a second copy: every
// role must equal the kit value it maps to, the same mapping app.css draws.
test('палитра Monos повторяет палитру кита роль в роль', () => {
  const ROLES = {
    '--bg-primary': 'bg',
    '--bg-secondary': 'surface',
    '--bg-tertiary': 'surface2',
    '--text-primary': 'ink',
    '--text-secondary': 'inkSoft',
    '--text-tertiary': 'inkFaint',
    '--text-muted': 'inkMuted',
    '--border-subtle': 'line',
    '--red': 'danger',
    '--green': 'success',
    '--yellow': 'warning',
    '--orange': 'warning',
    '--blue': 'accent',
    '--purple': 'accent',
    '--aqua': 'success',
  };
  assert.deepEqual(Object.keys(themes).sort(), Object.keys(kitThemes).sort());
  for (const [name, theme] of Object.entries(themes)) {
    assert.equal(theme.name, kitThemes[name].name, `${name}: имя темы`);
    for (const mode of ['light', 'dark']) {
      for (const [monoKey, kitKey] of Object.entries(ROLES)) {
        assert.equal(theme[mode][monoKey], kitThemes[name][mode][kitKey], `${name}.${mode} ${monoKey}`);
      }
    }
  }
});

// Защита: все темы содержат одинаковый набор ключей
test('все темы содержат одинаковый набор CSS-переменных', () => {
  const REQUIRED_KEYS = [
    '--bg-primary', '--bg-secondary', '--bg-tertiary',
    '--text-primary', '--text-secondary', '--text-tertiary', '--text-muted',
    '--border-subtle',
    '--green', '--yellow', '--orange', '--red', '--blue',
    '--purple', '--aqua',
  ];
  for (const [name, theme] of Object.entries(themes)) {
    for (const mode of ['light', 'dark']) {
      for (const key of REQUIRED_KEYS) {
        assert.ok(
          typeof theme[mode][key] === 'string' && theme[mode][key].startsWith('#'),
          `${name}.${mode} должен содержать ${key}, нет: ${theme[mode][key]}`
        );
      }
    }
  }
});

// Метаданные (9-10px) лежат на карточке, поверх которой наложен 13% цвет
// заметки (--note-tint). --text-secondary там меряем и требуем AA;
// --text-tertiary — ink-faint кита, и его контракт — бумага, слой и surface2.
const NOTE_TINT = 0.13;
const ACCENTS = ['--red', '--orange', '--yellow', '--green', '--aqua', '--blue', '--purple'];

const hexToRgb = (hex) => {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const channel = (c) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (fg, bg) => {
  const L1 = luminance(hexToRgb(fg));
  const L2 = luminance(hexToRgb(bg));
  const [hi, lo] = L1 > L2 ? [L1, L2] : [L2, L1];
  return (hi + 0.05) / (lo + 0.05);
};
const tintOver = (accent, bg, alpha) => {
  const A = hexToRgb(accent);
  const B = hexToRgb(bg);
  return '#' + [0, 1, 2]
    .map((i) => Math.round(A[i] * alpha + B[i] * (1 - alpha)).toString(16).padStart(2, '0'))
    .join('');
};

test('--text-tertiary проходит AA 4.5:1 на бумаге и слое во всех 12 парах', () => {
  for (const [name, theme] of Object.entries(themes)) {
    for (const mode of ['light', 'dark']) {
      for (const bgKey of ['--bg-primary', '--bg-secondary']) {
        const ratio = contrast(theme[mode]['--text-tertiary'], theme[mode][bgKey]);
        assert.ok(
          ratio >= 4.5,
          `${name}.${mode}: --text-tertiary даёт ${ratio.toFixed(2)}:1 на ${bgKey} (нужно 4.5:1)`
        );
      }
    }
  }
});

test('--text-secondary проходит AA на всех рабочих поверхностях', () => {
  // Every surface where secondary text is actually used: the two paper
  // layers, plus a note card carrying each accent's 13% tint.
  const SURFACES = (vars) => [
    vars['--bg-primary'],
    vars['--bg-secondary'],
    ...ACCENTS.map((key) => tintOver(vars[key], vars['--bg-primary'], NOTE_TINT)),
  ];
  for (const [name, theme] of Object.entries(themes)) {
    for (const mode of ['light', 'dark']) {
      for (const surface of SURFACES(theme[mode])) {
        const ratio = contrast(theme[mode]['--text-secondary'], surface);
        assert.ok(
          ratio >= 4.5,
          `${name}.${mode}: --text-secondary ${theme[mode]['--text-secondary']} даёт ${ratio.toFixed(2)}:1 на ${surface} (нужно 4.5:1)`
        );
      }
    }
  }
});

// The ring is the theme's accent, not its ink: in ink the ring ran 2px outside a filled button's own border and the pair
// read as one border drawn twice. The colour changed, the promise did not — 3:1 on both backgrounds in every pair.
test('кольцо фокуса: цвет акцента темы, не слабее 3:1 на обоих фонах во всех 12 парах', () => {
  const css = fs.readFileSync(new URL('../app.css', import.meta.url), 'utf8');
  const match = css.match(/:focus-visible\s*\{[^}]*outline:\s*[\d.]+px solid var\(--blue\)[^}]*outline-offset:\s*2px/);
  assert.ok(match, 'кольцо фокуса в app.css — var(--blue) с отступом 2px');
  for (const [name, theme] of Object.entries(themes)) {
    for (const mode of ['light', 'dark']) {
      for (const bgKey of ['--bg-primary', '--bg-secondary']) {
        const bg = theme[mode][bgKey];
        const ratio = contrastRatio(theme[mode]['--blue'], bg);
        assert.ok(ratio >= 3, `${name}.${mode} кольцо на ${bgKey}: ${ratio.toFixed(2)}`);
      }
    }
  }
});

test('--text-tertiary читается (4.5:1) на обоих фонах во всех 12 парах; --text-muted не для текста', () => {
  for (const [name, theme] of Object.entries(themes)) {
    for (const mode of ['light', 'dark']) {
      for (const bgKey of ['--bg-primary', '--bg-secondary']) {
        const ratio = contrastRatio(theme[mode]['--text-tertiary'], theme[mode][bgKey]);
        assert.ok(ratio >= 4.5, `${name}.${mode} tertiary на ${bgKey}: ${ratio.toFixed(2)}`);
      }
    }
  }
  const dir = new URL('../components/', import.meta.url);
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.svelte'))) {
    const source = fs.readFileSync(new URL(file, dir), 'utf8');
    assert.ok(!/text-\[var\(--text-muted\)\]/.test(source), `${file}: --text-muted как цвет текста (не проходит 4.5:1 в 11 из 12 пар)`);
  }
});

// The palette that is drawn comes from the kit (themes.css); these tokens are what Monos reads on top of it.
const kitCss = fs.readFileSync(new URL('../../node_modules/@monos/ui/src/styles/themes.css', import.meta.url), 'utf8');
const appCss = fs.readFileSync(new URL('../app.css', import.meta.url), 'utf8');

function kitPalettes() {
  // Only the two modes the app draws. The kit also writes a `system` block per palette (a light copy and a dark
  // one under `prefers-color-scheme`), and reading those too counted every pair twice.
  return [...kitCss.matchAll(/\[data-theme="(\w+)"\]\[data-mode="(light|dark)"\]\s*\{([^}]*)\}/g)].map(([, name, mode, body]) => ({
    name,
    mode,
    vars: Object.fromEntries([...body.matchAll(/--ui-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((match) => [match[1], hexToRgb(match[2])])),
  }));
}
const rgbToHex = (rgb) => `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
const mixRgb = (a, b, share) => a.map((value, index) => Math.round(value * share + b[index] * (1 - share)));

test('текст ошибки, предупреждения и «готово» читается (4.5:1) на бумаге, на втором слое и на плашке своего цвета во всех 12 парах', () => {
  const tokens = [['--red-text', 'danger-text', 'danger'], ['--yellow-text', 'warning-text', 'warning'], ['--green-text', 'success-text', 'success']];
  const palettes = kitPalettes();
  assert.equal(palettes.length, 12);
  for (const [token, textKey, toneKey] of tokens) {
    // The token as app.css writes it: a share of the kit's text colour, the rest black (light) or white (dark).
    const light = appCss.match(new RegExp(`${token}:\\s*color-mix\\(in srgb, var\\(--ui-${textKey}\\) (\\d+)%, black\\)`));
    const dark = appCss.match(new RegExp(`:root\\[data-mode="dark"\\]\\s*\\{[^}]*${token}:\\s*color-mix\\(in srgb, var\\(--ui-${textKey}\\) (\\d+)%, white\\)`));
    assert.ok(light && dark, `${token} записан в app.css для светлой и тёмной тем`);
    for (const { name, mode, vars } of palettes) {
      const share = Number((mode === 'dark' ? dark : light)[1]) / 100;
      const colour = mixRgb(vars[textKey], mode === 'dark' ? [255, 255, 255] : [0, 0, 0], share);
      const surfaces = [vars.bg, vars.surface, mixRgb(vars[toneKey], vars.bg, 0.08), mixRgb(vars[toneKey], vars.bg, 0.1)];
      for (const surface of surfaces) {
        const ratio = contrast(rgbToHex(colour), rgbToHex(surface));
        assert.ok(ratio >= 4.5, `${name}.${mode}: ${token} ${rgbToHex(colour)} даёт ${ratio.toFixed(2)}:1 на ${rgbToHex(surface)}`);
      }
    }
  }
});

test('цвета красный, жёлтый и зелёный не стоят в компонентах как цвет текста: для текста есть -text', () => {
  const dir = new URL('../components/', import.meta.url);
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.svelte'))) {
    const source = fs.readFileSync(new URL(file, dir), 'utf8');
    assert.ok(!/text-\[var\(--(red|yellow|green)\)\]/.test(source), `${file}: text-[var(--red|yellow|green)] — для текста берут --…-text`);
  }
  assert.ok(!/opacity:\s*0\.72/.test(fs.readFileSync(new URL('../components/RichEditor.svelte', import.meta.url), 'utf8')), 'подпись под картинкой без прозрачности: она роняла контраст ниже 4.5:1');
});

test('выделение маркером (==текст==) читается (4.5:1) на бумаге и на втором слое во всех 12 парах', () => {
  const source = fs.readFileSync(new URL('../components/RichEditor.svelte', import.meta.url), 'utf8');
  const tint = source.match(/\.ProseMirror mark\) \{[^}]*background: color-mix\(in srgb, var\(--yellow\) (\d+)%, transparent\)/);
  const light = source.match(/\.ProseMirror mark\) \{[^}]*color: color-mix\(in srgb, var\(--text-primary\) (\d+)%, black\)/);
  const dark = source.match(/data-mode='dark'\] \.ProseMirror mark\) \{[^}]*color: color-mix\(in srgb, var\(--text-primary\) (\d+)%, white\)/);
  assert.ok(tint && light && dark, 'стиль mark записан в RichEditor.svelte для светлой и тёмной тем');
  const palettes = kitPalettes();
  assert.equal(palettes.length, 12);
  for (const { name, mode, vars } of palettes) {
    const share = Number((mode === 'dark' ? dark : light)[1]) / 100;
    const text = mixRgb(vars.ink, mode === 'dark' ? [255, 255, 255] : [0, 0, 0], share);
    for (const surface of [vars.bg, vars.surface]) {
      const marked = mixRgb(vars.warning, surface, Number(tint[1]) / 100);
      const ratio = contrast(rgbToHex(text), rgbToHex(marked));
      assert.ok(ratio >= 4.5, `${name}.${mode}: текст в маркере ${rgbToHex(text)} на ${rgbToHex(marked)} даёт ${ratio.toFixed(2)}:1`);
    }
  }
});

test('смена темы идёт по кругу и возвращается к первой', () => {
  assert.equal(nextThemeName('gruvbox'), 'github');
  assert.equal(nextThemeName('catppuccin'), 'gruvbox');
  assert.equal(themeNames.length, 6);
});

test('неизвестная тема в настройке начинает круг сначала, а не застревает', () => {
  assert.equal(nextThemeName('nord-dark'), 'gruvbox');
  assert.equal(nextThemeName(undefined), 'gruvbox');
});

test('подпись тёплой кнопки --monos-cta и акцентные теги проходят AA 4.5:1 во всех 12 парах', () => {
  const palettes = kitPalettes();
  assert.equal(palettes.length, 12);
  const lightShare = Number(appCss.match(/--monos-cta:\s*color-mix\(in srgb, var\(--ui-warning\) (\d+)%, black\)/)?.[1]) / 100;
  const darkShare = Number(appCss.match(/:root\[data-mode="dark"\]\s*\{[^}]*--monos-cta:\s*color-mix\(in srgb, var\(--ui-warning\) (\d+)%, white\)/)?.[1]) / 100;
  assert.ok(lightShare > 0 && darkShare > 0, '--monos-cta задан в app.css для светлой и тёмной тем');
  for (const { name, mode, vars } of palettes) {
    const cta = mode === 'light'
      ? mixRgb(vars.warning, [0, 0, 0], lightShare)
      : mixRgb(vars.warning, [255, 255, 255], darkShare);
    const ink = mode === 'light' ? [255, 255, 255] : hexToRgb('#141211');
    const ctaRatio = contrast(rgbToHex(ink), rgbToHex(cta));
    assert.ok(ctaRatio >= 4.5, `${name}.${mode}: --monos-cta ${rgbToHex(cta)} и --monos-cta-ink дают ${ctaRatio.toFixed(2)}:1`);

    const tagBg = mixRgb(vars.accent, vars.bg, 0.09);
    const tagRatio = contrast(rgbToHex(vars['accent-text']), rgbToHex(tagBg));
    assert.ok(tagRatio >= 4.5, `${name}.${mode}: акцентный тег ${rgbToHex(vars['accent-text'])} на ${rgbToHex(tagBg)} даёт ${tagRatio.toFixed(2)}:1`);
  }
});
