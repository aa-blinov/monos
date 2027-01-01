import { isSupportedLocale } from './strings.js';
import { getVaultRuntime } from './vault/runtime.js';
import { resolveThemeName } from './themes.js';

const THEME_MODES = ['system', 'light', 'dark'];

function runtimeSafe() {
  try {
    return getVaultRuntime();
  } catch {
    return null;
  }
}

export function parseShellSettings(settings, themes) {
  if (!settings || typeof settings !== 'object') return null;
  const result = { all: settings };
  if (themes && settings.theme) {
    const resolvedTheme = resolveThemeName(settings.theme, themes);
    if (resolvedTheme) result.theme = resolvedTheme;
  }
  if (THEME_MODES.includes(settings.themeMode)) {
    result.themeMode = settings.themeMode;
  }
  if (isSupportedLocale(settings.locale)) {
    result.locale = settings.locale;
  }
  return result;
}

/**
 * Load shell settings (theme, themeMode, locale) from /api/cloud/preferences.
 * Returns null on any failure, never throws.
 */
export async function loadShellSettings(themes) {
  try {
    const runtime = runtimeSafe();
    if (runtime?.mode !== 'cloud') return null;
    const settings = await runtime.adapter.cloudGet('/api/cloud/preferences');
    return parseShellSettings(settings, themes);
  } catch {
    return null;
  }
}
