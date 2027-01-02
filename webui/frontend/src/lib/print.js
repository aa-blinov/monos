/**
 * Print / PDF export. The server draws the sheet; this module opens it and tells it how the note looks here.
 */

import { themes, normalizeThemeName } from './themes.js';
import { editorFontSizeOptions, lineHeightOptions } from './fonts.js';
import { cloudRuntimeFor } from './vault/runtime.js';

const PRINT_COLOR_KEYS = ['--bg-secondary', '--text-primary', '--text-secondary', '--border-subtle', '--blue'];

/**
 * How the note looks here, for the printed sheet: the palette, the note's font, size and line height, the language. The
 * colours are always the light ones of the palette, because paper is white whatever the mode on the screen.
 */
export function capturePrintAppearance({ theme, font, fontSize, lineHeight, locale } = {}) {
  if (typeof document === 'undefined') return null;
  const root = document.documentElement;
  const palette = themes[normalizeThemeName(theme || root.dataset.theme)]?.light || themes.washi.light;
  const fontSizePx = Number.parseFloat(editorFontSizeOptions.find((item) => item.value === fontSize)?.base);
  return {
    locale: (locale || root.lang) === 'ru' ? 'ru' : 'en',
    colors: Object.fromEntries(PRINT_COLOR_KEYS.map((key) => [key, palette[key]])),
    font: font || '',
    ...(Number.isFinite(fontSizePx) && fontSizePx >= 12 && fontSizePx <= 24 ? { fontSize: fontSizePx } : {}),
    lineHeight: Number.parseFloat(lineHeightOptions.find((item) => item.value === lineHeight)?.value_css) || 1.625,
  };
}

function appearanceQuery(appearance, hasQuery) {
  return appearance ? `${hasQuery ? '&' : '?'}appearance=${encodeURIComponent(JSON.stringify(appearance))}` : '';
}

/** Print a standalone HTML document via a hidden same-origin iframe so CSP script-src 'none' never blocks printing. */
export function printHtmlDocument(html) {
  if (typeof document === 'undefined' || !html) return false;
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    setTimeout(() => iframe.remove(), 250);
  };
  iframe.onload = async () => {
    const win = iframe.contentWindow;
    if (!win) { cleanup(); return; }
    try {
      await win.document?.fonts?.ready;
    } catch { /* ignore */ }
    win.addEventListener?.('afterprint', cleanup, { once: true });
    try {
      win.focus();
      win.print();
    } finally {
      setTimeout(cleanup, 60_000);
    }
  };
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
  return true;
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
  const url = `${query}${appearanceQuery(appearance, hasQuery)}`;
  if (autoPrint && typeof window !== 'undefined' && !window.monosDesktop && typeof runtime.adapter.cloudFetchRaw === 'function') {
    void runtime.adapter.cloudFetchRaw(url)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((html) => printHtmlDocument(html))
      .catch(() => {
        const opened = window.open(url, '_blank');
        if (opened) opened.opener = null;
      });
    return true;
  }
  const opened = window.open(url, '_blank');
  if (opened) opened.opener = null;
  return Boolean(opened);
}
