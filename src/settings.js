// The app's settings: one JSON file shared by the window and the agent (--mcp),
// so the agent saves to the same folder and picks the same default quality.
//
// Where the file is (first that applies):
//   DOWNLOADER_SETTINGS   that file
//   DOWNLOADER_PROFILE    settings.json in that profile folder (the tests: each
//                         run keeps its own and never touches the real one)
//   otherwise             settings.json in the window's profile folder
//                         (~/.config/downloader on Linux), also for the agent
//
// Both apps may run at once: each reads the file again when it changed on disk
// (checked on every read, and once a second for the theme), and writes it whole
// through a temporary file, so the other never reads half a file.
//
// The download folder: DOWNLOADER_DIR, when set, wins for that run (Settings
// then shows it and cannot change it); else the folder picked in Settings; else
// the system's Downloads folder. An agent's `folder` argument wins over all.

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export const QUALITIES = ['highest', '1080p', '720p', '480p'];
export const THEMES = ['system', 'light', 'dark'];
export const MAX_PARALLEL = 5;

export const DEFAULTS = Object.freeze({
  theme: 'system',
  folder: null, // null: the default folder (DOWNLOADER_DIR or Downloads)
  quality: '1080p',
  parallel: 3, // downloads that run at once; the rest wait their turn
  notify: true, // a notification when a download is done (the window)
  adblock: true, // ad blocking on for sites with no choice of their own
  history: true, // keep a list of finished downloads (history.js)
  pages: true, // remember the pages opened in the window
  searches: true, // remember the searches typed in the address bar
  updates: true, // the window asks once at start whether a new version is out (update.js)
});

// Keeps only known keys with valid values; anything else falls back to the default.
export function clean(raw = {}) {
  const s = { ...DEFAULTS };
  if (THEMES.includes(raw.theme)) s.theme = raw.theme;
  if (typeof raw.folder === 'string' && path.isAbsolute(raw.folder)) s.folder = raw.folder;
  if (QUALITIES.includes(raw.quality)) s.quality = raw.quality;
  if (Number.isInteger(raw.parallel) && raw.parallel >= 1 && raw.parallel <= MAX_PARALLEL) s.parallel = raw.parallel;
  for (const k of ['notify', 'adblock', 'history', 'pages', 'searches', 'updates']) if (typeof raw[k] === 'boolean') s[k] = raw[k];
  return s;
}

const heightOf = (q) => (/^\d+p$/.test(q.label) ? parseInt(q.label, 10) : null);

// The quality a download takes when none is asked for. qualities: best first,
// labelled "720p" (the shorter side), "audio only", "128 kbps", ...
// "highest": the first. "1080p" and the like: that one, else the nearest lower
// one, else (all are higher) the lowest. With no "NNNp" labels: the first.
export function pickDefault(qualities, setting) {
  if (!qualities?.length) return null;
  const sized = qualities.filter((q) => heightOf(q));
  if (setting === 'highest' || !QUALITIES.includes(setting) || !sized.length) return qualities[0];
  const want = parseInt(setting, 10);
  const lower = sized.filter((q) => heightOf(q) <= want);
  if (lower.length) return lower.reduce((a, b) => (heightOf(b) > heightOf(a) ? b : a));
  return sized.reduce((a, b) => (heightOf(b) < heightOf(a) ? b : a));
}

export function settingsFile(appData, env = process.env) {
  if (env.DOWNLOADER_SETTINGS) return path.resolve(env.DOWNLOADER_SETTINGS);
  if (env.DOWNLOADER_PROFILE) return path.join(path.resolve(env.DOWNLOADER_PROFILE), 'settings.json');
  return path.join(appData, 'downloader', 'settings.json');
}

export class Settings extends EventEmitter {
  // downloads: the system's Downloads folder; envDir: DOWNLOADER_DIR (or null).
  constructor(file, { downloads, envDir = null } = {}) {
    super();
    this.file = file;
    this.downloads = downloads;
    this.envDir = envDir ? path.resolve(envDir) : null;
    this.mtime = -1;
    this.data = { ...DEFAULTS };
    this.reload();
    // The other app (window or agent) may change the file: tell listeners.
    fs.watchFile(this.file, { interval: 1000, persistent: false }, () => {
      if (this.reload()) this.emit('change', this.data);
    });
  }

  // Reads the file again if it changed on disk; true when it did.
  reload() {
    let mtime = 0;
    try {
      mtime = fs.statSync(this.file).mtimeMs;
    } catch {}
    if (mtime === this.mtime) return false;
    this.mtime = mtime;
    let raw = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // No file yet (or a broken one): the defaults.
    }
    const before = JSON.stringify(this.data);
    this.data = clean(raw);
    return JSON.stringify(this.data) !== before;
  }

  get() {
    this.reload();
    return this.data;
  }

  // Changes some settings and saves them; returns them all.
  set(patch) {
    this.reload();
    // A folder of null puts it back to the default.
    const next = clean({ ...this.data, ...patch });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, this.file);
    this.mtime = fs.statSync(this.file).mtimeMs;
    this.data = next;
    this.emit('change', this.data);
    return this.data;
  }

  // Where downloads go when the agent names no folder.
  folder() {
    return this.envDir || this.get().folder || this.downloads;
  }

  // What the window's Settings shows.
  public() {
    const s = this.get();
    return { ...s, folder: this.folder(), folder_custom: !!s.folder, folder_locked: !!this.envDir, max_parallel: MAX_PARALLEL };
  }
}
