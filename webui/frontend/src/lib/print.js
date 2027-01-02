/**
 * Print / PDF export. The server draws the sheet; this module opens it and tells it how the note looks here.
 */

import { themes, normalizeThemeName } from './themes.js';
import { lineHeightOptions } from './fonts.js';
import { cloudRuntimeFor } from './vault/runtime.js';

const PRINT_COLOR_KEYS = ['--bg-secondary', '--text-primary', '--text-secondary', '--border-subtle', '--blue'];

/**
 * How the note looks here, for the printed sheet: the palette, the note's font and line height, the language. The
 * colours are always the light ones of the palette, because paper is white whatever the mode on the screen.
 */
export function capturePrintAppearance({ theme, font, lineHeight, locale } = {}) {
  if (typeof document === 'undefined') return null;
  const root = document.documentElement;
  const palette = themes[normalizeThemeName(theme || root.dataset.theme)]?.light || themes.washi.light;
  return {
    locale: (locale || root.lang) === 'ru' ? 'ru' : 'en',
    colors: Object.fromEntries(PRINT_COLOR_KEYS.map((key) => [key, palette[key]])),
    font: font || '',
    lineHeight: Number.parseFloat(lineHeightOptions.find((item) => item.value === lineHeight)?.value_css) || 1.625,
  };
}

function appearanceQuery(appearance, hasQuery) {
  return appearance ? `${hasQuery ? '&' : '?'}appearance=${encodeURIComponent(JSON.stringify(appearance))}` : '';
}

/** Open the rendered document in the browser's own print dialog. */
export function openPrintView({ scope = 'note', path = '', id = '', autoPrint = false, appearance = capturePrintAppearance() } = {}) {
  const runtime = cloudRuntimeFor('export');
  const resolvedId = id || (scope === 'note' ? runtime.adapter.resolveNoteId(path) : null);
  const hasQuery = scope === 'note' || Boolean(path);
  const printFlag = autoPrint ? '&autoprint=1' : '';
  const query = scope === 'note'
    ? `/api/cloud/print/note?${resolvedId ? `id=${encodeURIComponent(resolvedId)}` : `path=${encodeURIComponent(path)}`}${printFlag}`
    : `/api/cloud/print/tree${path ? `?path=${encodeURIComponent(path)}` : ''}`;
  const opened = window.open(`${query}${appearanceQuery(appearance, hasQuery)}`, '_blank');
  if (opened) opened.opener = null;
  return Boolean(opened);
}
