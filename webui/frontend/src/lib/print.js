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
import { getVaultRuntime } from './vault/runtime.js';
import { capabilityRequired } from './vault/contract.js';

// Printing and PDF export are Local-only effects. The guard lives beside the
// fetch/window.open call so Cloud and unconfigured runtimes fail before either.
function requireLocalExport() {
  const runtime = getVaultRuntime();
  if (runtime.mode !== 'local' || !runtime.capabilities.includes('export')) {
    throw capabilityRequired('export');
  }
}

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

async function postPdf({ scope, path = '' }) {
  requireLocalExport();
  const appearance = capturePrintAppearance();
  const response = await fetch('/api/print/pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, path, ...(appearance ? { appearance } : {}) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
  return data;
}

/**
 * Save one note as PDF.
 * @returns {Promise<{ canceled?: boolean, filePath?: string }>}
 */
export function printNoteToPdf(notePath) {
  return postPdf({ scope: 'note', path: notePath });
}

/**
 * Save a folder — or the whole notes folder when path is empty — as one PDF.
 * @returns {Promise<{ canceled?: boolean, filePath?: string }>}
 */
export function printTreeToPdf(folderPath = '') {
  return postPdf({ scope: 'tree', path: folderPath });
}

/** Open the rendered document in the browser's own print dialog. */
export function openPrintView({ scope = 'note', path = '', id = '', autoPrint = false } = {}) {
  const runtime = getVaultRuntime();
  if (runtime.mode === 'cloud') {
    runtime.adapter.requireCapability('export');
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
  requireLocalExport();
  const hasQuery = scope === 'note' || Boolean(path);
  const query = scope === 'note'
    ? `/api/print/note?path=${encodeURIComponent(path)}`
    : `/api/print/tree${path ? `?path=${encodeURIComponent(path)}` : ''}`;
  const opened = window.open(`${query}${appearanceQuery(capturePrintAppearance(), hasQuery)}`, '_blank');
  if (opened) opened.opener = null;
  // In the desktop app the shell creates this window itself and denies `window.open`, so the handle
  // is null although the window opened; a null in a plain browser still means "blocked".
  return Boolean(opened) || 'monosMenu' in window;
}
