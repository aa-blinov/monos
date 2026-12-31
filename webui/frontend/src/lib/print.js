/**
 * Print / PDF export.
 *
 * The HTML endpoints work anywhere (they are plain GETs and are useful for a
 * browser Print). Saving a PDF needs the desktop app, because Electron's
 * printToPDF is the renderer; the backend says so explicitly rather than
 * failing obscurely, and that message is surfaced to the user.
 */

import { themes, normalizeThemeName } from './themes.js';
import { lineHeightOptions } from './fonts.js';
import { cloudRuntimeFor } from './vault/runtime.js';

const PRINT_COLOR_KEYS = [
  '--bg-primary', '--bg-secondary', '--bg-tertiary',
  '--text-primary', '--text-secondary', '--text-tertiary', '--text-muted',
  '--border-subtle', '--blue', '--red',
  '--code-comment', '--code-keyword', '--code-string', '--code-number',
  '--code-function', '--code-type', '--code-tag', '--code-punctuation',
];

/** The print sheet receives the same tokens the interface is drawing with. */
export function capturePrintAppearance(overrides = {}) {
  if (typeof document === 'undefined') return null;
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const theme = normalizeThemeName(overrides.theme || root.dataset.theme);
  const mode = overrides.mode || root.dataset.mode || 'light';
  const palette = themes[theme]?.[mode] || themes.washi.light;
  const explicitPalette = Boolean(overrides.theme || overrides.mode);
  const colors = {};
  for (const key of PRINT_COLOR_KEYS) {
    colors[key] = explicitPalette ? palette[key] : (style.getPropertyValue(key).trim() || palette[key]);
  }
  const lineHeight = overrides.lineHeight
    ? lineHeightOptions.find((item) => item.value === overrides.lineHeight)?.value_css
    : root.style.getPropertyValue('--line-height').trim();
  return {
    mode,
    // The interface language at capture time (App keeps documentElement.lang in step with it): the printed
    // sheet declares the same language instead of always claiming English.
    locale: overrides.locale === 'ru' ? 'ru' : overrides.locale === 'en' ? 'en' : root.lang === 'ru' ? 'ru' : 'en',
    colors,
    radius: Number.parseFloat(style.getPropertyValue('--radius')) || 6,
    lineHeight: Number.parseFloat(lineHeight) || 1.625,
  };
}

function appearanceQuery(appearance, hasQuery) {
  return appearance ? `${hasQuery ? '&' : '?'}appearance=${encodeURIComponent(JSON.stringify(appearance))}` : '';
}

/** Open the rendered document in the browser's own print dialog. */
export function openPrintView({ scope = 'note', path = '', id = '', autoPrint = false } = {}) {
  const runtime = cloudRuntimeFor('export');
  const resolvedId = id || (scope === 'note' ? runtime.adapter.resolveNoteId(path) : null);
  const hasQuery = scope === 'note' || Boolean(path);
  const printFlag = autoPrint ? '&autoprint=1' : '';
  const query = scope === 'note'
    ? `/api/cloud/print/note?${resolvedId ? `id=${encodeURIComponent(resolvedId)}` : `path=${encodeURIComponent(path)}`}${printFlag}`
    : `/api/cloud/print/tree${path ? `?path=${encodeURIComponent(path)}` : ''}`;
  const opened = window.open(`${query}${appearanceQuery(capturePrintAppearance(), hasQuery)}`, '_blank');
  if (opened) opened.opener = null;
  return Boolean(opened) || 'monosMenu' in window;
}
