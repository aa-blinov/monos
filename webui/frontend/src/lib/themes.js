/**
 * Monos's names over the kit's palette.
 *
 * The drawn palette is the kit's (`data-theme`/`data-mode` + themes.css). This
 * module is not a second copy of it: it projects `@monos/ui/themes` onto the
 * variable names the app still reads (`--bg-primary`, `--text-secondary`, …),
 * the same mapping `app.css` declares for the drawn aliases, so the two can
 * never drift. What it feeds beyond the drawing: the derived `--code-*` ramp
 * below and the print sheet's fallback colours.
 *
 * The accent names collapse onto the kit's five signals exactly as the drawn
 * aliases do (`--yellow` and `--orange` are both `--ui-warning`, `--aqua` is
 * `--ui-success`, `--purple` is `--ui-accent`): the kit palette is the only
 * source of colours, so a Monos-only accent hue no longer exists here.
 */
import { themes as kitThemes } from '@monos/ui/themes';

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
  Object.entries(kitThemes).map(([name, theme]) => [
    name,
    { name: theme.name, light: monoPalette(theme.light), dark: monoPalette(theme.dark) },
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
 * Следующая цветовая тема по кругу — для команды «Сменить цветовую тему»: одна клавиша
 * и одно действие листают шесть палитр, а не открывают настройки.
 *
 * Неизвестное имя (в настройке осталось старое) начинает круг сначала: так переключение
 * не застревает на значении, которого больше нет.
 */
export function nextThemeName(current, names = themeNames) {
  const index = names.indexOf(current);
  if (index === -1) return names[0];
  return names[(index + 1) % names.length];
}
