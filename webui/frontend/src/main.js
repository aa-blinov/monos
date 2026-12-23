import { mount } from 'svelte'
import './repair-location.js'
import App from './App.svelte'
import './app.css'
import { shouldRegisterServiceWorker } from './lib/service-worker.js'
import { installTooltips } from './lib/tooltip.js'
import { watchKeyboard } from './lib/keyboard-state.js'
import { configureVaultRuntime, createLocalRuntime } from './lib/vault/runtime.js'

// Runtime configuration is explicit: the Local runtime is installed before the
// app mounts. There is no silent Local default anywhere in the codebase.
configureVaultRuntime(createLocalRuntime())

const app = mount(App, {
  target: document.getElementById('app'),
})

// Every title= in the app shows as the app's own tooltip, not the system's.
installTooltips(document)
watchKeyboard(window, document)

if (shouldRegisterServiceWorker({
  production: import.meta.env.PROD,
  secureContext: window.isSecureContext,
  protocol: window.location.protocol,
  supported: 'serviceWorker' in navigator,
})) {
  navigator.serviceWorker.register('/sw.js').catch((error) => console.error('Service worker registration failed:', error))
}

export default app
