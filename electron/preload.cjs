// The page's only way to a shell: the calls below and two listeners, nothing of Node or Electron besides.
// Sandboxed preload: just contextBridge, ipcRenderer and webUtils.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function listen(channel, callback) {
  const handler = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('monosTerminal', {
  create: (options) => ipcRenderer.invoke('terminal:create', options),
  write: (id, data) => ipcRenderer.send('terminal:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('terminal:resize', id, cols, rows),
  kill: (id) => ipcRenderer.send('terminal:kill', id),
  process: (id) => ipcRenderer.invoke('terminal:process', id),
  detectAgents: (commands) => ipcRenderer.invoke('agents:detect', commands),
  onData: (callback) => listen('terminal:data', callback),
  onExit: (callback) => listen('terminal:exit', callback),
});

// The native menu bar: the shell asks the page to do the work, and tells it which language
// the menu should speak.
contextBridge.exposeInMainWorld('monosMenu', {
  onCommand: (callback) => listen('menu:command', callback),
  setLocale: (locale) => ipcRenderer.send('menu:locale', locale),
  setState: (state) => ipcRenderer.send('menu:state', state),
  // Show a note or a folder in Finder: the page asks, the shell opens (macOS only).
  reveal: (path) => ipcRenderer.invoke('reveal-in-finder', path),
  // Open a path a note names — a file with its own application, a folder in Finder. Answers
  // `{ ok: true, kind }` or `{ ok: false, code: 'missing'|'invalid'|'failed' }`.
  openPath: (path) => ipcRenderer.invoke('open-path', path),
  // The path of a file the person dropped into the window.
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  // Open the dropped file, if it is a note in the notes folder.
  openDroppedNote: (path) => ipcRenderer.invoke('open-dropped-note', path),
  // A background event: the system tells the person, the window cannot.
  notify: (title, body, action) => ipcRenderer.invoke('notify', { title, body, action }),
});

// The window the page sits in: whether the page draws the top bar itself (macOS and Windows hide the
// system's), and the colours the Windows buttons are tinted to.
contextBridge.exposeInMainWorld('monosWindow', {
  platform: process.platform,
  customTitleBar: process.platform === 'darwin' || process.platform === 'win32',
  setTitleBarColors: (colors) => ipcRenderer.send('titlebar:colors', colors),
  onFullScreen: (callback) => listen('window:fullscreen', callback),
});

// Explicit mode switcher between Local and Cloud vaults.
contextBridge.exposeInMainWorld('monosDesktop', {
  mode: 'local',
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  switchToCloud: (url) => ipcRenderer.invoke('desktop:switch-to-cloud', url),
  switchToLocal: () => ipcRenderer.invoke('desktop:switch-to-local'),
});
