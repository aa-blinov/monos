/**
 * Monos's own editorial colour palettes (light and dark).
 *
 * `MONOS_PALETTES` is the single source of truth for the six named palettes
 * (`washi`, `canvas`, `fjord`, `grove`, `indigo`, `clay`) drawn by
 * `src/themes.css`. This module projects them onto the variable names the app
 * reads (`--bg-primary`, `--text-secondary`, …), derives the AA-checked
 * `--code-*` syntax ramp, and maps legacy theme keys from older saves.
 */

export const DEFAULT_THEME = 'washi';

export const LEGACY_THEME_MAP = {
  gruvbox: 'washi',
  github: 'canvas',
  nord: 'fjord',
  solarized: 'grove',
  dracula: 'indigo',
  catppuccin: 'clay',
};

export const MONOS_PALETTES = {
  washi: {
    name: 'Washi',
    names: { en: 'Washi', ru: 'Бумага' },
    light: {
      bg: '#fbf8f1', surface: '#f4efe3', surface2: '#ebe4d4',
      ink: '#2e2925', inkSoft: '#544b43', inkFaint: '#6b6057', inkMuted: '#968a7e', line: '#d6ccbc',
      accent: '#a64d1b', danger: '#c2362a', warning: '#c85a17', success: '#627a24', info: '#477b59',
      accentText: '#7d360d', dangerText: '#9e251b', warningText: '#8c3c0c', successText: '#495c19', infoText: '#315d41',
    },
    dark: {
      bg: '#1e1c1a', surface: '#282522', surface2: '#34302c',
      ink: '#ebe4d6', inkSoft: '#c5bcac', inkFaint: '#aba191', inkMuted: '#7f7568', line: '#453f39',
      accent: '#e09356', danger: '#eb6c60', warning: '#f09448', success: '#a6ba58', info: '#83be8d',
      accentText: '#f0b17d', dangerText: '#f7958b', warningText: '#f7ad6e', successText: '#b8cb6d', infoText: '#9ad0a3',
    },
  },
  canvas: {
    name: 'Canvas',
    names: { en: 'Canvas', ru: 'Холст' },
    light: {
      bg: '#fafbfc', surface: '#f1f3f6', surface2: '#e4e8ee',
      ink: '#1a1e24', inkSoft: '#49515d', inkFaint: '#5e6775', inkMuted: '#8992a0', line: '#d2d8e1',
      accent: '#2364d2', danger: '#c92a38', warning: '#be540d', success: '#1f7a45', info: '#6847c2',
      accentText: '#1a53b4', dangerText: '#a81f2c', warningText: '#8f3d08', successText: '#176236', infoText: '#5538a6',
    },
    dark: {
      bg: '#13161b', surface: '#1c2028', surface2: '#272d38',
      ink: '#e5e9f0', inkSoft: '#b6c0ce', inkFaint: '#9aa5b5', inkMuted: '#6d7787', line: '#343c4a',
      accent: '#6da8ff', danger: '#f36a6a', warning: '#ec8c46', success: '#4ec47d', info: '#a887fb',
      accentText: '#8ab9ff', dangerText: '#f99595', warningText: '#f4a76e', successText: '#6ed596', infoText: '#bfa5fd',
    },
  },
  fjord: {
    name: 'Fjord',
    names: { en: 'Fjord', ru: 'Фьорд' },
    light: {
      bg: '#f4f6f9', surface: '#e8edf4', surface2: '#dbe2ec',
      ink: '#222b38', inkSoft: '#434f63', inkFaint: '#57647a', inkMuted: '#808da3', line: '#c4cede',
      accent: '#3b6a99', danger: '#b84752', warning: '#b55c3c', success: '#497859', info: '#6f5c96',
      accentText: '#2c547d', dangerText: '#96343e', warningText: '#8c4228', successText: '#386046', infoText: '#59477d',
    },
    dark: {
      bg: '#1b222c', surface: '#242d3a', surface2: '#303b4c',
      ink: '#e2e9f2', inkSoft: '#b9c4d4', inkFaint: '#9da9bc', inkMuted: '#6f7c91', line: '#3c485c',
      accent: '#83add6', danger: '#df747f', warning: '#e2926e', success: '#8bc097', info: '#b59fd9',
      accentText: '#9ec1e3', dangerText: '#ec9ba3', warningText: '#edad90', successText: '#a3d1ad', infoText: '#c8b6e6',
    },
  },
  grove: {
    name: 'Grove',
    names: { en: 'Grove', ru: 'Лес' },
    light: {
      bg: '#f6f8f2', surface: '#ebf0e3', surface2: '#dde5d2',
      ink: '#212d26', inkSoft: '#435449', inkFaint: '#576a5e', inkMuted: '#809386', line: '#c6d1be',
      accent: '#2a7554', danger: '#bf3b2e', warning: '#b86214', success: '#3b7a38', info: '#3b6a94',
      accentText: '#1f5c41', dangerText: '#9c2b20', warningText: '#8c470b', successText: '#2c602a', infoText: '#2b5378',
    },
    dark: {
      bg: '#16201c', surface: '#1f2d27', surface2: '#2a3c34',
      ink: '#dfeae2', inkSoft: '#b4c6ba', inkFaint: '#98ae9f', inkMuted: '#6b8173', line: '#384c43',
      accent: '#6ec49c', danger: '#e87266', warning: '#e89b4a', success: '#82c578', info: '#86b5e0',
      accentText: '#8ed4b3', dangerText: '#f49a90', warningText: '#f1b26f', successText: '#9cd593', infoText: '#a5caeb',
    },
  },
  indigo: {
    name: 'Indigo',
    names: { en: 'Indigo', ru: 'Индиго' },
    light: {
      bg: '#f8f7fc', surface: '#efedf7', surface2: '#e2dff0',
      ink: '#252236', inkSoft: '#4b4663', inkFaint: '#5f5a7a', inkMuted: '#8882a3', line: '#ccc7df',
      accent: '#5448b8', danger: '#c23256', warning: '#b95c1c', success: '#2d7c66', info: '#326eb3',
      accentText: '#42369e', dangerText: '#9e2343', warningText: '#8f430f', successText: '#21614f', infoText: '#255794',
    },
    dark: {
      bg: '#191826', surface: '#232234', surface2: '#302e46',
      ink: '#e7e5f3', inkSoft: '#bebad4', inkFaint: '#a29dbc', inkMuted: '#736f8f', line: '#3e3c59',
      accent: '#a296f7', danger: '#f07493', warning: '#ef9c60', success: '#68cba8', info: '#7db4f5',
      accentText: '#b9affb', dangerText: '#f89bb2', warningText: '#f5b484', successText: '#87dbbd', infoText: '#9bc7f9',
    },
  },
  clay: {
    name: 'Clay',
    names: { en: 'Clay', ru: 'Глина' },
    light: {
      bg: '#fbf6f3', surface: '#f3e9e3', surface2: '#e8dad1',
      ink: '#312523', inkSoft: '#594743', inkFaint: '#6e5955', inkMuted: '#99847f', line: '#dacac1',
      accent: '#8c4658', danger: '#be3444', warning: '#bc4d24', success: '#4e7844', info: '#3b6782',
      accentText: '#6f3444', dangerText: '#9c2534', warningText: '#913817', successText: '#3b5e33', infoText: '#2c5169',
    },
    dark: {
      bg: '#211a1b', surface: '#2c2325', surface2: '#3a2f32',
      ink: '#f0e4e0', inkSoft: '#cabab5', inkFaint: '#b09d97', inkMuted: '#82706b', line: '#4b3d40',
      accent: '#df97a8', danger: '#ee7583', warning: '#ef8f64', success: '#92c488', info: '#8cb6d4',
      accentText: '#ebb1bf', dangerText: '#f69ba6', warningText: '#f6aa87', successText: '#aad4a1', infoText: '#a7cae2',
    },
  },
};

function monoPalette(p) {
  return {
    '--bg-primary': p.bg,
    '--bg-secondary': p.surface,
    '--bg-tertiary': p.surface2,
    '--text-primary': p.ink,
    '--text-secondary': p.inkSoft,
    '--text-tertiary': p.inkFaint,
    '--text-muted': p.inkMuted,
    '--border-subtle': p.line,
    '--green': p.success,
    '--yellow': p.warning,
    '--orange': p.warning,
    '--red': p.danger,
    '--blue': p.accent,
    '--purple': p.accent,
    '--aqua': p.success,
  };
}

export const themes = Object.fromEntries(
  Object.entries(MONOS_PALETTES).map(([id, palette]) => [
    id,
    { name: palette.name, names: palette.names, light: monoPalette(palette.light), dark: monoPalette(palette.dark) },
  ]),
);

/**
 * Syntax colours for code blocks.
 *
 * The accent tokens are decorative — they carry tags, borders and icons, never
 * body text — and measured against `--bg-secondary` they fail AA 4.5:1 in most
 * of the 12 theme/mode pairs. Using them raw for syntax would have made
 * highlighted code *less* readable than the plain text it replaced.
 *
 * So each role is derived from its hue and then walked toward black (light) or
 * white (dark) until it clears the threshold on the block background. Hue is
 * preserved, contrast is guaranteed, and no value is hand-tuned per theme.
 */

export const CODE_SURFACE = '--bg-secondary';
const CODE_CONTRAST_TARGET = 4.6; // 4.5 — запас на округление каналов

/** Role → the accent token its hue comes from. */
const CODE_ROLE_SOURCES = {
  '--code-comment': '--text-muted',
  '--code-keyword': '--purple',
  '--code-string': '--green',
  '--code-number': '--orange',
  '--code-function': '--blue',
  '--code-type': '--yellow',
  '--code-tag': '--aqua',
  '--code-punctuation': '--text-secondary',
};

function hexToRgb(hex) {
  const value = String(hex || '').trim().replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`;
}

function channel(value) {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]) {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foreground, background) {
  const a = luminance(hexToRgb(foreground));
  const b = luminance(hexToRgb(background));
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

function deriveCodeColor(base, surface, toward) {
  const rgb = hexToRgb(base);
  if (contrastRatio(base, surface) >= CODE_CONTRAST_TARGET) return base;
  for (let step = 1; step <= 100; step += 1) {
    const t = step / 100;
    const candidate = rgbToHex(rgb.map((c) => c + (toward - c) * t));
    if (contrastRatio(candidate, surface) >= CODE_CONTRAST_TARGET) return candidate;
  }
  return rgbToHex([toward, toward, toward]);
}

for (const theme of Object.values(themes)) {
  for (const mode of ['light', 'dark']) {
    const surface = theme[mode][CODE_SURFACE];
    // Светлая тема — затемняем, тёмная — осветляем.
    const toward = mode === 'light' ? 0 : 255;
    for (const [role, source] of Object.entries(CODE_ROLE_SOURCES)) {
      theme[mode][role] = deriveCodeColor(theme[mode][source], surface, toward);
    }
  }
}

export const codeColorRoles = Object.keys(CODE_ROLE_SOURCES);

export const themeNames = Object.keys(themes);

/**
 * Resolve a current or legacy theme id against a theme map.
 * Returns null for unknown names.
 */
export function resolveThemeName(name, map = themes) {
  if (typeof name !== 'string' || !name) return null;
  if (Object.hasOwn(map, name)) return name;
  const legacy = Object.hasOwn(LEGACY_THEME_MAP, name) ? LEGACY_THEME_MAP[name] : null;
  if (legacy && Object.hasOwn(map, legacy)) return legacy;
  return null;
}

/**
 * Normalise a current or legacy theme id, falling back to `DEFAULT_THEME`.
 */
export function normalizeThemeName(name) {
  return resolveThemeName(name, themes) || DEFAULT_THEME;
}

/**
 * Следующая цветовая тема по кругу — для команды «Сменить цветовую тему»: одна клавиша
 * и одно действие листают шесть палитр, а не открывают настройки.
 *
 * Старые имена (`gruvbox`, `nord`…) переводятся в новые перед шагом; неизвестное имя
 * начинает круг сначала.
 */
export function nextThemeName(current, names = themeNames) {
  let index = names.indexOf(current);
  if (index === -1 && typeof current === 'string' && Object.hasOwn(LEGACY_THEME_MAP, current)) {
    index = names.indexOf(LEGACY_THEME_MAP[current]);
  }
  if (index === -1) return names[0];
  return names[(index + 1) % names.length];
}
