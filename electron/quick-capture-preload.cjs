const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('monosQuickCapture', {
  submit: (payload) => ipcRenderer.invoke('quick-capture:submit', payload),
  close: () => ipcRenderer.send('quick-capture:close'),
  getMeta: () => ipcRenderer.invoke('quick-capture:meta'),
});
