// Entry point. Three ways to run:
//   electron .               the window, for people
//   electron . --mcp         an MCP server on stdin/stdout, for agents (window hidden;
//                            add --show to watch what the agent does)
//   electron . get|list ...  the command line, for agents that prefer a shell (cli.js)

import { app, BrowserWindow, WebContentsView, session, ipcMain, dialog, nativeTheme, Notification, shell, clipboard } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core } from './core.js';
import { addressOrSearch, SEARCH_URL } from './address.js';
import { Bookmarks, isWebUrl } from './bookmarks.js';
import { AdBlock, siteOf } from './adblock.js';
import { Settings, settingsFile } from './settings.js';
import { userName } from './names.js';
import { DownloadHistory, PageHistory, downloadsFile, historySite } from './history.js';
import { frameOfFile, mediaDuration } from './frames.js';
import { watchClicks, lastClick, judgePopup, isAdPopup } from './popups.js';
import { parseCli, runCli, agentCommand } from './cli.js';
import { agentLines } from './agents.js';
import { Updates } from './update.js';
import sandbox from './sandbox.cjs';

const { inContainer, sandboxOff, processOutsideSandbox, CONTAINER_ENV, CONTAINER_LINE } = sandbox;

const here = path.dirname(fileURLToPath(import.meta.url));
// The command line (get, list, help): parsed first, so a usage error or help
// exits before any window exists. It runs as the agent does (hidden, the
// agent's profile), so MCP below means "an agent drives the app".
const CLI = parseCli(process.argv.slice(process.defaultApp ? 2 : 1));
const MCP = process.argv.includes('--mcp') || !!CLI;
const SHOW = !MCP || process.argv.includes('--show');
const TABS = MCP ? 0 : 36; // the tab strip, above the address bar (the agent has one page, no strip)
const TOPBAR = 48;
const BOOKMARKS_BAR = 28; // shown under the top bar only when something is saved
const PANEL = 360;
const ICON = path.join(here, 'icon.png');
const SUGGEST_ROW = 46; // one suggestion under the address bar (suggest.html)
const SUGGEST_PAD = 14; // the popup's margin and padding, for its shadow

// The settings file is shared by the window and the agent (settings.js); it is
// found before the agent moves to its own profile folder.
const SETTINGS_FILE = settingsFile(app.getPath('appData'));
// The agent gets its own profile so it can run next to the window app.
if (MCP) app.setPath('userData', path.join(app.getPath('appData'), 'downloader-agent'));
if (process.env.DOWNLOADER_PROFILE) app.setPath('userData', process.env.DOWNLOADER_PROFILE);

// Every page runs in Chromium's sandbox, with no access to Node.js or the computer.
app.enableSandbox();
// Started with no screen (start.cjs): no GPU either.
if (app.commandLine.getSwitchValue('ozone-platform') === 'headless') app.disableHardwareAcceleration();


// The app never opens pages without the sandbox (sandbox.cjs): it refuses every
// way to turn it off that it can see. The AppImage's launcher adds --no-sandbox
// by itself where the system blocks the sandbox (Ubuntu 24.04 and later,
// through AppArmor); the .deb installs a profile that allows it. The one
// exception is DOWNLOADER_IN_CONTAINER=1, for an agent in a throwaway
// container: it lets the sandbox be off. Chromium's sandbox must be off before
// Chromium starts, which this code is too late for, so the source's launchers
// (bin/) set ELECTRON_DISABLE_SANDBOX for it; a built app needs --no-sandbox.
const CONTAINER = inContainer();
function refuse(msg) {
  // stderr directly: the command line silences console.error below.
  if (MCP) process.stderr.write(`${msg}\n`);
  else dialog.showErrorBox('Downloader cannot start safely', msg);
  app.exit(1);
}
const refusal = (how) =>
  how === '--no-sandbox'
    ? "Downloader opens web pages only inside Chromium's sandbox, and this system blocks the sandbox for this copy of the app " +
      '(Ubuntu 24.04 and later do this for AppImages). Install the .deb instead: it sets the sandbox up.'
    : `Downloader opens web pages only inside Chromium's sandbox, and ${how} turns it off. Start it without that.`;
const sandboxOffBy = sandboxOff(process.argv, process.env, (s) => app.commandLine.hasSwitch(s));
const OFF_IN_CONTAINER = CONTAINER && !!sandboxOffBy;
if (CONTAINER && !MCP)
  refuse(`${CONTAINER_ENV}=1 is only for an agent (--mcp, get, list) in a throwaway container; the window always runs in Chromium's sandbox.`);
else if (OFF_IN_CONTAINER) process.stderr.write(`${CONTAINER_LINE}\n`);
else if (sandboxOffBy) refuse(refusal(sandboxOffBy));

// Any other way (Linux): a blank page's process must be in the sandbox before
// the app opens anything. About 30 ms.
async function sandboxHolds() {
  if (process.platform !== 'linux' || OFF_IN_CONTAINER) return true;
  const probe = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  let gap;
  try {
    await probe.webContents.loadURL('about:blank');
    gap = processOutsideSandbox(probe.webContents.getOSProcessId());
  } finally {
    probe.webContents.close();
  }
  if (gap) refuse(refusal(`something in how it was started (its page process has ${gap})`));
  return !gap;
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
// The command line prints only its result: no logs (DOWNLOADER_DEBUG keeps
// them), and Chromium's own only when fatal.
if (CLI && !process.env.DOWNLOADER_DEBUG) {
  console.error = console.warn = () => {};
  app.commandLine.appendSwitch('log-level', '3');
  // Its hidden page needs no GPU, and the GPU process logs before log-level applies.
  app.disableHardwareAcceleration();
}

// The list comes main video first; `main` marks it.
function publicVideo(v, i) {
  return {
    id: v.id,
    main: i === 0,
    kind: v.kind,
    can_download: v.canDownload,
    reason: v.reason,
    protection: v.protection,
    quality: v.quality ?? null,
    qualities: v.qualities ? v.qualities.map((q) => q.label) : null,
    name: v.name ?? null,
    ext: v.ext ?? null,
    default_quality: v.defaultQuality ?? null,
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
    name: path.basename(d.file),
    folder: path.dirname(d.file),
    folder_created: !!d.folderCreated,
    error: d.error,
    // What the card says besides the state: a retry under way, or that it started over.
    note: d.retry || d.note || null,
  };
}

const normalizeUrl = (u) => (/^[a-z]+:/i.test(u) ? u : `https://${u}`);

async function openPage(tab, url) {
  try {
    await tab.wc.loadURL(normalizeUrl(url));
  } catch (e) {
    // Aborted loads (e.g. a redirect) still leave a page open; real failures are reported.
    if (!/ERR_ABORTED/.test(e.message)) throw e;
  }
}

// The app's background, light and dark. An empty tab shows it too; a tab with
// a page keeps white under it, like a browser: a page that sets no background
// of its own shows the view's color, and its black text needs white.
const BACKGROUND = { light: '#ffffff', dark: '#18181b' };
const background = () => BACKGROUND[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];
const tabBackground = (wc) => (wc.getURL() ? '#ffffff' : background());

app.whenReady().then(async () => {
  // First: the start-up check below opens a page in this session too.
  lockDown(session.defaultSession);
  if (!(await sandboxHolds())) return;
  const settings = new Settings(SETTINGS_FILE, { downloads: app.getPath('downloads'), envDir: process.env.DOWNLOADER_DIR });
  // Appearance: System, Light or Dark, for the app's own UI and for pages
  // (their prefers-color-scheme).
  nativeTheme.themeSource = settings.get().theme;
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: SHOW,
    backgroundColor: background(),
    title: 'Downloader',
    icon: ICON,
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  // Closing the window quits, also while a hidden page (YouTube) is still open.
  win.on('closed', () => app.quit());
  // The app's own UI never leaves its local page (it has the app's controls).
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const ses = session.fromPartition('persist:browser');
  lockDown(ses);
  // The ad blocker, on by default; the sites where it is off are in the profile folder.
  const adblock = new AdBlock(path.join(app.getPath('userData'), 'adblock.json'), () => settings.get().adblock);
  adblock.attach(ses);
  // A hidden page on the same profile, for YouTube: its player plays the video
  // there (sound off) while the app keeps what it receives (youtube.js). The
  // person's own tab is left as it is.
  const openHidden = async () => {
    const w = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, offscreen: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
    });
    w.webContents.setAudioMuted(true);
    w.webContents.setFrameRate(10);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    return { wc: w.webContents, close: () => !w.isDestroyed() && w.destroy() };
  };
  const core = new Core({
    session: ses,
    settings: () => {
      const s = settings.get();
      return { folder: settings.folder(), quality: s.quality, parallel: s.parallel };
    },
    openHidden,
    thumbnails: SHOW,
    // Unfinished downloads come back paused after a restart; the window and an
    // agent keep separate lists, also when they share a profile folder.
    // The command line keeps none: it finishes or cancels its own download.
    store: CLI ? null : path.join(app.getPath('userData'), MCP ? 'unfinished-agent.json' : 'unfinished.json'),
  });

  // History (history.js). Downloads: one list for the window and the agent, in a
  // file next to settings.json. Pages and searches: the window's own, in its
  // profile folder; the agent keeps none (its browsing is not the person's).
  const downloadHistory = new DownloadHistory(downloadsFile(SETTINGS_FILE));
  // History's work still running (a frame and the length from the saved file),
  // so the command line can wait for it before it exits.
  const historyWork = new Set();
  const track = (p) => {
    historyWork.add(p);
    p.finally(() => historyWork.delete(p));
  };
  // A new version (update.js): the window only; the agent and the command line never ask.
  const updates = MCP ? null : new Updates(path.join(app.getPath('userData'), 'update.json'), app.getVersion());
  const pageHistory = MCP ? null : new PageHistory(path.join(app.getPath('userData'), 'pages.json'), () => settings.get());
  // Every finished download, when History is on. Its thumbnail: the card's,
  // else one frame of the saved file (the agent's cards have no pictures).
  core.on('download-finished', (dl) => {
    if (dl.state !== 'done' || !settings.get().history) return;
    let entry;
    try {
      entry = downloadHistory.add(
        {
          file: dl.file,
          name: path.basename(dl.file),
          folder: path.dirname(dl.file),
          site: historySite(dl.pageUrl || ''),
          page_url: dl.pageUrl,
          page_title: dl.pageTitle,
          quality: dl.quality && dl.quality !== 'default' ? dl.quality : null,
          size: dl.bytes || null,
          duration_s: dl.duration ? Math.round(dl.duration * 10) / 10 : null,
          kind: dl.kind,
          by: MCP ? 'agent' : 'window',
          started_at: dl.startedAt,
          finished_at: dl.finishedAt,
        },
        dl.thumb
      );
    } catch (e) {
      return console.error('[history] could not save the download:', e.message);
    }
    // What the page didn't tell: a frame and the length, from the saved file.
    if (!entry.thumb)
      track(
        frameOfFile(dl.file)
          .then((thumb) => downloadHistory.update(entry.id, { thumb }))
          .catch((e) => process.env.DOWNLOADER_DEBUG && console.error('[history] no frame for', dl.file, e.message))
      );
    if (!entry.duration_s) track(mediaDuration(dl.file).then((s) => s && downloadHistory.update(entry.id, { duration_s: s })).catch(() => {}));
  });

  // The site's icon on each card: the icon a page names (or its /favicon.ico),
  // fetched once per site like a browser does for its tabs, kept in memory.
  // Only for the window's cards (the hidden agent shows none).
  const icons = new Map(); // host -> data: URL, or null when there is none / still loading
  const pageIcons = new Map(); // host -> the icon addresses its page named
  const iconFor = (pageUrl) => {
    let host;
    try {
      host = new URL(pageUrl).host;
    } catch {
      return null;
    }
    if (!SHOW || !/^https?:/.test(pageUrl)) return null;
    if (!icons.has(host)) {
      icons.set(host, null);
      const tries = [...(pageIcons.get(host) || []), new URL('/favicon.ico', pageUrl).href];
      core
        .fetchIcon(tries, pageUrl)
        .then((data) => {
          if (!data) return;
          icons.set(host, data);
          push();
        })
        .catch(() => {});
    }
    return icons.get(host) ? host : null;
  };

  // The person's bookmarks, in the window's profile folder. The agent (--mcp)
  // has none: its window shows no star and no bookmarks bar.
  const bookmarks = MCP ? null : new Bookmarks(path.join(app.getPath('userData'), 'bookmarks.json'));
  const top = () => TABS + TOPBAR + (bookmarks?.list.length ? BOOKMARKS_BAR : 0);

  // The suggestions under the address bar (the window only; set up below).
  const popup = MCP
    ? null
    : new WebContentsView({ webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  let suggestions = [];
  function hideSuggestions() {
    suggestions = [];
    if (popup?.getVisible()) popup.setVisible(false);
  }

  // Tabs: one page view each, all on the same browser profile (cookies, logins).
  // The agent (--mcp) has exactly one, and no tab strip.
  const tabs = [];
  let current = null;
  let nextTab = 1;
  const bounds = () => {
    const [w, h] = win.getContentSize();
    return { x: 0, y: top(), width: Math.max(100, w - PANEL), height: Math.max(100, h - top()) };
  };
  const layout = () => {
    const b = bounds();
    for (const t of tabs) t.view.setBounds(b);
  };
  win.on('resize', layout);

  const tabState = (t) => ({
    id: t.id,
    title: t.wc.getTitle() || t.wc.getURL() || 'New tab',
    url: t.wc.getURL(),
    loading: t.wc.isLoading(),
    active: t === current,
  });
  const state = () => {
    const wc = current.wc;
    const history = wc.navigationHistory;
    const listed = core.listVideos(wc);
    return {
      url: wc.getURL(),
      blank: isBlank(current),
      title: wc.getTitle(),
      can_go_back: history.canGoBack(),
      can_go_forward: history.canGoForward(),
      can_reload: isWebUrl(wc.getURL()) || wc.getURL().startsWith('file:'),
      bookmarks: bookmarks ? bookmarks.list : null,
      bookmarked: !!bookmarks?.has(wc.getURL()),
      ad_blocking: { site: siteOf(wc.getURL()), on: adblock.isOn(wc.getURL()) },
      // The last pop-up this tab's page was refused (popups.js), until it opens another page.
      popup_blocked: current.blocked ? { url: current.blocked.url, count: current.blocked.count } : null,
      videos: listed.map((v, i) => publicVideo({ ...v, defaultQuality: core.defaultQuality(v), name: core.defaultName(v), ext: core.extension(v) }, i)),
      // For the window's cards: whether a video has a thumbnail, and its site's
      // icon (both fetched by id with the thumbnail / site-icon calls).
      cards: Object.fromEntries(listed.map((v) => [v.id, { thumb: !!v.thumb, icon: iconFor(v.pageUrl) }])),
      can_clear: listed.length > 0 || core.listDownloads().some((d) => ['done', 'failed', 'cancelled'].includes(d.state)),
      downloads: core.listDownloads().map(publicDownload),
      tabs: MCP ? null : tabs.map(tabState),
      tab: current.id,
      settings: settings.public(),
      // History's lists are fetched when they change (history-downloads, history-pages).
      history_rev: { downloads: downloadHistory.rev, pages: pageHistory?.rev ?? 0 },
      version: app.getVersion(),
      // A newer release than this one, until its note is closed (or the check turned off).
      update: updates?.offer && settings.get().updates ? { version: updates.offer.version, url: updates.offer.url } : null,
    };
  };
  const push = () => {
    if (!win.isDestroyed() && current) win.webContents.send('state', state());
  };
  core.on('change', push);
  downloadHistory.on('change', push);
  pageHistory?.on('change', push);

  // A changed setting (here, or by the other app in the same file) applies at once.
  const applySettings = () => {
    nativeTheme.themeSource = settings.get().theme;
    win.setBackgroundColor(background());
    for (const t of tabs) t.view.setBackgroundColor(tabBackground(t.wc));
    core.startWaiting(); // more downloads may run at once now
    push();
  };
  settings.on('change', applySettings);

  // Once per start, when "Check for new versions" is on (also if it is turned on later).
  const checkUpdates = () => {
    if (!updates || updates.checked || !settings.get().updates) return;
    updates.check((line) => process.env.DOWNLOADER_DEBUG && console.error(`[update] ${line}`)).then((show) => show && push());
  };
  settings.on('change', checkUpdates);
  nativeTheme.on('updated', applySettings);

  // A notification when a download is done (Settings, on by default). Only the
  // window's: an agent hears it from download_status. A click shows the file in
  // its folder. "[notify]" goes to stderr, so the tests see it was sent.
  const notes = new Set();
  core.on('download-finished', (dl) => {
    if (MCP || dl.state !== 'done' || !settings.get().notify) return;
    if (!Notification.isSupported()) return console.error('[notify] not supported on this desktop');
    const n = new Notification({ title: 'Download finished', body: path.basename(dl.file), icon: ICON });
    notes.add(n); // kept, so its click still works later
    n.on('click', () => shell.showItemInFolder(dl.file));
    n.on('close', () => notes.delete(n));
    n.on('show', () => console.error('[notify] shown by the desktop'));
    n.show();
    console.error(`[notify] Download finished: ${dl.file}`);
  });

  // Back, forward and reload act on the tab in front.
  const nav = {
    back: () => current.wc.navigationHistory.canGoBack() && current.wc.navigationHistory.goBack(),
    forward: () => current.wc.navigationHistory.canGoForward() && current.wc.navigationHistory.goForward(),
    reload: () => current.wc.getURL() && current.wc.reload(),
    newTab: () => newTab(),
    closeTab: () => closeTab(current),
    nextTab: () => selectTab(tabs[(tabs.indexOf(current) + 1) % tabs.length]),
    prevTab: () => selectTab(tabs[(tabs.indexOf(current) - 1 + tabs.length) % tabs.length]),
  };
  // The keyboard: Alt+Left, Alt+Right, F5, Ctrl+R; in the window also Ctrl+T,
  // Ctrl+W, Ctrl+Tab and Ctrl+Shift+Tab. With the focus in a page they are
  // caught here, before the page sees them; in the window's own bar, by ui.js.
  const shortcut = (e, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key;
    const only = (...mods) => ['alt', 'control', 'shift', 'meta'].every((m) => !!input[m] === mods.includes(m));
    const lower = key.toLowerCase();
    const action =
      only('alt') && key === 'ArrowLeft' ? 'back'
      : only('alt') && key === 'ArrowRight' ? 'forward'
      : (only() && key === 'F5') || (only('control') && lower === 'r') ? 'reload'
      : MCP ? null
      : only('control') && lower === 't' ? 'newTab'
      : only('control') && lower === 'w' ? 'closeTab'
      : only('control') && key === 'Tab' ? 'nextTab'
      : only('control', 'shift') && key === 'Tab' ? 'prevTab'
      : null;
    if (!action) return;
    e.preventDefault();
    nav[action]();
  };

  // A new tab with no page yet: the window shows its start page there instead
  // (#start in ui/index.html, under the page views). The agent has none.
  const isBlank = (t) => !MCP && !t.opened && !t.wc.getURL();

  // Only the tab in front is shown.
  function selectTab(tab) {
    if (!tab || tab.wc.isDestroyed()) return;
    current = tab;
    hideSuggestions();
    for (const t of tabs) t.view.setVisible(t === tab && !isBlank(t));
    core.setActive(tab.wc);
    if (tab.wc.getURL()) tab.wc.focus();
    push();
  }

  function createTab() {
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
    const wc = view.webContents;
    // lastInput: the last mouse or key press in the page; usedClick: the click
    // that already opened a tab; blocked: the last pop-up refused (the note).
    const tab = { id: nextTab++, view, wc, lastInput: 0, usedClick: 0, blocked: null, popups: Promise.resolve() };
    view.setBackgroundColor(tabBackground(wc));
    wc.on('did-start-navigation', (e) => e.isMainFrame && view.setBackgroundColor('#ffffff')); // a page is coming
    wc.on('did-start-navigation', (e) => {
      if (!e.isMainFrame || tab.opened) return;
      tab.opened = true;
      view.setVisible(tab === current);
      push();
    });
    view.setVisible(false);
    win.contentView.addChildView(view);
    view.setBounds(bounds());
    core.addPage(wc);
    watchClicks(wc);
    tabs.push(tab);
    if (MCP && !SHOW) wc.setAudioMuted(true);

    // A link or script that opens a new window: popups.js decides (pop-up and
    // pop-under ads stay shut); in the window it opens as a new tab (a middle
    // or Ctrl+click one behind this one), the agent's single page opens it in
    // place. Electron's own window is always refused. One at a time per tab, so
    // one click opens at most one tab.
    wc.on('input-event', (_e, input) => {
      if (['mouseDown', 'keyDown', 'rawKeyDown'].includes(input.type)) tab.lastInput = Date.now();
    });
    wc.setWindowOpenHandler(({ url, disposition }) => {
      tab.popups = tab.popups.then(() => handlePopup(tab, url, disposition)).catch((e) => console.error('[popup]', e.message));
      return { action: 'deny' };
    });

    // A new top-level page starts a fresh list of videos for this tab, and drops its pop-up note.
    wc.on('did-start-navigation', (e) => {
      if (!e.isMainFrame || e.isSameDocument) return;
      core.reset(wc);
      tab.blocked = null;
    });
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) wc.on(ev, push);
    // Pages opened in the window's tabs go to its page history (Settings:
    // "Remember pages I visit"; a search results page counts as a search).
    if (pageHistory) {
      wc.on('did-navigate', (_e, url) => pageHistory.visit(url, wc.getTitle()));
      wc.on('did-navigate-in-page', (_e, url, isMainFrame) => isMainFrame && pageHistory.visit(url, wc.getTitle()));
      wc.on('page-title-updated', (_e, title) => pageHistory.retitle(wc.getURL(), title));
    }
    wc.on('did-start-navigation', (e) => e.isMainFrame && !e.isSameDocument && tab === current && hideSuggestions());
    // The icons the page names, for its cards.
    wc.on('page-favicon-updated', (_e, urls) => {
      try {
        const host = new URL(wc.getURL()).host;
        pageIcons.set(host, urls.filter((u) => /^(https?|data):/.test(u)).slice(0, 4));
        if (icons.has(host) && !icons.get(host)) icons.delete(host); // try again with them
        push();
      } catch {}
    });
    wc.on('before-input-event', shortcut);
    return tab;
  }

  // Every pop-up refused since the start: how many and the last one (for the agent's click).
  let refused = { count: 0, url: null };
  // A page tries to open a new tab or window (popups.js decides).
  async function handlePopup(tab, url, disposition) {
    const page = tab.wc.getURL();
    const shield = adblock.isOn(page);
    const allowed = adblock.popupsAllowed(page);
    const asks = isWebUrl(url) && shield && !allowed;
    const click = asks ? await lastClick(tab.wc).catch(() => null) : null;
    if (tab.wc.isDestroyed()) return;
    const v = judgePopup({ url, pageUrl: page, shield, allowed, click, input: tab.lastInput, used: tab.usedClick, ad: asks && isAdPopup(url, page) });
    if (process.env.DOWNLOADER_DEBUG) console.error('[popup]', v.allow ? 'allowed' : 'blocked', `(${v.reason})`, disposition, url.slice(0, 160), JSON.stringify(click));
    if (v.allow) {
      if (v.at) tab.usedClick = v.at;
      if (MCP) return void tab.wc.loadURL(url).catch(() => {});
      openPage(newTab({ focusBar: false, front: disposition !== 'background-tab' }), url).catch(() => {});
      return;
    }
    console.error(`[popup] blocked (${v.reason}): ${url.slice(0, 200)}`);
    if (!isWebUrl(url)) return;
    tab.blocked = { url, reason: v.reason, count: (tab.blocked?.count ?? 0) + 1 };
    refused = { count: refused.count + 1, url };
    push();
  }

  // A new empty tab, in front unless front is false; the address bar takes the focus.
  function newTab({ focusBar = true, front = true } = {}) {
    const tab = createTab();
    if (!front) {
      push();
      return tab;
    }
    selectTab(tab);
    if (focusBar && !win.isDestroyed()) {
      win.webContents.focus();
      win.webContents.send('focus-address');
    }
    return tab;
  }

  // Closing a tab never stops its downloads. The last tab leaves an empty one.
  function closeTab(tab) {
    const i = tabs.indexOf(tab);
    if (i < 0) return;
    tabs.splice(i, 1);
    win.contentView.removeChildView(tab.view);
    core.removePage(tab.wc);
    tab.wc.close();
    if (!tabs.length) newTab();
    else if (tab === current) selectTab(tabs[Math.min(i, tabs.length - 1)]);
    else push();
  }

  const first = createTab();
  selectTab(first);
  // Last painted frame of the agent's page, for screenshots in offscreen mode.
  let lastFrame = null;
  if (!SHOW) {
    first.wc.setFrameRate(10);
    first.wc.on('paint', (_e, _dirty, image) => (lastFrame = image));
  }

  const api = {
    core,
    // The tab in front (the agent's only page).
    get view() {
      return current.view;
    },
    openPage: (url) => openPage(current, url),
    // Before the app exits by itself (the command line): History's work done,
    // the logins written.
    async settle() {
      await Promise.race([Promise.allSettled([...historyWork]), new Promise((r) => setTimeout(r, 15000))]);
      await ses.cookies.flushStore().catch(() => {});
    },
    // How an agent starts this copy of the app (the Settings card shows it).
    agentCommand: () => agentCommand(here),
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
          if (current.wc.getURL().startsWith('http')) current.wc.reload();
        });
      }
      api.loginWindow.loadURL(normalizeUrl(url || current.wc.getURL() || 'about:blank')).catch(() => {});
      api.loginWindow.show();
      api.loginWindow.focus();
      return { opened: 'login window' };
    },
    // The ad blocker for one site (default: the page that is open). The page
    // reloads when it is on that site, so the change shows.
    setAdBlocking(site, on) {
      const url = current.wc.getURL();
      const changed = adblock.set(site || url, on);
      if (siteOf(url) === changed) current.wc.reload();
      push();
      return { site: changed, on: adblock.isOn(changed), off_sites: [...adblock.off].sort() };
    },
    refusedPopups: () => refused,
    adBlocking: () => ({ site: siteOf(current.wc.getURL()), on: adblock.isOn(current.wc.getURL()) }),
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
    // The download history, newest first, for list_downloads.
    history: (limit) => ({
      history_on: settings.get().history,
      downloads: downloadHistory.entries(limit).map((e) => ({
        name: e.name,
        file: e.file,
        folder: e.folder,
        exists: !e.missing,
        site: e.site || null,
        page_url: e.page_url || null,
        page_title: e.page_title || null,
        quality: e.quality || null,
        size_mb: e.size ? Math.round((e.size / 1048576) * 10) / 10 : null,
        duration_s: e.duration_s ?? null,
        by: e.by,
        finished_at: e.finished_at,
      })),
    }),
  };

  // Only the app's own UI may use its controls.
  const fromUi = (e) => e.sender === win.webContents && e.senderFrame?.url.startsWith('file:');
  // The address bar takes an address or search words; the MCP tool open_page takes addresses only.
  ipcMain.handle('navigate', (e, text) => {
    if (!fromUi(e)) return null;
    hideSuggestions();
    const url = addressOrSearch(text);
    // Search words go to the page history as a search ("Remember my searches").
    if (url && pageHistory && url.startsWith(SEARCH_URL) && url !== String(text).trim()) pageHistory.search(text);
    return url ? api.openPage(url).catch((err) => ({ error: err.message })) : null;
  });
  ipcMain.handle('download', (e, id, quality, name) => {
    if (!fromUi(e)) return null;
    try {
      return publicDownload(core.download(id, { quality, name: typeof name === 'string' ? name : undefined }));
    } catch (e) {
      return { error: e.message };
    }
  });
  // Pause, resume (also Retry and "Start now") and cancel, from a card or History.
  ipcMain.handle('download-control', (e, id, action) => {
    if (!fromUi(e) || !['pause', 'resume', 'cancel'].includes(action)) return null;
    try {
      return publicDownload(core[action](String(id)));
    } catch (err) {
      return { error: err.message };
    }
  });
  ipcMain.handle('state', (e) => (fromUi(e) ? state() : null));
  // A card's pictures: the video's thumbnail and its site's icon (data: URLs).
  ipcMain.handle('thumbnail', (e, id) => (fromUi(e) ? (core.videos.get(id)?.thumb ?? null) : null));
  ipcMain.handle('site-icon', (e, host) => (fromUi(e) ? (icons.get(host) ?? null) : null));
  // The bottom bar: open the download folder (created if missing), clear the list.
  // DOWNLOADER_NO_OPEN=1 (the tests) only says which folder it would open.
  ipcMain.handle('open-folder', async (e) => {
    if (!fromUi(e)) return null;
    const dir = settings.folder();
    fs.mkdirSync(dir, { recursive: true });
    console.error(`[open-folder] ${dir}`);
    if (process.env.DOWNLOADER_NO_OPEN !== '1') {
      const err = await shell.openPath(dir);
      if (err) return { error: err };
    }
    return { folder: dir };
  });
  // The name a file will get from what the person typed on a card.
  ipcMain.handle('safe-name', (e, name, ext) => (fromUi(e) ? userName(String(name ?? ''), typeof ext === 'string' ? ext : '') : null));
  ipcMain.handle('clear-list', (e) => {
    if (fromUi(e)) core.clear(current.wc);
  });
  for (const action of ['back', 'forward', 'reload', 'newTab', 'closeTab', 'nextTab', 'prevTab']) {
    ipcMain.handle(action, (e) => {
      // The agent's window has one page: no tab actions there.
      if (fromUi(e) && (!MCP || ['back', 'forward', 'reload'].includes(action))) nav[action]();
    });
  }
  // The tab strip names tabs by their number; nothing else.
  const tabById = (id) => tabs.find((t) => t.id === id);
  ipcMain.handle('tab-select', (e, id) => {
    if (fromUi(e)) selectTab(tabById(id));
  });
  ipcMain.handle('tab-close', (e, id) => {
    if (fromUi(e) && !MCP && tabById(id)) closeTab(tabById(id));
  });
  // The star saves the page that is open (never a URL the UI sends).
  const bookmarksChanged = () => {
    layout();
    push();
  };
  ipcMain.handle('bookmark-toggle', (e) => {
    if (!fromUi(e) || !bookmarks) return;
    bookmarks.toggle(current.wc.getURL(), current.wc.getTitle());
    bookmarksChanged();
  });
  // Only saved http(s) pages open from the bookmarks bar.
  ipcMain.handle('bookmark-open', (e, url) => {
    if (!fromUi(e) || !bookmarks?.has(url) || !isWebUrl(url)) return;
    return api.openPage(url).catch((err) => ({ error: err.message }));
  });
  // The shield turns the ad blocker off (or back on) for the site that is open, and reloads it.
  // The "Pop-up blocked" note: open the refused one in a new tab, allow pop-ups
  // on this site for good (and open it), or close the note.
  ipcMain.handle('popup', (e, action) => {
    const tab = current;
    if (!fromUi(e) || !tab.blocked || !['open', 'allow', 'dismiss'].includes(action)) return;
    const { url } = tab.blocked;
    tab.blocked = null;
    if (action === 'allow') adblock.allowPopups(tab.wc.getURL());
    if (action === 'dismiss' || !isWebUrl(url)) return push();
    if (MCP) return void tab.wc.loadURL(url).catch(() => {});
    openPage(newTab({ focusBar: false }), url).catch(() => {});
  });
  // The "new version" note: Download opens the release page in the system's
  // browser (DOWNLOADER_NO_OPEN=1, the tests: only "[open-url] <url>" on
  // stderr); close hides it for this version, also after a restart.
  ipcMain.handle('update', async (e, action) => {
    if (!fromUi(e) || !updates?.offer || !['open', 'dismiss'].includes(action)) return;
    if (action === 'dismiss') {
      updates.dismiss();
      return push();
    }
    console.error(`[open-url] ${updates.offer.url}`);
    if (process.env.DOWNLOADER_NO_OPEN !== '1') await shell.openExternal(updates.offer.url).catch(() => {});
  });
  ipcMain.handle('adblock-toggle', (e) => {
    const url = current.wc.getURL();
    if (!fromUi(e) || !siteOf(url)) return;
    api.setAdBlocking(url, !adblock.isOn(url));
  });
  // Settings: the window's Settings view changes them. folder takes an
  // absolute path (or null for the default); "Change…" sends the folder picked
  // in the system's dialog through the same path (settings-pick-folder).
  ipcMain.handle('settings-set', (e, patch) => {
    if (!fromUi(e) || !patch || typeof patch !== 'object') return null;
    const allowed = Object.fromEntries(Object.entries(patch).filter(([k]) => ['theme', 'quality', 'parallel', 'notify', 'adblock', 'history', 'pages', 'searches', 'updates', 'folder'].includes(k)));
    if (settings.envDir) delete allowed.folder; // DOWNLOADER_DIR wins for this run
    settings.set(allowed);
    return settings.public();
  });
  ipcMain.handle('settings-pick-folder', async (e) => {
    if (!fromUi(e) || settings.envDir) return null;
    const r = await dialog.showOpenDialog(win, { title: 'Download folder', defaultPath: settings.folder(), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return settings.public();
    settings.set({ folder: r.filePaths[0] });
    return settings.public();
  });
  // Settings, "Use from an agent": the lines with this copy's command; Copy.
  ipcMain.handle('agent-setup', (e) => {
    if (!fromUi(e)) return null;
    const command = api.agentCommand();
    return { command, lines: agentLines(command) };
  });
  ipcMain.handle('copy-text', (e, text) => {
    if (!fromUi(e) || typeof text !== 'string') return null;
    clipboard.writeText(text);
    return text;
  });
  ipcMain.handle('bookmark-remove', (e, url) => {
    if (!fromUi(e) || !bookmarks) return;
    bookmarks.remove(url);
    bookmarksChanged();
  });

  // --- History: the view in the panel ---
  // The UI names entries by id; the paths come from the history file.
  const NO_OPEN = process.env.DOWNLOADER_NO_OPEN === '1';
  const publicEntry = (e) => ({
    id: e.id,
    name: e.name,
    file: e.file,
    folder: e.folder,
    site: e.site || null,
    page_url: e.page_url || null,
    page_title: e.page_title || null,
    quality: e.quality || null,
    size_mb: e.size ? Math.round((e.size / 1048576) * 10) / 10 : null,
    duration_s: e.duration_s ?? null,
    by: e.by,
    finished_at: e.finished_at,
    thumb: !!e.thumb,
    missing: !!e.missing,
  });
  ipcMain.handle('history-downloads', (e) => (fromUi(e) ? { on: settings.get().history, entries: downloadHistory.entries().map(publicEntry) } : null));
  ipcMain.handle('history-thumb', (e, id) => (fromUi(e) ? downloadHistory.thumb(String(id)) : null));
  // A click opens the file with the system's player; DOWNLOADER_NO_OPEN=1 (the
  // tests) only writes "[open-file] <path>" (and "[show-file]") to stderr.
  ipcMain.handle('history-open', async (e, id) => {
    const entry = fromUi(e) && downloadHistory.get(String(id));
    if (!entry) return null;
    if (!fs.existsSync(entry.file)) return { error: 'missing' };
    console.error(`[open-file] ${entry.file}`);
    if (!NO_OPEN) {
      const err = await shell.openPath(entry.file);
      if (err) return { error: err };
    }
    return { file: entry.file };
  });
  ipcMain.handle('history-show', (e, id) => {
    const entry = fromUi(e) && downloadHistory.get(String(id));
    if (!entry) return null;
    if (!fs.existsSync(entry.file)) return { error: 'missing' };
    console.error(`[show-file] ${entry.file}`);
    if (!NO_OPEN) shell.showItemInFolder(entry.file);
    return { file: entry.file };
  });
  ipcMain.handle('history-remove', (e, id) => (fromUi(e) ? downloadHistory.remove(String(id)) : null));
  ipcMain.handle('history-clear', (e) => (fromUi(e) ? downloadHistory.clear() : null));
  // Pages and searches (the window only).
  ipcMain.handle('history-pages', (e, filter) => {
    if (!fromUi(e) || !pageHistory) return null;
    const s = settings.get();
    return { pages_on: s.pages, searches_on: s.searches, ...pageHistory.entries({ filter: typeof filter === 'string' ? filter : '' }) };
  });
  // A click opens the page again (a search runs again) in the tab in front.
  ipcMain.handle('history-page-open', (e, id) => {
    const entry = fromUi(e) && pageHistory?.get(String(id));
    if (!entry || !isWebUrl(entry.url)) return null;
    return api.openPage(entry.url).catch((err) => ({ error: err.message }));
  });
  ipcMain.handle('history-page-remove', (e, id) => {
    if (fromUi(e) && pageHistory) pageHistory.remove(String(id));
  });
  const SPANS = { hour: 3600e3, day: 24 * 3600e3, all: null };
  ipcMain.handle('history-pages-clear', (e, span) => (fromUi(e) && pageHistory && span in SPANS ? pageHistory.clear(SPANS[span]) : null));

  // --- Suggestions under the address bar ---
  // A small view of its own (ui/suggest.html), on top of the page, since the
  // page view covers the window's own page. The address bar keeps the focus
  // and the keys; this view only shows the list and takes clicks.
  if (popup) {
    popup.setBackgroundColor('#00000000');
    popup.setVisible(false);
    win.contentView.addChildView(popup);
    popup.webContents.on('will-navigate', (ev) => ev.preventDefault());
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.loadFile(path.join(here, 'ui', 'suggest.html')).catch(() => {});
  }
  const fromPopup = (e) => !!popup && e.sender === popup.webContents && e.senderFrame?.url.startsWith('file:');
  const publicSuggestion = (x) => ({ type: x.type, title: x.title || '', url: x.url, query: x.query || null });
  ipcMain.handle('suggest', (e, text, rect) => {
    if (!fromUi(e) || !pageHistory || !popup) return 0;
    suggestions = pageHistory.suggest(String(text ?? ''), 8);
    if (!suggestions.length || !rect) {
      hideSuggestions();
      return 0;
    }
    popup.setBounds({
      x: Math.round(rect.x) - SUGGEST_PAD,
      y: Math.round(rect.y) - SUGGEST_PAD + 4,
      width: Math.round(rect.width) + 2 * SUGGEST_PAD,
      height: suggestions.length * SUGGEST_ROW + 2 * SUGGEST_PAD + 8,
    });
    popup.webContents.send('suggestions', { items: suggestions.map(publicSuggestion), text: String(text), sel: -1 });
    win.contentView.addChildView(popup); // on top of every tab, also one opened since
    popup.setVisible(true);
    return suggestions.length;
  });
  ipcMain.handle('suggest-select', (e, i) => {
    if (fromUi(e) && popup?.getVisible()) popup.webContents.send('suggest-select', i);
  });
  ipcMain.handle('suggest-hide', (e) => {
    if (fromUi(e)) hideSuggestions();
  });
  // Enter on a picked suggestion (the bar), or a click on one (the popup).
  ipcMain.handle('suggest-open', (e, i) => {
    if (!fromUi(e) && !fromPopup(e)) return null;
    const x = suggestions[i];
    hideSuggestions();
    if (!x || !isWebUrl(x.url)) return null;
    if (x.type === 'search') pageHistory.search(x.query);
    if (fromPopup(e)) win.webContents.send('suggest-opened', x.type === 'search' ? x.query : x.url);
    current.wc.focus();
    return api.openPage(x.url).catch((err) => ({ error: err.message }));
  });
  win.on('resize', hideSuggestions);
  flushPages = () => pageHistory?.flush();

  await win.loadFile(path.join(here, 'ui', 'index.html'));
  push();
  checkUpdates();

  if (CLI) await runCli(api, CLI);
  else if (MCP) await (await import('./mcp.js')).startMcp(api);
});

app.on('window-all-closed', () => app.quit());
// The page history waits half a second before it writes; write it now.
let flushPages = () => {};
// Write the cookies (logins) to disk before quitting.
let flushed = false;
app.on('before-quit', (e) => {
  if (flushed) return;
  flushPages();
  e.preventDefault();
  flushed = true;
  session
    .fromPartition('persist:browser')
    .cookies.flushStore()
    .finally(() => app.quit());
});
