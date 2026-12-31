import { mount } from 'svelte'
import './repair-location.js'
import { get } from 'svelte/store'
import CloudRoot from './components/CloudRoot.svelte'
import './app.css'
import { installTooltips } from './lib/tooltip.js'
import { watchKeyboard } from './lib/keyboard-state.js'
import { configureCloudSessionReload } from './lib/cloud/session.js'
import { applyTheme, applyTypographyVars, detectDarkMode } from './lib/app-shell.js'
import { activeTheme, themeMode, fontFamily, fontSize, lineHeight, contentWidth, editorFontSize } from './stores.js'
import { fontOptions, fontSizeOptions, lineHeightOptions, contentWidthOptions, editorFontSizeOptions } from './lib/fonts.js'
import { locale } from './lib/strings.js'

// The Cloud web entry. No vault runtime is installed here and none is implied:
// CloudRoot installs the Cloud runtime only after a verified session and the
// vault capability answer. There is no silent Local default anywhere, and this
// entry registers no service worker — the slice makes no PWA or offline claim.

// The full-document reload behind logout, a 401, and an account change.
configureCloudSessionReload(() => window.location.reload())

function syncTheme() {
  applyTheme(get(activeTheme), detectDarkMode(get(themeMode)))
}

function syncTypography() {
  applyTypographyVars({
    lineHeight: get(lineHeight),
    contentWidth: get(contentWidth),
    editorFontSize: get(editorFontSize),
    fontSize: get(fontSize),
    fontFamily: get(fontFamily),
    lineHeightOptions,
    contentWidthOptions,
    editorFontSizeOptions,
    fontSizeOptions,
    fontOptions,
  })
}

// Apply saved theme, typography, and language before first paint, then keep
// them reactive on the auth surfaces before App mounts.
syncTheme()
syncTypography()
document.documentElement.lang = get(locale)

activeTheme.subscribe(() => syncTheme())
themeMode.subscribe(() => syncTheme())
locale.subscribe((value) => { document.documentElement.lang = value })
for (const store of [fontFamily, fontSize, lineHeight, contentWidth, editorFontSize]) {
  store.subscribe(() => syncTypography())
}
const darkQuery = window.matchMedia?.('(prefers-color-scheme: dark)')
if (darkQuery?.addEventListener) {
  darkQuery.addEventListener('change', () => {
    if (get(themeMode) === 'system') syncTheme()
  })
}

const target = document.getElementById('app')
if (target) target.innerHTML = ''
const app = mount(CloudRoot, {
  target,
  props: { reload: () => window.location.reload() },
})

// Every title= in the app shows as the app's own tooltip, not the system's.
installTooltips(document)
watchKeyboard(window, document)

export default app
