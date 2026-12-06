// Entry point. Two ways to run:
//   electron .          the window, for people
//   electron . --mcp    an MCP server on stdin/stdout, for agents (window hidden;
//                       add --show to watch what the agent does)

import { app, BrowserWindow, WebContentsView, session, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core } from './core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MCP = process.argv.includes('--mcp');
const SHOW = !MCP || process.argv.includes('--show');
const TOPBAR = 48;
const PANEL = 360;

// The agent gets its own profile so it can run next to the window app.
if (MCP) app.setPath('userData', path.join(app.getPath('appData'), 'downloader-agent'));
if (process.env.DOWNLOADER_PROFILE) app.setPath('userData', process.env.DOWNLOADER_PROFILE);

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
    webPreferences: { preload: path.join(here, 'preload.cjs') },
  });
  win.removeMenu();

  const ses = session.fromPartition('persist:browser');
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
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
  const layout = () => {
    const [w, h] = win.getContentSize();
    view.setBounds({ x: 0, y: TOPBAR, width: Math.max(100, w - PANEL), height: Math.max(100, h - TOPBAR) });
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

  const state = () => ({
    url: view.webContents.getURL(),
    title: view.webContents.getTitle(),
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
    state,
    offscreen: !SHOW,
    lastFrame: () => lastFrame,
    publicVideo,
    publicDownload,
  };

  ipcMain.handle('navigate', (_e, url) => api.openPage(url).catch((e) => ({ error: e.message })));
  ipcMain.handle('download', (_e, id, quality) => {
    try {
      return publicDownload(core.download(id, { quality }));
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('state', () => state());

  await win.loadFile(path.join(here, 'ui', 'index.html'));
  push();

  if (MCP) await (await import('./mcp.js')).startMcp(api);
});

app.on('window-all-closed', () => app.quit());
