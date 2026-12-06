// Bridge between the window's UI and the app core.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  navigate: (url) => ipcRenderer.invoke('navigate', url),
  download: (id, quality) => ipcRenderer.invoke('download', id, quality),
  state: () => ipcRenderer.invoke('state'),
  back: () => ipcRenderer.invoke('back'),
  forward: () => ipcRenderer.invoke('forward'),
  reload: () => ipcRenderer.invoke('reload'),
  toggleBookmark: () => ipcRenderer.invoke('bookmark-toggle'),
  openBookmark: (url) => ipcRenderer.invoke('bookmark-open', url),
  removeBookmark: (url) => ipcRenderer.invoke('bookmark-remove', url),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
});
