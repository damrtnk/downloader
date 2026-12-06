// Entry point. Two ways to run:
//   electron .          the window, for people
//   electron . --mcp    an MCP server on stdin/stdout, for agents (window hidden;
//                       add --show to watch what the agent does)

import { app, BrowserWindow, WebContentsView, session, ipcMain, dialog } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core } from './core.js';
import { addressOrSearch } from './address.js';
import { Bookmarks, isWebUrl } from './bookmarks.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MCP = process.argv.includes('--mcp');
const SHOW = !MCP || process.argv.includes('--show');
const TOPBAR = 48;
const BOOKMARKS_BAR = 28; // shown under the top bar only when something is saved
const PANEL = 360;
const ICON = path.join(here, 'icon.png');

// The agent gets its own profile so it can run next to the window app.
if (MCP) app.setPath('userData', path.join(app.getPath('appData'), 'downloader-agent'));
if (process.env.DOWNLOADER_PROFILE) app.setPath('userData', process.env.DOWNLOADER_PROFILE);

// Every page runs in Chromium's sandbox, with no access to Node.js or the computer.
app.enableSandbox();

// The app never opens pages without the sandbox. The AppImage's launcher adds
// --no-sandbox by itself where the system blocks the sandbox (Ubuntu 24.04 and
// later, through AppArmor); the .deb installs a profile that allows it.
if (process.argv.includes('--no-sandbox') || app.commandLine.hasSwitch('no-sandbox')) {
  const msg =
    "Downloader opens web pages only inside Chromium's sandbox, and this system blocks the sandbox for this copy of the app " +
    '(Ubuntu 24.04 and later do this for AppImages). Install the .deb instead: it sets the sandbox up.';
  if (MCP) console.error(msg);
  else dialog.showErrorBox('Downloader cannot start safely', msg);
  app.exit(1);
}

// Like a normal browser that says no: pages get only these permissions.
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);
function lockDown(ses) {
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  ses.setDevicePermissionHandler(() => false); // USB, HID, serial
  // Nothing phones home: the spell checker would download its dictionaries from Google.
  ses.setSpellCheckerEnabled(false);
  ses.setSpellCheckerLanguages([]);
}

// Keep stdout clean for the MCP protocol: logs go to stderr.
if (MCP) console.log = (...a) => console.error(...a);

function publicVideo(v) {
  return {
    id: v.id,
    kind: v.kind,
    can_download: v.canDownload,
    reason: v.reason,
    protection: v.protection,
    quality: v.quality ?? null,
    qualities: v.qualities ? v.qualities.map((q) => q.label) : null,
    duration_s: v.duration ? Math.round(v.duration * 10) / 10 : null,
    size_mb: v.size ? Math.round((v.size / 1048576) * 10) / 10 : null,
    mime: v.mime ?? null,
    url: v.url,
    page_title: v.pageTitle,
    page_url: v.pageUrl,
  };
}

function publicDownload(d) {
  return {
    id: d.id,
    video_id: d.videoId,
    quality: d.quality,
    state: d.state,
    progress: Math.round(d.progress * 100) / 100,
    size_mb: Math.round((d.bytes / 1048576) * 10) / 10,
    file: d.file,
    error: d.error,
  };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: SHOW,
    title: 'Downloader',
    icon: ICON,
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  // The app's own UI never leaves its local page (it has the app's controls).
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  lockDown(session.defaultSession);

  const ses = session.fromPartition('persist:browser');
  lockDown(ses);
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      // A hidden window stops painting, so the agent's browser renders offscreen.
      offscreen: !SHOW,
    },
  });
  // Last painted frame, for screenshots in offscreen mode.
  let lastFrame = null;
  if (!SHOW) {
    view.webContents.setFrameRate(10);
    view.webContents.on('paint', (_e, _dirty, image) => (lastFrame = image));
  }
  win.contentView.addChildView(view);
  // The person's bookmarks, in the window's profile folder. The agent (--mcp)
  // has none: its window shows no star and no bookmarks bar.
  const bookmarks = MCP ? null : new Bookmarks(path.join(app.getPath('userData'), 'bookmarks.json'));
  const top = () => TOPBAR + (bookmarks?.list.length ? BOOKMARKS_BAR : 0);
  const layout = () => {
    const [w, h] = win.getContentSize();
    view.setBounds({ x: 0, y: top(), width: Math.max(100, w - PANEL), height: Math.max(100, h - top()) });
  };
  layout();
  win.on('resize', layout);
  if (MCP && !SHOW) view.webContents.setAudioMuted(true);

  // Links that open a new window open in the same view instead.
  view.webContents.setWindowOpenHandler(({ url }) => {
    view.webContents.loadURL(url);
    return { action: 'deny' };
  });

  const core = new Core({
    session: ses,
    webContents: view.webContents,
    downloadDir: process.env.DOWNLOADER_DIR || app.getPath('downloads'),
  });

  // A new top-level page starts a fresh list of videos.
  view.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) core.reset();
  });

  const history = view.webContents.navigationHistory;
  const state = () => ({
    url: view.webContents.getURL(),
    title: view.webContents.getTitle(),
    can_go_back: history.canGoBack(),
    can_go_forward: history.canGoForward(),
    can_reload: isWebUrl(view.webContents.getURL()) || view.webContents.getURL().startsWith('file:'),
    bookmarks: bookmarks ? bookmarks.list : null,
    bookmarked: !!bookmarks?.has(view.webContents.getURL()),
    videos: core.listVideos().map(publicVideo),
    downloads: core.listDownloads().map(publicDownload),
  });
  const push = () => {
    if (!win.isDestroyed()) win.webContents.send('state', state());
  };
  core.on('change', push);
  view.webContents.on('did-navigate', push);
  view.webContents.on('did-navigate-in-page', push);
  view.webContents.on('page-title-updated', push);
  view.webContents.on('did-stop-loading', push);

  // Back, forward and reload, from the buttons and from the keyboard:
  // Alt+Left, Alt+Right, F5, Ctrl+R. With the focus in the page they are caught
  // here, before the page sees them; in the window's own bar, by ui.js.
  const nav = {
    back: () => history.canGoBack() && history.goBack(),
    forward: () => history.canGoForward() && history.goForward(),
    reload: () => view.webContents.getURL() && view.webContents.reload(),
  };
  const shortcut = (e, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key;
    const only = (mod) => ['alt', 'control', 'shift', 'meta'].every((m) => !!input[m] === (m === mod));
    const action =
      only('alt') && key === 'ArrowLeft' ? 'back'
      : only('alt') && key === 'ArrowRight' ? 'forward'
      : (only(null) && key === 'F5') || (only('control') && key.toLowerCase() === 'r') ? 'reload'
      : null;
    if (!action) return;
    e.preventDefault();
    nav[action]();
  };
  view.webContents.on('before-input-event', shortcut);

  const normalizeUrl = (u) => (/^[a-z]+:/i.test(u) ? u : `https://${u}`);
  const api = {
    core,
    view,
    async openPage(url) {
      try {
        await view.webContents.loadURL(normalizeUrl(url));
      } catch (e) {
        // Aborted loads (e.g. a redirect) still leave a page open; real failures are reported.
        if (!/ERR_ABORTED/.test(e.message)) throw e;
      }
    },
    // A normal, visible browser window on the same profile, so the user can log
    // in by hand; the login (cookies) is then used by the agent's browser.
    loginWindow: null,
    showWindow(url) {
      if (SHOW) {
        win.show();
        win.focus();
        if (url) api.openPage(url).catch(() => {});
        return { opened: 'main window' };
      }
      if (!api.loginWindow || api.loginWindow.isDestroyed()) {
        api.loginWindow = new BrowserWindow({
          width: 1100,
          height: 800,
          title: 'Downloader: log in, then close this window',
          icon: ICON,
          webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
        });
        api.loginWindow.removeMenu();
        api.loginWindow.on('page-title-updated', (e) => e.preventDefault());
        api.loginWindow.on('closed', async () => {
          api.loginWindow = null;
          await ses.cookies.flushStore();
          // Reload the agent's page so it sees the new login.
          if (view.webContents.getURL().startsWith('http')) view.webContents.reload();
        });
      }
      api.loginWindow.loadURL(normalizeUrl(url || view.webContents.getURL() || 'about:blank')).catch(() => {});
      api.loginWindow.show();
      api.loginWindow.focus();
      return { opened: 'login window' };
    },
    isWindowOpen: () => !!api.loginWindow && !api.loginWindow.isDestroyed(),
    async closeWindow() {
      if (!api.isWindowOpen()) return false;
      const closed = new Promise((r) => api.loginWindow.once('closed', r));
      api.loginWindow.close();
      await closed;
      return true;
    },
    state,
    offscreen: !SHOW,
    lastFrame: () => lastFrame,
    publicVideo,
    publicDownload,
  };

  // Only the app's own UI may use its controls.
  const fromUi = (e) => e.sender === win.webContents && e.senderFrame?.url.startsWith('file:');
  // The address bar takes an address or search words; the MCP tool open_page takes addresses only.
  ipcMain.handle('navigate', (e, text) => {
    if (!fromUi(e)) return null;
    const url = addressOrSearch(text);
    return url ? api.openPage(url).catch((err) => ({ error: err.message })) : null;
  });
  ipcMain.handle('download', (e, id, quality) => {
    if (!fromUi(e)) return null;
    try {
      return publicDownload(core.download(id, { quality }));
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('state', (e) => (fromUi(e) ? state() : null));
  for (const action of ['back', 'forward', 'reload']) {
    ipcMain.handle(action, (e) => {
      if (fromUi(e)) nav[action]();
    });
  }
  // The star saves the page that is open (never a URL the UI sends).
  const bookmarksChanged = () => {
    layout();
    push();
  };
  ipcMain.handle('bookmark-toggle', (e) => {
    if (!fromUi(e) || !bookmarks) return;
    bookmarks.toggle(view.webContents.getURL(), view.webContents.getTitle());
    bookmarksChanged();
  });
  // Only saved http(s) pages open from the bookmarks bar.
  ipcMain.handle('bookmark-open', (e, url) => {
    if (!fromUi(e) || !bookmarks?.has(url) || !isWebUrl(url)) return;
    return api.openPage(url).catch((err) => ({ error: err.message }));
  });
  ipcMain.handle('bookmark-remove', (e, url) => {
    if (!fromUi(e) || !bookmarks) return;
    bookmarks.remove(url);
    bookmarksChanged();
  });

  await win.loadFile(path.join(here, 'ui', 'index.html'));
  push();

  if (MCP) await (await import('./mcp.js')).startMcp(api);
});

app.on('window-all-closed', () => app.quit());
// Write the cookies (logins) to disk before quitting.
let flushed = false;
app.on('before-quit', (e) => {
  if (flushed) return;
  e.preventDefault();
  flushed = true;
  session
    .fromPartition('persist:browser')
    .cookies.flushStore()
    .finally(() => app.quit());
});
