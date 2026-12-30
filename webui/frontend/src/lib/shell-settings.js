import { get } from './api/client.js';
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

/**
 * Load shell settings (theme, themeMode, locale) from the server.
 * In Cloud mode reads /api/cloud/preferences; never calls Local /api/settings.
 * Returns null on any failure, never throws.
 *
 * @param {{ [k: string]: any }} themes - the themes map for validation
 * @returns {Promise<{ theme?: string, themeMode?: string, locale?: string, all: object } | null>} `all` is the whole settings object:
 *   the ordinary preferences (see startPreferenceSync) are read out of it.
 */
export async function loadShellSettings(themes) {
  try {
    const runtime = runtimeSafe();
    const settings = runtime?.mode === 'cloud'
      ? await runtime.adapter.cloudGet('/api/cloud/preferences')
      : await get('/api/settings');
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
  } catch {
    return null;
  }
}
