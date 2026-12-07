// History: the downloads list and the pages list.
//
// DownloadHistory: every finished download, from the window and from the agent,
// in one JSON file next to settings.json (so both apps share it, and the tests'
// DOWNLOADER_SETTINGS / DOWNLOADER_PROFILE keep them off the real one). Both
// apps may write at once: every change takes a lock file, reads the file
// fresh, changes it and writes it whole through a temporary file and a rename,
// so no entry is lost and no app ever reads half a file. Thumbnails are small
// JPEG files in a folder beside it (history-thumbs/), so the list stays small.
//
// PageHistory: the pages opened in the window and the searches typed in its
// address bar, in the window's profile folder. Only the window writes it (the
// agent never keeps one), so saves are simply delayed a moment and grouped.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { SEARCH_URL } from './address.js';

export const MAX_DOWNLOADS = 2000;
export const MAX_PAGES = 5000;
const LOCK_STALE = 10000; // a lock older than this was left by an app that died

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const newId = (prefix) => `${prefix}${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback; // no file yet, or a broken one (replaced on the next write)
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

// Runs fn while holding the lock file next to `file` (made with O_EXCL, so only
// one app holds it). Waits up to 5 s; a lock older than LOCK_STALE is taken over.
function withLock(file, fn) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let i = 0; ; i++) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE || i > 1000) fs.rmSync(lock, { force: true });
      } catch {}
      sleepSync(2 + Math.floor(Math.random() * 4));
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

export function downloadsFile(settingsFile) {
  return path.join(path.dirname(settingsFile), 'downloads.json');
}

const siteOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
};

export class DownloadHistory extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    this.thumbs = path.join(path.dirname(file), 'history-thumbs');
    this.mtime = -1;
    this.list = [];
    this.rev = 0; // goes up with every change, here or by the other app
    this.reload();
    fs.watchFile(this.file, { interval: 1000, persistent: false }, () => {
      if (this.reload()) this.emit('change');
    });
  }

  // Reads the file again when it changed on disk; true when it did.
  reload() {
    let mtime = 0;
    try {
      mtime = fs.statSync(this.file).mtimeMs;
    } catch {}
    if (mtime === this.mtime) return false;
    this.mtime = mtime;
    const data = readJson(this.file, []);
    this.list = Array.isArray(data) ? data.filter((e) => e && typeof e.id === 'string' && typeof e.file === 'string') : [];
    this.rev++;
    return true;
  }

  // Changes the list under the lock, on its newest copy; returns fn's answer.
  change(fn) {
    const out = withLock(this.file, () => {
      const data = readJson(this.file, []);
      const list = Array.isArray(data) ? data.filter((e) => e && typeof e.id === 'string' && typeof e.file === 'string') : [];
      const result = fn(list);
      writeJson(this.file, result.list);
      return result;
    });
    this.mtime = -1; // read it back (it also carries the other app's entries)
    this.reload();
    this.emit('change');
    return out.answer;
  }

  // A finished download. thumb: a data: URL (JPEG) or null.
  add(entry, thumb = null) {
    const id = newId('h');
    let hasThumb = false;
    if (thumb?.startsWith('data:image/')) {
      try {
        fs.mkdirSync(this.thumbs, { recursive: true });
        fs.writeFileSync(path.join(this.thumbs, `${id}.jpg`), Buffer.from(thumb.split(',')[1], 'base64'));
        hasThumb = true;
      } catch {}
    }
    const e = { id, ...entry, thumb: hasThumb, finished_at: entry.finished_at || new Date().toISOString() };
    const dropped = this.change((list) => {
      list.unshift(e);
      const gone = list.splice(MAX_DOWNLOADS);
      return { list, answer: gone };
    });
    for (const g of dropped) this.dropThumb(g.id);
    return e;
  }

  // Details found after the entry was added (from the saved file): a
  // thumbnail (a data: URL), the length.
  update(id, { thumb, duration_s } = {}) {
    const pic = thumb?.startsWith('data:image/');
    if (pic) {
      fs.mkdirSync(this.thumbs, { recursive: true });
      fs.writeFileSync(path.join(this.thumbs, `${id}.jpg`), Buffer.from(thumb.split(',')[1], 'base64'));
    }
    const found = this.change((list) => {
      const e = list.find((x) => x.id === id);
      if (e && pic) e.thumb = true;
      if (e && duration_s) e.duration_s = duration_s;
      return { list, answer: !!e };
    });
    if (!found) this.dropThumb(id); // removed meanwhile
    return found;
  }

  remove(id) {
    const removed = this.change((list) => ({ list: list.filter((e) => e.id !== id), answer: list.some((e) => e.id === id) }));
    if (removed) this.dropThumb(id);
    return removed;
  }

  clear() {
    const gone = this.change((list) => ({ list: [], answer: list }));
    for (const g of gone) this.dropThumb(g.id);
    return gone.length;
  }

  dropThumb(id) {
    fs.rmSync(path.join(this.thumbs, `${id}.jpg`), { force: true });
  }

  get(id) {
    this.reload();
    return this.list.find((e) => e.id === id) ?? null;
  }

  thumb(id) {
    const e = this.get(id);
    if (!e?.thumb) return null;
    try {
      return `data:image/jpeg;base64,${fs.readFileSync(path.join(this.thumbs, `${id}.jpg`)).toString('base64')}`;
    } catch {
      return null;
    }
  }

  // Newest first, each with whether its file is still there.
  entries(limit = Infinity) {
    this.reload();
    return this.list.slice(0, limit).map((e) => ({ ...e, missing: !fs.existsSync(e.file) }));
  }
}

// --- Pages and searches ---

// The search words of a search results page (DuckDuckGo, as the address bar
// sends them), else null.
export function searchOf(url) {
  if (!String(url).startsWith(SEARCH_URL.split('?')[0])) return null;
  try {
    const q = new URL(url).searchParams.get('q');
    return q && q.trim() ? q.trim() : null;
  } catch {
    return null;
  }
}

const isWebUrl = (u) => {
  try {
    return ['http:', 'https:'].includes(new URL(u).protocol);
  } catch {
    return false;
  }
};

const dayOf = (iso) => new Date(iso).toDateString();
// What a typed text is compared with: lower case, without "https://" and "www.".
const bare = (url) => url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');

export class PageHistory extends EventEmitter {
  // allow(): { pages, searches } — the two switches in Settings, read at each visit.
  constructor(file, allow) {
    super();
    this.file = file;
    this.allow = allow;
    const data = readJson(file, []);
    this.list = Array.isArray(data) ? data.filter((e) => e && typeof e.id === 'string' && (e.type === 'page' || e.type === 'search') && typeof e.at === 'string') : [];
    this.rev = 0;
    this.timer = null;
  }

  // A page opened in a tab (also a search results page, which counts as a search).
  visit(url, title) {
    const q = searchOf(url);
    if (q) return this.search(q);
    if (!isWebUrl(url) || !this.allow().pages) return null;
    // Before its <title> arrives, a page's title is its address: not a title.
    const t = String(title || '').trim();
    return this.put({ type: 'page', url, title: /^[a-z]+:\/\//i.test(t) || bare(t) === bare(url) ? '' : t.slice(0, 300) });
  }

  // Search words typed in the address bar.
  search(query) {
    const q = String(query || '').trim().slice(0, 500);
    if (!q || !this.allow().searches) return null;
    return this.put({ type: 'search', query: q, url: SEARCH_URL + encodeURIComponent(q).replaceAll('%20', '+') });
  }

  // The same page (or search) again on the same day moves to the top, so a day
  // lists each once, at its latest time.
  put(entry) {
    const at = new Date().toISOString();
    const key = entry.type === 'search' ? entry.query.toLowerCase() : entry.url;
    const i = this.list.findIndex((e) => e.type === entry.type && (e.type === 'search' ? e.query.toLowerCase() : e.url) === key && dayOf(e.at) === dayOf(at));
    const old = i >= 0 ? this.list.splice(i, 1)[0] : null;
    const e = { id: old?.id ?? newId('p'), ...entry, title: entry.title || old?.title || '', at };
    if (entry.type === 'search') delete e.title;
    this.list.unshift(e);
    this.list.length = Math.min(this.list.length, MAX_PAGES);
    this.changed();
    return e;
  }

  // The page's title arrives after it opened.
  retitle(url, title) {
    const e = this.list.find((x) => x.type === 'page' && x.url === url);
    if (!e || !title || e.title === title || e !== this.list.find((x) => x.type === 'page')) return;
    e.title = String(title).slice(0, 300);
    this.changed();
  }

  remove(id) {
    const before = this.list.length;
    this.list = this.list.filter((e) => e.id !== id);
    if (this.list.length !== before) this.changed();
  }

  // Everything (no age), or what was opened in the last `ms`.
  clear(ms = null) {
    const since = ms ? Date.now() - ms : -Infinity;
    const before = this.list.length;
    this.list = this.list.filter((e) => Date.parse(e.at) < since);
    if (this.list.length !== before) this.changed();
    return before - this.list.length;
  }

  get(id) {
    return this.list.find((e) => e.id === id) ?? null;
  }

  // Newest first; filter: words that must each be in the title, address or search.
  entries({ filter = '', limit = 300 } = {}) {
    const words = String(filter).toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (e) => {
      const text = `${e.title || ''} ${e.query || ''} ${e.url}`.toLowerCase();
      return words.every((w) => text.includes(w));
    };
    const all = words.length ? this.list.filter(hit) : this.list;
    return { entries: all.slice(0, limit), total: all.length, all: this.list.length };
  }

  // Suggestions for the address bar: pages whose address starts with the text
  // first, then pages and searches that contain it; newest first in each group,
  // each address and search once.
  suggest(text, max = 8) {
    const t = String(text).trim().toLowerCase();
    if (!t) return [];
    const starts = [];
    const contains = [];
    const seen = new Set();
    for (const e of this.list) {
      const key = e.type === 'search' ? `s:${e.query.toLowerCase()}` : `p:${e.url}`;
      if (seen.has(key)) continue;
      if (e.type === 'page' && bare(e.url).startsWith(t.replace(/^https?:\/\//, '').replace(/^www\./, ''))) {
        seen.add(key);
        starts.push(e);
      } else if (`${e.title || ''} ${e.query || ''} ${bare(e.url)}`.toLowerCase().includes(t)) {
        seen.add(key);
        contains.push(e);
      }
      if (starts.length >= max) break;
    }
    return [...starts, ...contains].slice(0, max);
  }

  changed() {
    this.rev++;
    this.emit('change');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), 500);
  }

  // Written at most once per half second, and at quit (flush).
  save() {
    clearTimeout(this.timer);
    this.timer = null;
    writeJson(this.file, this.list);
  }

  flush() {
    if (this.timer) this.save();
  }
}

export { siteOf as historySite };
