import test from 'node:test';
// Monos owns six editorial palettes (washi, canvas, fjord, grove, indigo, clay).
// `MONOS_PALETTES` in lib/themes.js is the source of truth and `src/themes.css`
// carries the drawn `--ui-*` tokens. These tests lock 1:1 parity between them,
// verify legacy theme key migration, and enforce WCAG AA contrast across all 12
// theme/mode pairs.
import assert from 'node:assert/strict';
import {
  DEFAULT_THEME,
  LEGACY_THEME_MAP,
  MONOS_PALETTES,
  themes,
  contrastRatio,
  nextThemeName,
  normalizeThemeName,
  resolveThemeName,
  themeNames,
} from './themes.js';
import fs from 'node:fs';
import { COLLAB_PALETTE } from './cloud/collab.js';

const themeCss = fs.readFileSync(new URL('../themes.css', import.meta.url), 'utf8');
const appCss = fs.readFileSync(new URL('../app.css', import.meta.url), 'utf8');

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
const rgbToHex = (rgb) => `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
const mixRgb = (a, b, share) => a.map((value, index) => Math.round(value * share + b[index] * (1 - share)));

function cssPalettes() {
  return [...themeCss.matchAll(/\[data-theme="(\w+)"\]\[data-mode="(light|dark)"\]\s*\{([^}]*)\}/g)].map(([, name, mode, body]) => ({
    name,
    mode,
    vars: Object.fromEntries([...body.matchAll(/--ui-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((match) => [match[1], hexToRgb(match[2])])),
    raw: Object.fromEntries([...body.matchAll(/--ui-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((match) => [match[1], match[2].toLowerCase()])),
  }));
}

test('src/themes.css совпадает с MONOS_PALETTES роль в роль во всех 12 парах и содержит system-блоки', () => {
  const CSS_KEYS = {
    bg: 'bg',
    surface: 'surface',
    surface2: 'surface-2',
    ink: 'ink',
    inkSoft: 'ink-soft',
    inkFaint: 'ink-faint',
    inkMuted: 'ink-muted',
    line: 'line',
    accent: 'accent',
    danger: 'danger',
    warning: 'warning',
    success: 'success',
    info: 'info',
    accentText: 'accent-text',
    dangerText: 'danger-text',
    warningText: 'warning-text',
    successText: 'success-text',
    infoText: 'info-text',
  };
  const parsed = cssPalettes();
  assert.equal(parsed.length, 12);
  assert.deepEqual(Object.keys(themes), Object.keys(MONOS_PALETTES));
  assert.deepEqual(themeNames, ['washi', 'canvas', 'fjord', 'grove', 'indigo', 'clay']);

  for (const { name, mode, raw } of parsed) {
    assert.ok(MONOS_PALETTES[name], `неизвестная тема в CSS: ${name}`);
    for (const [jsKey, cssKey] of Object.entries(CSS_KEYS)) {
      assert.equal(raw[cssKey], MONOS_PALETTES[name][mode][jsKey].toLowerCase(), `${name}.${mode} --ui-${cssKey}`);
    }
  }

  for (const name of themeNames) {
    assert.equal(
      [...themeCss.matchAll(new RegExp(`\\[data-theme="${name}"\\]\\[data-mode="system"\\]`, 'g'))].length,
      2,
      `${name}: нужны light и dark блоки для data-mode="system"`,
    );
  }
});

test('все темы содержат одинаковый набор CSS-переменных и проекция совпадает с MONOS_PALETTES', () => {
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
  for (const [name, theme] of Object.entries(themes)) {
    for (const mode of ['light', 'dark']) {
      for (const [monoKey, palKey] of Object.entries(ROLES)) {
        assert.equal(theme[mode][monoKey], MONOS_PALETTES[name][mode][palKey], `${name}.${mode} ${monoKey}`);
        assert.match(theme[mode][monoKey], /^#[0-9a-f]{6}$/i, `${name}.${mode} ${monoKey}`);
      }
    }
  }
});

const NOTE_TINT = 0.13;
const ACCENTS = ['--red', '--orange', '--yellow', '--green', '--aqua', '--blue', '--purple'];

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

test('кольцо фокуса: цвет акцента темы, не слабее 3:1 на обоих фонах во всех 12 парах', () => {
  const match = appCss.match(/:focus-visible\s*\{[^}]*outline:\s*[\d.]+px solid var\(--blue\)[^}]*outline-offset:\s*2px/);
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
    assert.ok(!/text-\[var\(--text-muted\)\]/.test(source), `${file}: --text-muted как цвет текста (не проходит 4.5:1)`);
  }
});

test('текст ошибки, предупреждения и «готово» читается (4.5:1) на бумаге, на втором слое и на плашке своего цвета во всех 12 парах', () => {
  const tokens = [['--red-text', 'danger-text', 'danger'], ['--yellow-text', 'warning-text', 'warning'], ['--green-text', 'success-text', 'success']];
  const palettes = cssPalettes();
  assert.equal(palettes.length, 12);
  for (const [token, textKey, toneKey] of tokens) {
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
  const palettes = cssPalettes();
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

test('смена темы идёт по кругу, старые имена переводятся в новые', () => {
  assert.equal(DEFAULT_THEME, 'washi');
  assert.equal(nextThemeName('washi'), 'canvas');
  assert.equal(nextThemeName('clay'), 'washi');
  assert.equal(nextThemeName('gruvbox'), 'canvas');
  assert.equal(nextThemeName('nord-dark'), 'washi');
  assert.equal(nextThemeName(undefined), 'washi');
  assert.equal(themeNames.length, 6);

  for (const [legacy, next] of Object.entries(LEGACY_THEME_MAP)) {
    assert.equal(resolveThemeName(legacy), next);
    assert.equal(normalizeThemeName(legacy), next);
  }
  assert.equal(resolveThemeName('unknown'), null);
  assert.equal(normalizeThemeName('unknown'), 'washi');
});

test('подпись тёплой кнопки --monos-cta и акцентные теги проходят AA 4.5:1 во всех 12 парах', () => {
  const palettes = cssPalettes();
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

test('цвета аватаров COLLAB_PALETTE проходят AA 4.5:1 с --monos-avatar-ink и tailwind.config.js без мёртвого gruvbox', () => {
  const avatarInk = appCss.match(/--monos-avatar-ink:\s*(#[0-9a-fA-F]{6})/)?.[1];
  assert.ok(avatarInk, '--monos-avatar-ink задан в app.css');
  for (const colour of COLLAB_PALETTE) {
    const ratio = contrast(avatarInk, colour);
    assert.ok(ratio >= 4.5, `COLLAB_PALETTE ${colour} с ${avatarInk} даёт ${ratio.toFixed(2)}:1`);
  }
  const twConfig = fs.readFileSync(new URL('../../tailwind.config.js', import.meta.url), 'utf8');
  assert.ok(!/\bgruvbox\b/.test(twConfig), 'tailwind.config.js не содержит мёртвую палитру gruvbox');
});
