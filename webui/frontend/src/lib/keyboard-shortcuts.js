// Layout-safe browser keyboard shortcut helpers (works identically on Russian and English layouts via event.code).
import { buildQuickCycleLangs } from './tinyasr-languages.js';

export const DICTATION_LANG_ORDER = ['auto', 'ru', 'en', 'uk'];

/** True when Ctrl or Cmd is held without Alt (excludes AltGr combinations on Windows/Linux). */
export function hasPrimaryMod(event) {
  return Boolean((event?.metaKey || event?.ctrlKey) && !event?.altKey);
}

/** True when only Alt/Option is held (browser-safe modifier that avoids Ctrl+T/N/W/S/O conflicts). */
export function hasAltMod(event) {
  return Boolean(event?.altKey && !event?.ctrlKey && !event?.metaKey && !event?.shiftKey);
}

/** Matches physical key code first (layout-safe for Cyrillic) and falls back to event.key for jsdom/synthetic events. */
export function matchesCodeOrKey(event, code, key) {
  if (event?.code === code) return true;
  return String(event?.key || '').toLowerCase() === key;
}

/** Cycles dictation language order across core languages plus any recently used extra languages. */
export function nextDictationLang(currentLang, recentLangs = []) {
  const order = buildQuickCycleLangs(currentLang, recentLangs);
  const index = order.indexOf(currentLang);
  if (index === -1) return order[0];
  return order[(index + 1) % order.length];
}

/**
 * Resolves an editor-level keyboard shortcut action, or null when no shortcut applies.
 *
 * @param {KeyboardEvent | object} event
 * @param {{
 *   hasOpenModal?: boolean,
 *   dictationStatus?: string,
 *   dictationAvailable?: boolean,
 *   sourceAvailable?: boolean,
 *   showFormatToolbarToggle?: boolean,
 *   outlineAvailable?: boolean,
 *   showCommentsButton?: boolean,
 * }} [ctx]
 * @returns {'save'|'dictation-finish'|'dictation-toggle'|'dictation-next-lang'|'toggle-split'|'toggle-format-toolbar'|'toggle-outline'|'toggle-comments'|null}
 */
export function resolveEditorShortcut(event, ctx = {}) {
  if (!event || event.isComposing || event.defaultPrevented) return null;

  const primary = hasPrimaryMod(event);
  const alt = hasAltMod(event);
  const dictationStatus = ctx.dictationStatus || 'idle';

  if (primary && !event.shiftKey && matchesCodeOrKey(event, 'KeyS', 's')) {
    return 'save';
  }

  if (ctx.hasOpenModal) return null;

  if (primary && !event.shiftKey && event.key === 'Enter' && dictationStatus === 'listening') {
    return 'dictation-finish';
  }

  if (!alt) return null;

  if (matchesCodeOrKey(event, 'KeyM', 'm')) {
    if (ctx.dictationAvailable || dictationStatus !== 'idle') return 'dictation-toggle';
    return null;
  }
  if (matchesCodeOrKey(event, 'KeyL', 'l')) {
    return dictationStatus !== 'idle' ? 'dictation-next-lang' : null;
  }
  if (matchesCodeOrKey(event, 'KeyS', 's')) {
    return ctx.sourceAvailable ? 'toggle-split' : null;
  }
  if (matchesCodeOrKey(event, 'KeyT', 't')) {
    return ctx.showFormatToolbarToggle ? 'toggle-format-toolbar' : null;
  }
  if (matchesCodeOrKey(event, 'KeyO', 'o')) {
    return ctx.outlineAvailable ? 'toggle-outline' : null;
  }
  if (matchesCodeOrKey(event, 'KeyC', 'c')) {
    return ctx.showCommentsButton ? 'toggle-comments' : null;
  }

  return null;
}
