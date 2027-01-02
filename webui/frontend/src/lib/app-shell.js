import { DURATION, EASE_CSS, reducedMotion } from '@monos/ui/motion';
import { themes, codeColorRoles, normalizeThemeName } from './themes.js';
import { UI_FONT_FAMILY } from './fonts.js';

export function themeColorFor(activeTheme, isDarkMode) {
  const resolved = normalizeThemeName(activeTheme);
  return themes[resolved]?.[isDarkMode ? 'dark' : 'light']?.['--bg-primary'] || (isDarkMode ? '#1e1c1a' : '#fbf8f1');
}

export function applyTheme(activeTheme, isDarkMode, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc?.documentElement) return;
  const root = doc.documentElement;
  const resolved = normalizeThemeName(activeTheme);
  const nextMode = isDarkMode ? 'dark' : 'light';
  const prevTheme = root.dataset.theme;
  const prevMode = root.dataset.mode;
  const changed = Boolean(prevTheme && prevMode && (prevTheme !== resolved || prevMode !== nextMode));

  if (changed && root.classList?.add && typeof requestAnimationFrame === 'function') {
    root.classList.add('monos-theme-switching');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      root.classList?.remove?.('monos-theme-switching');
    }));
  }

  root.dataset.theme = resolved;
  root.dataset.mode = nextMode;
  root.classList?.toggle?.('dark', Boolean(isDarkMode));
  // Release any inline pre-paint colors written by /theme-init.js once CSS tokens own the palette.
  if (root.style) {
    root.style.backgroundColor = '';
    root.style.color = '';
    root.style.removeProperty?.('--boot-bg');
    root.style.removeProperty?.('--boot-ink');
    const palette = themes[resolved]?.[nextMode];
    if (palette && typeof root.style.setProperty === 'function') {
      for (const role of codeColorRoles) {
        if (palette[role]) root.style.setProperty(role, palette[role]);
      }
    }
  }
  const bg = themeColorFor(resolved, isDarkMode);
  const meta = doc.querySelector?.('meta[name="theme-color"]');
  meta?.setAttribute?.('content', bg);
  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
  try {
    win?.MonosAndroid?.setSystemBars?.(bg, Boolean(isDarkMode));
  } catch {
    // ignore native bridge errors
  }
}

export function applyTypographyVars({
  lineHeight,
  contentWidth,
  editorFontSize,
  fontSize,
  fontFamily,
  lineHeightOptions,
  contentWidthOptions,
  editorFontSizeOptions,
  fontSizeOptions,
  fontOptions,
}) {
  const root = document.documentElement;
  root.style.setProperty('--line-height', lineHeightOptions.find((item) => item.value === lineHeight)?.value_css || '1.625');
  root.style.setProperty('--content-width', contentWidthOptions.find((item) => item.value === contentWidth)?.value_css || '60rem');
  root.style.setProperty('--editor-font-size', editorFontSizeOptions.find((item) => item.value === editorFontSize)?.base || '16px');
  const baseSize = parseFloat(fontSizeOptions.find((item) => item.value === fontSize)?.base) || 16;
  root.style.setProperty('--font-size-base', `${baseSize}px`);
  // The metadata whisper must scale with the UI size. Hard-coded px sizes do
  // not, so bumping the interface size used to grow the headings while leaving
  // the whisper small — inverting the hierarchy. 11px for the metadata whisper and
  // 12px (text-xs) for its labels, at the default 16px base.
  root.style.setProperty('--text-whisper', `${(baseSize * 0.6875).toFixed(2)}px`);
  root.style.setProperty('--text-whisper-lg', `${(baseSize * 0.75).toFixed(2)}px`);
  const matched = fontOptions.find((item) => item.name === fontFamily);
  const resolvedFont = matched?.family || fontFamily;
  const noteHeadingFont = matched && (matched.category === 'serif' || matched.category === 'mono')
    ? resolvedFont
    : UI_FONT_FAMILY;
  root.style.setProperty('--ui-font', UI_FONT_FAMILY);
  root.style.setProperty('--font-heading', UI_FONT_FAMILY);
  root.style.setProperty('--font-note-heading', noteHeadingFont);
  root.style.setProperty('--font-family', resolvedFont);
}

export function detectDarkMode(themeMode = localStorage.getItem('themeMode') || 'system') {
  if (themeMode === 'dark') return true;
  if (themeMode === 'light') return false;
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
}

export function normalizeNotePath(filePath) {
  let rawPath = filePath.replace(/\\/g, '/');
  if (rawPath.startsWith('/')) rawPath = rawPath.substring(1);
  return rawPath.startsWith('notes/') ? rawPath.substring(6) : rawPath;
}

/** Whether to register the Local PWA service worker (production build over HTTPS only). */
export function shouldRegisterServiceWorker({ production, secureContext, protocol, supported }) {
  return Boolean(production && secureContext && protocol === 'https:' && supported);
}

/** Whether the initial HTML boot splash overlay is still mounted outside `#app`. */
export function hasBootSplash(doc = typeof document !== 'undefined' ? document : null) {
  return Boolean(doc?.getElementById?.('boot-splash'));
}

/** Remove the initial HTML boot splash overlay once the app is ready to paint. */
export function dismissBootSplash(doc = typeof document !== 'undefined' ? document : null) {
  const splash = doc?.getElementById?.('boot-splash');
  if (!splash) return;
  const leaving = reducedMotion() ? null : splash.animate?.({ opacity: [1, 0] }, { duration: DURATION.base, easing: EASE_CSS.out });
  if (!leaving) {
    splash.remove();
    return;
  }
  // Gone for everyone who asks (and for the pointer) from this moment; only its picture stays for the fade.
  splash.removeAttribute('id');
  splash.style.pointerEvents = 'none';
  leaving.onfinish = () => splash.remove();
}
