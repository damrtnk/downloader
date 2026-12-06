// Bridge between the window's UI and the app core.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  navigate: (url) => ipcRenderer.invoke('navigate', url),
  download: (id, quality) => ipcRenderer.invoke('download', id, quality),
  state: () => ipcRenderer.invoke('state'),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
});
