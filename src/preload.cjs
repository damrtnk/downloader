// Bridge between the window's UI and the app core.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  navigate: (url) => ipcRenderer.invoke('navigate', url),
  download: (id, quality, name) => ipcRenderer.invoke('download', id, quality, name),
  thumbnail: (id) => ipcRenderer.invoke('thumbnail', id),
  siteIcon: (host) => ipcRenderer.invoke('site-icon', host),
  safeName: (name, ext) => ipcRenderer.invoke('safe-name', name, ext),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  clearList: () => ipcRenderer.invoke('clear-list'),
  state: () => ipcRenderer.invoke('state'),
  back: () => ipcRenderer.invoke('back'),
  forward: () => ipcRenderer.invoke('forward'),
  reload: () => ipcRenderer.invoke('reload'),
  toggleBookmark: () => ipcRenderer.invoke('bookmark-toggle'),
  openBookmark: (url) => ipcRenderer.invoke('bookmark-open', url),
  removeBookmark: (url) => ipcRenderer.invoke('bookmark-remove', url),
  toggleAdBlocking: () => ipcRenderer.invoke('adblock-toggle'),
  setSettings: (patch) => ipcRenderer.invoke('settings-set', patch),
  pickFolder: () => ipcRenderer.invoke('settings-pick-folder'),
  newTab: () => ipcRenderer.invoke('newTab'),
  closeTab: (id) => (id == null ? ipcRenderer.invoke('closeTab') : ipcRenderer.invoke('tab-close', id)),
  selectTab: (id) => ipcRenderer.invoke('tab-select', id),
  nextTab: () => ipcRenderer.invoke('nextTab'),
  prevTab: () => ipcRenderer.invoke('prevTab'),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onFocusAddress: (cb) => ipcRenderer.on('focus-address', () => cb()),
});
