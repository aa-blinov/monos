// Strictly isolated preload for Monos Cloud desktop: exposes ONLY window chrome,
// server URL configuration, retry, and menu-sync calls.
const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, callback) {
  const handler = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('monosWindow', {
  platform: process.platform,
  customTitleBar: process.platform === 'darwin' || process.platform === 'win32',
  setTitleBarColors: (colors) => ipcRenderer.send('titlebar:colors', colors),
  onFullScreen: (callback) => listen('window:fullscreen', callback),
});

contextBridge.exposeInMainWorld('monosDesktop', {
  mode: 'cloud',
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  switchToCloud: (url) => ipcRenderer.invoke('desktop:switch-to-cloud', url),
  retryCloud: () => ipcRenderer.invoke('desktop:retry-cloud'),
  onMenuCommand: (callback) => listen('menu:command', callback),
  setMenuLocale: (locale) => ipcRenderer.send('menu:locale', locale),
  setMenuState: (state) => ipcRenderer.send('menu:state', state),
});
