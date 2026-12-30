// The core: watches every network response of the built-in browser, keeps the
// list of videos it found on each page (one page per tab; the agent has one),
// and downloads them. Downloads belong to the core, not to a page: they keep
// going when their tab is switched away or closed. Both the MCP server (for
// agents) and the window (for people) use this same object.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { parseM3u8, audioFor } from './hls.js';
import { parseMpd } from './dash.js';
import { parseVimeo, looksVimeoManifest, hasDrmBoxes } from './vimeo.js';
import { downloadTracks, downloadFile, hlsParts, partsDone, remux } from './segments.js';
import { probeMp4, groupFiles, fileKey, wholeUrl, hasRangeQuery } from './pieces.js';
import { isAdUrl } from './ads.js';
import { findEmbedded } from './embedded.js';
import { watchBodies } from './bodies.js';
import { youtubeId, isGoogleVideo, watchAnswers, playerInfo, qualitiesOf, labelOfQuality, captureYoutube, pageImage } from './youtube.js';
import { cdp } from './cdp.js';
import { pickDefault } from './settings.js';
import { safeName, userName, resolveFolder, withoutLinks } from './names.js';
import { frameThumb } from './frames.js';

// Our own requests carry the page's Referer in this header; it is swapped for a
// real Referer just before sending (Chromium refuses a cross-site Referer set
// directly on the request).
const REFERER_MARK = 'x-downloader-referer';
// Marks the app's own requests (playlists, segments), so their responses are
// never taken for a page's videos.
const OWN_MARK = 'x-downloader-own';
const PLAIN_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;
// After this many video or audio parts that no known stream explains, the page
// gets one line: a video plays, but its format isn't supported yet.
const UNKNOWN_PARTS = 3;
const UNSUPPORTED = "A video is playing, but its format isn't supported yet.";
// Kinds read from a manifest; with "pieces" (files a player fetches by script,
// see pieces.js), the kinds that explain a page's parts.
const MANIFEST_KINDS = new Set(['hls', 'dash', 'vimeo']);
const STREAM_KINDS = new Set([...MANIFEST_KINDS, 'pieces', 'youtube']);
// At most this many distinct script-fetched files are examined per page.
const MAX_PIECE_FILES = 24;
const PROBE_TIMEOUT = 20000;
const DRM_REASON = 'Protected by DRM. We do not download DRM-protected videos.';
// How often the pages with several videos are looked at, to tell the main one.
const SCAN_EVERY = 1000;
const SCAN_TIMEOUT = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The box of a video's player: the video and its ancestors about its size
// (where controls and captions sit). Source text, used in the page.
const PLAYER_BOX = `function playerBox(v) {
  const r = v.getBoundingClientRect();
  let box = v;
  for (let a = v.parentElement; a && a !== document.body; a = a.parentElement) {
    const ar = a.getBoundingClientRect();
    if (ar.width > r.width * 1.15 + 4 || ar.height > r.height * 1.3 + 4) break;
    box = a;
  }
  return box;
}`;
// The points of a video's area that must show the video itself for a picture
// of it: a 3x3 grid across it.
const COVER_POINTS = [0.12, 0.5, 0.88].flatMap((fy) => [0.12, 0.5, 0.88].map((fx) => [fx, fy]));
// Called on what shows at a point (this): whether it belongs to the player of
// a video playing src (also across shadow roots), or is the iframe (at
// frameUrl) the video plays in. Source text, run in the page.
const IN_PLAYER = `function (src, frameUrl) {
  ${PLAYER_BOX}
  const boxes = Array.from(document.querySelectorAll('video')).filter((v) => String(v.currentSrc || '') === src).map(playerBox);
  for (let n = this; n; n = n.parentNode || n.host) if (boxes.includes(n)) return true;
  return !!frameUrl && this.nodeName === 'IFRAME' && this.src === frameUrl;
}`;
// The strict check by the page's own hit test (when its DevTools can't be
// used): every point shows the player. Main frame only; x, y on screen.
const SHOWS_PLAYER = (src, points) => `(() => {
  const inPlayer = ${IN_PLAYER};
  return ${JSON.stringify(points)}.every(([x, y]) => { const el = document.elementFromPoint(x, y); return !!el && inPlayer.call(el, ${JSON.stringify(src)}, ''); });
})()`;

// Runs in each frame of a page: what its <video> elements play, and how much of
// each is on screen. Only plain values come back; they are checked again here.
const MEDIA_SCAN = `(() => {
  ${PLAYER_BOX}
  const vw = innerWidth, vh = innerHeight;
  return Array.from(document.querySelectorAll('video'), (v) => {
    const r = v.getBoundingClientRect();
    const x = Math.max(r.left, 0), y = Math.max(r.top, 0);
    const w = Math.max(0, Math.min(r.right, vw) - x);
    const h = Math.max(0, Math.min(r.bottom, vh) - y);
    // Something on top of it (a consent dialog, a pop-up): what shows at the
    // points of a grid across it belongs neither to it nor to its player. A
    // quick first look: the page's hit test skips anything with
    // pointer-events: none (YouTube's consent dialog while it opens), so a
    // picture is taken only after a stricter check (uncovered in core.js).
    const box = playerBox(v);
    const covered = w > 0 && h > 0 && ${JSON.stringify(COVER_POINTS)}.some(([fx, fy]) => {
      const el = document.elementFromPoint(x + w * fx, y + h * fy);
      return el && !box.contains(el) && !el.contains(v) && !(el.shadowRoot && el.shadowRoot.contains(v));
    });
    return { src: String(v.currentSrc || ''), duration: v.duration, muted: v.muted, loop: v.loop, volume: v.volume, paused: v.paused, area: w * h,
      x, y, w, h, ready: v.readyState, time: v.currentTime, poster: !!v.poster, covered };
  }).slice(0, 50);
})()`;
// Runs in a page's main frame: where its iframes are (an iframe's videos are
// measured inside it), to place them on the page for a thumbnail.
const FRAME_SCAN = `Array.from(document.querySelectorAll('iframe'), (f) => {
  const r = f.getBoundingClientRect();
  return { src: f.src, x: r.left + f.clientLeft, y: r.top + f.clientTop };
}).slice(0, 50)`;
function cleanMedia(m) {
  if (!m || typeof m !== 'object') return null;
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
  return {
    src: typeof m.src === 'string' ? m.src.slice(0, 4000) : '',
    duration: num(m.duration) || null,
    muted: m.muted === true,
    loop: m.loop === true,
    volume: num(m.volume),
    paused: m.paused !== false,
    area: Math.round(num(m.area)),
    x: num(m.x),
    y: num(m.y),
    w: num(m.w),
    h: num(m.h),
    ready: num(m.ready),
    time: num(m.time),
    poster: m.poster === true,
    covered: m.covered === true,
  };
}
// Thumbnails: a picture of the video as the page shows it, taken once it shows
// one (its poster, or a frame a moment into playing), and only while big
// enough on screen and not covered. Tried every second while its tab is in
// front, so a video scrolled into view later still gets one.
const THUMB_WIDTH = 256;
// A picture (a NativeImage) as a card's thumbnail: 256 px wide, JPEG.
function toThumb(img) {
  const small = img.getSize().width > THUMB_WIDTH ? img.resize({ width: THUMB_WIDTH, quality: 'good' }) : img;
  return `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}`;
}
// A 4:3 picture of a 16:9 video has black bars above and below (YouTube's
// hqdefault.jpg): cut them off when they are there.
function withoutBars(img) {
  const { width: w, height: h } = img.getSize();
  if (!w || Math.abs(w / h - 4 / 3) > 0.02) return img;
  const bar = Math.round((h - (w * 9) / 16) / 2);
  const px = img.toBitmap(); // BGRA
  const dark = (y) => {
    for (let x = 0; x < w; x += 4) {
      const i = (y * w + x) * 4;
      if (px[i] > 24 || px[i + 1] > 24 || px[i + 2] > 24) return false;
    }
    return true;
  };
  for (let y = 0; y < bar - 1; y += 2) if (!dark(y) || !dark(h - 1 - y)) return img;
  return img.crop({ x: 0, y: bar, width: w, height: h - 2 * bar });
}
const fitsOnScreen = (m) => !m.covered && m.w >= 64 && m.h >= 36;
const showsPicture = (m) => fitsOnScreen(m) && ((m.ready >= 2 && (m.time >= 1.5 || m.paused)) || (m.paused && m.poster));
// A video the page doesn't show gets a frame of its own (frames.js): once it
// has been listed this long without a picture from the page, at most this
// many at once, each within the time limit.
const FRAME_AFTER = 4000;
const FRAMES_AT_ONCE = 2;
const FRAME_TIMEOUT = 30000;

// Lengths that match: within 1 s or 2 %.
const sameLength = (a, b) => !!a && !!b && Math.abs(a - b) <= Math.max(1, 0.02 * b);
const withSound = (m) => !!m && !m.paused && !m.muted && m.volume > 0;
// A short muted loop: a preview, not the page's video.
const isPreview = (m) => !!m && m.muted && m.loop;

function lowerHeaders(h = {}) {
  const out = {};
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
  return out;
}

function uniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext);
  for (let n = 2; fs.existsSync(p); n++) p = path.join(dir, `${base} (${n})${ext}`);
  return p;
}

// "720p" from the picture's shorter side (a 720x1280 portrait video is 720p),
// else the bitrate.
export function labelOf(width, height, bandwidth) {
  const side = width && height ? Math.min(width, height) : height;
  if (side) return `${side}p`;
  if (bandwidth) return `${Math.round(bandwidth / 1000)} kbps`;
  return 'default';
}

// One entry per label, keeping the first (best) one; input is sorted best first.
function dedupe(qualities) {
  const seen = new Set();
  return qualities.filter((q) => (seen.has(q.label) ? false : seen.add(q.label)));
}

// The quality to download: the asked one ("720p", "720"), else the best.
function pickQuality(v, asked) {
  if (!v.qualities?.length) return null;
  if (asked == null || asked === '') return v.qualities[0];
  const want = String(asked).toLowerCase().replace(/\s+/g, '');
  const q = v.qualities.find((x) => x.label.replace(/\s+/g, '') === want || x.label === `${want}p`);
  if (!q) throw new Error(`Quality "${asked}" is not available for ${v.id}. Available: ${v.qualities.map((x) => x.label).join(', ')}.`);
  return q;
}

// Whether a video can be downloaded, given its protection.
function verdict(protection = 'none', canDownload = true, reason = null) {
  if (protection === 'drm') return { canDownload: false, reason: DRM_REASON };
  if (protection === 'encrypted') return { canDownload: false, reason: 'The stream is encrypted. This version does not download encrypted streams.' };
  return { canDownload: canDownload ?? true, reason: reason || null };
}

// Reads a response that ignored our Range header only as far as needed.
async function readUpTo(res, start, end) {
  if (start > 16 * 1048576) {
    res.body?.cancel().catch(() => {});
    throw new Error('the server ignores byte ranges');
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  while (got <= end) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
  }
  reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(start, end + 1);
}

// The paths of a manifest's one-file tracks (SegmentBase: the whole file is the track).
function filePaths(mpd) {
  const out = new Set();
  for (const r of [...mpd.video, ...mpd.audio]) {
    const p = r.parts?.[0];
    if (p?.whole && p.uri) out.add(new URL(p.uri).pathname);
  }
  return out;
}

// One entry from files that play together. Each file with video is a quality
// (best first); a video-only file gets the best audio-only file next to it.
function piecesEntry(files) {
  const bw = (f) => (f.total && f.duration ? (f.total * 8) / f.duration : 0);
  const videos = files.filter((f) => f.info.hasVideo).sort((a, b) => (b.info.height || 0) - (a.info.height || 0) || bw(b) - bw(a));
  const audios = files.filter((f) => !f.info.hasVideo).sort((a, b) => bw(b) - bw(a));
  const qualities = dedupe(
    (videos.length ? videos : audios).map((f) => ({
      label: labelOf(f.info.width, f.info.height, bw(f) || null),
      height: f.info.height,
      bandwidth: bw(f) || null,
      files: f.info.hasVideo && !f.info.hasAudio && audios.length ? [f, audios[0]] : [f],
    }))
  );
  const best = qualities[0];
  return {
    files,
    url: best.files[0].url,
    quality: best.label,
    qualities,
    duration: Math.max(...files.map((f) => f.duration || 0)) || null,
    size: best.files.every((f) => f.total) ? best.files.reduce((s, f) => s + f.total, 0) : null,
    protection: files.some((f) => f.info.drm) ? 'drm' : 'none',
  };
}

export class Core extends EventEmitter {
  // webContents: the first page (the agent's only one); the window adds a page
  // per tab with addPage().
  // openHidden(): { wc, close } — a hidden page on the same browser profile,
  // where YouTube's player plays a video while it is downloaded (youtube.js).
  // settings: () => { folder, quality, parallel } — the download folder, the
  // default quality ("highest", "1080p", ...) and how many downloads run at once
  // (settings.js); read at each download, so a change applies to the next one.
  // thumbnails: take a picture of each video for the window's cards.
  // store: the file that keeps unfinished downloads across a restart (they
  // come back paused); null keeps none.
  constructor({ session, webContents, settings, openHidden = null, thumbnails = false, store = null }) {
    super();
    this.setMaxListeners(100); // each download_status call with wait_seconds listens for a while
    this.thumbs = thumbnails;
    this.framing = 0; // frames being taken from videos (frames.js)
    this.ses = session;
    this.settings = settings;
    this.openHidden = openHidden;
    this.hidden = new Set(); // webContents ids of those hidden pages: nothing they load is listed
    this.pages = new Map(); // webContents id -> { wc, seen, childUrls, generation }
    this.active = null; // the page in front: gets responses no page claims (workers, other windows)
    this.videos = new Map(); // id -> video (of every page; video.page tells which)
    this.downloads = new Map(); // id -> download
    this.waiting = []; // downloads waiting for their turn, in order
    this.reqHeaders = new Map(); // request id -> request headers
    this.ownRequests = new Set(); // ids of the app's own requests
    this.nextVideo = 1;
    this.nextDownload = 1;
    this.store = store;
    this.restore();
    if (webContents) this.addPage(webContents);
    this.attach();
    // Pages with several videos are looked at every second to tell the main one.
    this.scanTimer = setInterval(() => {
      for (const page of this.pages.values()) if (this.pageVideos(page).length > 1 || this.wantsThumbs(page)) this.scanMedia(page);
    }, SCAN_EVERY);
    this.scanTimer.unref?.();
  }

  // The first page, which the agent uses.
  get wc() {
    return this.pages.values().next().value?.wc ?? null;
  }

  addPage(wc) {
    const page = { wc, seen: new Set(), childUrls: new Set(), generation: 0, parts: 0, pending: 0, pieces: new Map(), probing: 0, media: [], order: '' };
    this.pages.set(wc.id, page);
    if (!this.active) this.active = page;
    // From the start of a navigation until the new page commits, the old page
    // still fetches (a player keeps going): none of that belongs to the new one.
    const settled = () => (page.navigating = false);
    for (const ev of ['did-navigate', 'did-fail-load', 'did-stop-loading']) wc.on?.(ev, settled);
    // Streams named only in the page's own data (its HTML or JSON).
    if (wc.debugger) {
      watchBodies(wc, {
        generation: (isDocument) => (page.navigating && !isDocument ? null : page.generation),
        body: (b) => this.inspectBody(page, b),
      });
      // YouTube: what its player receives tells that it plays this page's video.
      watchAnswers(wc, {
        want: () => this.youtubeWanted(page),
        onAnswer: (answer) => this.youtubeAnswer(page, answer),
        onRequest: () => this.refreshYoutube(page),
      });
    }
    // YouTube moves to another video without loading a new page: a new list then.
    wc.on?.('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame || !page.ytId || youtubeId(url) === page.ytId) return;
      this.reset(wc);
      page.navigating = false;
    });
    return page;
  }

  // A closed tab: its videos go, its downloads keep going.
  removePage(wc) {
    const page = this.pages.get(wc.id);
    if (!page) return;
    this.pages.delete(wc.id);
    for (const [id, v] of this.videos) if (v.page === page) this.videos.delete(id);
    if (this.active === page) this.active = this.pages.values().next().value ?? null;
    this.emit('change');
  }

  setActive(wc) {
    this.active = this.pages.get(wc.id) ?? this.active;
  }

  pageOf(wc) {
    return (wc && this.pages.get(wc.id)) || this.active;
  }

  attach() {
    this.ses.webRequest.onBeforeSendHeaders((d, cb) => {
      const h = d.requestHeaders;
      const own = h[OWN_MARK] !== undefined;
      const ref = h[REFERER_MARK];
      if (!own && ref === undefined) return cb({});
      if (own) {
        this.ownRequests.add(d.id);
        if (this.ownRequests.size > 5000) this.ownRequests.delete(this.ownRequests.values().next().value);
      }
      delete h[OWN_MARK];
      delete h[REFERER_MARK];
      if (ref !== undefined) h.Referer = ref;
      cb({ requestHeaders: h });
    });
    this.ses.webRequest.onSendHeaders((d) => {
      this.reqHeaders.set(d.id, d.requestHeaders || {});
      if (this.reqHeaders.size > 5000) this.reqHeaders.delete(this.reqHeaders.keys().next().value);
    });
    this.ses.webRequest.onResponseStarted((d) => {
      const req = this.reqHeaders.get(d.id) || {};
      this.reqHeaders.delete(d.id);
      if (this.ownRequests.delete(d.id)) return;
      if (this.hidden.has(d.webContentsId)) return; // the hidden page YouTube's player plays in
      try {
        // A response belongs to the tab whose page made it.
        const page = (d.webContentsId != null && this.pages.get(d.webContentsId)) || this.active;
        if (page) this.inspect(page, d, req);
      } catch (e) {
        console.error('[detect]', e);
      }
    });
    this.ses.on('will-download', (_e, item, wc) => this.onWillDownload(item, wc));
  }

  // Called for every response a page gets. Decides if it is a video.
  inspect(page, d, reqHeaders) {
    if (d.statusCode >= 400 || page.seen.has(d.url) || page.childUrls.has(d.url)) return;
    if (page.navigating && d.resourceType !== 'mainFrame') return; // the old page, still fetching
    if (!/^https?:/.test(d.url)) return;
    const h = lowerHeaders(d.responseHeaders);
    const ct = (h['content-type'] || '').toLowerCase();
    // Ads are never listed: a response from an ad-serving host.
    const ad = isAdUrl(d.url);
    // googlevideo.com: YouTube's video servers, also used by Google's ad players
    // (IMA pre-rolls). Never listed or fetched from here: YouTube's own video is
    // listed only from what its player receives on a YouTube watch page (youtubeAnswer).
    const gv = isGoogleVideo(d.url);
    if (process.env.DOWNLOADER_DEBUG) {
      const range = reqHeaders.Range || reqHeaders.range;
      console.error('[resp]', d.webContentsId, d.statusCode, d.resourceType, ct, range ? `range=${range}` : '', h['content-range'] ? `cr=${h['content-range']}` : '', ad ? 'AD' : '', gv ? 'GOOGLEVIDEO' : '', d.url.slice(0, Number(process.env.DOWNLOADER_DEBUG) > 1 ? 2000 : 120));
    }
    if (gv) return;
    if (ad) {
      page.seen.add(d.url);
      return;
    }
    const p = new URL(d.url).pathname.toLowerCase();
    const referer = reqHeaders.Referer || reqHeaders.referer || page.wc.getURL();
    const userAgent = reqHeaders['User-Agent'] || this.ses.getUserAgent();

    if (ct.includes('mpegurl') || p.endsWith('.m3u8')) {
      page.seen.add(d.url);
      this.handleHls(page, d.url, { referer, userAgent });
      return;
    }
    if (ct.includes('dash+xml') || p.endsWith('.mpd')) {
      page.seen.add(d.url);
      this.handleDash(page, d.url, { referer, userAgent });
      return;
    }
    if (looksVimeoManifest(d.url, ct)) {
      page.seen.add(d.url);
      this.handleVimeo(page, d.url, { referer, userAgent });
      return;
    }
    // Plain files: what a <video> element (or a direct link) loads as one file.
    const isMediaRequest = d.resourceType === 'media' || d.resourceType === 'mainFrame' || d.resourceType === 'subFrame';
    const looksVideo = (ct.startsWith('video/') && !ct.includes('mp2t')) || (PLAIN_EXT.test(p) && !ct.startsWith('text/'));
    if (isMediaRequest && looksVideo) {
      page.seen.add(d.url);
      let size = null;
      const range = h['content-range'];
      if (range && /\/(\d+)$/.test(range)) size = Number(range.match(/\/(\d+)$/)[1]);
      else if (d.statusCode === 200 && h['content-length']) size = Number(h['content-length']);
      this.addVideo(page, { kind: 'file', url: d.url, mime: ct || null, size, referer, userAgent, canDownload: true });
      return;
    }
    // A part of a stream, fetched by a player script (video/*, audio/*, MPEG-TS).
    if (d.resourceType === 'xhr' && /^(video|audio)\//.test(ct)) {
      page.parts++;
      if (!ct.includes('mp2t')) this.notePiece(page, d, h, { referer, userAgent });
      this.checkUnsupported(page, d.url);
    }
  }

  // A media file the player fetches by script, whole or in pieces. Each
  // distinct file is examined once (probePiece); later pieces only refresh its
  // address (a signed one may change). Not on a page whose manifest explains
  // the parts, or while one is being read.
  notePiece(page, d, h, ctx) {
    const key = fileKey(d.url);
    const known = page.pieces.get(key);
    if (known) {
      known.url = wholeUrl(d.url);
      return;
    }
    if (page.pieces.size >= MAX_PIECE_FILES || page.pending > 0) return;
    if (this.pageVideos(page).some((v) => MANIFEST_KINDS.has(v.kind))) return;
    let total = null;
    const cr = h['content-range'];
    if (cr && /\/(\d+)$/.test(cr)) total = Number(cr.match(/\/(\d+)$/)[1]);
    else if (d.statusCode === 200 && !hasRangeQuery(d.url) && h['content-length']) total = Number(h['content-length']);
    const f = { key, url: wholeUrl(d.url), ...ctx, order: page.pieces.size, total, info: undefined, duration: null };
    page.pieces.set(key, f);
    this.probing(page, () => this.probePiece(page, f));
  }

  // Like reading(): holds the "unsupported" line back while a file is examined.
  async probing(page, fn) {
    const gen = page.generation;
    page.probing++;
    try {
      await fn();
    } finally {
      if (page.generation === gen) {
        page.probing--;
        this.checkUnsupported(page);
      }
    }
  }

  async probePiece(page, f) {
    const gen = page.generation;
    const read = async (start, end) => {
      const res = await this.request(f.url, { referer: f.referer, range: [start, end] });
      const cr = res.headers.get('content-range');
      if (f.total == null && cr && /\/(\d+)$/.test(cr)) f.total = Number(cr.match(/\/(\d+)$/)[1]);
      if (res.status === 206) return Buffer.from(await res.arrayBuffer());
      // The server ignored the range and sends the whole file: read only what is needed.
      const len = Number(res.headers.get('content-length'));
      if (f.total == null && len) f.total = len;
      return readUpTo(res, start, end);
    };
    let timer;
    try {
      // A server that never finishes answering must not hold the page's list back.
      const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('timed out')), PROBE_TIMEOUT)));
      f.info = await Promise.race([probeMp4(read, () => f.total), timeout]);
    } catch (e) {
      f.info = null;
      console.error('[pieces] could not read', f.url.slice(0, 120), e.message);
    } finally {
      clearTimeout(timer);
    }
    if (page.generation !== gen || this.pages.get(page.wc.id) !== page) return;
    f.duration = f.info?.duration ?? null;
    if (f.info) this.updatePieces(page);
  }

  // Groups the page's examined files into entries (files of one length play
  // together: a video-only and an audio-only file become one entry, each video
  // file one quality) and updates the list, keeping each entry's id.
  updatePieces(page) {
    const old = this.pageVideos(page).filter((v) => v.kind === 'pieces');
    const kept = new Set();
    const claimed = this.claimedPaths(page);
    for (const files of groupFiles([...page.pieces.values()].filter((f) => f.info && !claimed.has(new URL(f.url).pathname)))) {
      const entry = piecesEntry(files);
      const prev = old.find((v) => !kept.has(v) && v.files.some((f) => files.includes(f)));
      if (prev) {
        Object.assign(prev, entry, verdict(entry.protection));
        kept.add(prev);
      } else {
        const v = this.addVideo(page, { kind: 'pieces', ...entry, referer: files[0].referer, userAgent: files[0].userAgent });
        if (v) kept.add(v);
      }
    }
    for (const v of old) if (!kept.has(v)) this.videos.delete(v.id);
    this.emit('change');
  }

  // Parts keep coming but no stream on the page explains them: one entry says
  // so, instead of nothing. Not while a manifest is still being read; gone as
  // soon as a stream is found.
  checkUnsupported(page, url) {
    if (page.parts < UNKNOWN_PARTS || page.pending > 0 || page.probing > 0 || page.unsupported) return;
    if (this.pageVideos(page).some((v) => STREAM_KINDS.has(v.kind))) return;
    page.unsupported = this.addVideo(page, { kind: 'unsupported', url: url || page.wc.getURL(), canDownload: false, reason: UNSUPPORTED });
  }

  // Runs a manifest handler, holding the "unsupported" line back meanwhile.
  async reading(page, fn) {
    const gen = page.generation;
    page.pending++;
    try {
      await fn();
    } finally {
      if (page.generation === gen) {
        page.pending--;
        this.checkUnsupported(page);
      }
    }
  }

  // Requests made by the app itself, through the browser session: same cookies
  // and network stack as the page.
  // range: [start, end], or [start, null] for the rest of the file.
  async request(url, { referer, range, cache = 'no-store', signal } = {}) {
    const headers = { [OWN_MARK]: '1' };
    if (referer) headers[REFERER_MARK] = referer;
    if (range) headers.Range = `bytes=${range[0]}-${range[1] ?? ''}`;
    const res = await this.ses.fetch(url, { credentials: 'include', headers, cache, signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  }

  // A site's icon for the window's cards, as a data: URL: the first of these
  // addresses that answers with a small picture (null if none does).
  async fetchIcon(urls, referer) {
    for (const url of urls) {
      if (/^data:image\//i.test(url)) {
        if (url.length < 200000) return url;
        continue;
      }
      try {
        const res = await this.request(url, { referer, cache: 'default' });
        const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const body = Buffer.from(await res.arrayBuffer());
        if (!/^image\//.test(type) || !body.length || body.length > 256 * 1024) continue;
        return `data:${type};base64,${body.toString('base64')}`;
      } catch {}
    }
    return null;
  }

  // Part of a file, for a thumbnail: at most max bytes, also from a server
  // that ignores the Range header. total: the file's size, when told.
  async fetchSome(url, range, referer, max) {
    const res = await this.request(url, { referer, range });
    const cr = res.headers.get('content-range');
    let total = cr && /\/(\d+)$/.test(cr) ? Number(cr.match(/\/(\d+)$/)[1]) : null;
    if (range && res.status !== 206) {
      total ??= Number(res.headers.get('content-length')) || null;
      return { body: await readUpTo(res, range[0], Math.min(range[1], range[0] + max - 1)), total };
    }
    return { body: await readUpTo(res, 0, max - 1), total };
  }

  async fetchText(url, referer) {
    return (await this.request(url, { referer })).text();
  }

  async fetchBytes(url, range, referer, signal) {
    return Buffer.from(await (await this.request(url, { referer, range, signal })).arrayBuffer());
  }

  // Total size of a file, from a one-byte range request (null if unknown).
  async size(url, referer, signal) {
    const res = await this.request(url, { referer, range: [0, 0], signal });
    const cr = res.headers.get('content-range');
    res.body?.cancel().catch(() => {});
    if (cr && /\/(\d+)$/.test(cr)) return Number(cr.match(/\/(\d+)$/)[1]);
    return null;
  }

  // What the segment downloader uses to reach the network, with the page's Referer.
  net(referer) {
    return {
      text: (url) => this.fetchText(url, referer),
      bytes: (url, range, signal) => this.fetchBytes(url, range, referer, signal),
      size: (url, signal) => this.size(url, referer, signal),
    };
  }

  handleDash(page, url, ctx) {
    return this.reading(page, () => this.handleSegmented(page, url, ctx, 'dash', parseMpd));
  }

  // Vimeo's JSON manifest: read like DASH. Its init segment usually sits in the
  // JSON; when it is a separate file, the best video's init is fetched to look
  // for DRM boxes.
  handleVimeo(page, url, ctx) {
    return this.reading(page, () =>
      this.handleSegmented(page, url, ctx, 'vimeo', parseVimeo, async (m) => {
        const t = m.video[0] || m.audio[0];
        const init = t?.parts[0];
        if (m.protection !== 'drm' && !t.init && init?.uri) {
          try {
            if (hasDrmBoxes(await this.fetchBytes(init.uri, null, ctx.referer))) m.protection = 'drm';
          } catch (e) {
            console.error('[vimeo] init fetch failed', e.message);
          }
        }
      })
    );
  }

  // DASH and Vimeo's JSON: a manifest that lists every part of every track.
  async handleSegmented(page, url, ctx, kind, parse, check) {
    const gen = page.generation;
    let mpd;
    try {
      mpd = parse(await this.fetchText(url, ctx.referer), url);
    } catch (e) {
      console.error(`[${kind}] fetch failed`, url, e.message);
      return;
    }
    if (!mpd || (!mpd.video.length && !mpd.audio.length)) return;
    if (check) await check(mpd);
    this.addSegmented(page, { gen, kind, url, mpd, ctx });
  }

  addSegmented(page, { gen, kind, url, mpd, ctx, ...extra }) {
    const tracksOf = (videoRep) => [videoRep, mpd.audio[0]].filter(Boolean);
    const qualities = dedupe(
      (mpd.video.length ? mpd.video : mpd.audio).map((r) => ({
        label: labelOf(r.width, r.height, r.bandwidth),
        height: r.height,
        bandwidth: r.bandwidth,
        reps: mpd.video.length ? tracksOf(r) : [r],
      }))
    );
    return this.addVideo(page, {
      gen,
      kind,
      url,
      quality: qualities[0].label,
      qualities,
      duration: mpd.duration,
      protection: mpd.protection,
      canDownload: !mpd.live,
      reason: mpd.live ? 'Live DASH streams are not supported yet.' : null,
      paths: filePaths(mpd),
      ...extra,
      ...ctx,
    });
  }

  // The text of a page's HTML or JSON that holds a stream manifest (bodies.js):
  // an MPD inside the page's data (Facebook, Instagram, Threads), or
  // Bilibili's `dash` object. Each is listed like a DASH stream, as one entry
  // with every quality and the audio; it replaces the entry of the files the
  // player fetched in pieces for the same video.
  inspectBody(page, { url, text, gen }) {
    if (gen !== page.generation || this.pages.get(page.wc.id) !== page || isAdUrl(url)) return;
    let found = [];
    try {
      found = findEmbedded(text, url);
    } catch (e) {
      console.error('[embedded]', e.message);
    }
    const pageUrl = page.wc.getURL() || url;
    for (const mpd of found) {
      // The Referer the page's player sends for these files: a browser's default
      // (strict-origin-when-cross-origin) gives a file on another site only the
      // page's origin. Bilibili's CDN answers 403 to the whole page address.
      const file = (mpd.video[0] || mpd.audio[0])?.parts[0]?.uri;
      const sameSite = file && new URL(file).origin === new URL(pageUrl).origin;
      const ctx = { referer: sameSite ? pageUrl : `${new URL(pageUrl).origin}/`, userAgent: this.ses.getUserAgent() };
      this.reading(page, () => this.addEmbedded(page, url, mpd, ctx));
    }
  }

  async addEmbedded(page, url, mpd, ctx) {
    const gen = page.generation;
    const paths = filePaths(mpd);
    // Already listed (the same data found twice, or the same files as a manifest of their own).
    const listed = () => paths.size && this.pageVideos(page).some((v) => v.paths && [...paths].every((p) => v.paths.has(p)));
    if (listed()) return;
    // A protected stream may say so only in its files: their first bytes.
    const best = mpd.video[0] || mpd.audio[0];
    const first = best?.parts[0];
    if (mpd.protection !== 'drm' && first?.whole) {
      try {
        if (hasDrmBoxes(await this.fetchBytes(first.uri, [0, 4095], ctx.referer))) mpd.protection = 'drm';
      } catch (e) {
        console.error('[embedded] first bytes not read', e.message);
      }
    }
    if (gen !== page.generation || listed()) return;
    const v = this.addSegmented(page, { gen, kind: 'dash', url, mpd, ctx, source: mpd.format === 'bilibili' ? 'bilibili' : 'page data' });
    if (!v) return;
    // The files the player fetched in pieces are this video: their entry goes.
    for (const old of this.pageVideos(page)) if (old.kind === 'pieces' && old.files.some((f) => paths.has(new URL(f.url).pathname))) this.videos.delete(old.id);
    this.emit('change');
  }

  // The paths of the files the page's manifests name, which the player may
  // also fetch in pieces.
  claimedPaths(page) {
    const out = new Set();
    for (const v of this.pageVideos(page)) for (const p of v.paths || []) out.add(p);
    return out;
  }

  handleHls(page, url, ctx) {
    return this.reading(page, () => this.readHls(page, url, ctx));
  }

  async readHls(page, url, ctx) {
    const gen = page.generation;
    let text;
    try {
      const res = await this.fetchText(url, ctx.referer);
      text = res;
    } catch (e) {
      console.error('[hls] fetch failed', url, e.message);
      return;
    }
    const pl = parseM3u8(text, url);
    if (!pl) return;
    if (page.childUrls.has(url) || page.generation !== gen) return; // a master claimed it meanwhile, or the page changed

    if (pl.isMaster) {
      const children = [...pl.variants.map((v) => v.uri), ...pl.renditions.map((r) => r.uri)];
      for (const c of children) {
        page.childUrls.add(c);
        // A bare child address gets the master's query (partUrl, for signed CDNs), but the
        // page's player may ask for it bare (X: `?tag=14`, Reddit): both are this master's.
        const bare = new URL(c);
        if (bare.search && bare.search === new URL(url).search) {
          bare.search = '';
          page.childUrls.add(bare.href);
        }
      }
      for (const [id, v] of this.videos) if (v.page === page && page.childUrls.has(v.url)) this.videos.delete(id);
      const best = pl.variants.find((v) => !v.audioOnly) || pl.variants[0];
      // Keys usually sit in the media playlist, so read the best one too.
      let protection = pl.protection;
      let duration = null;
      try {
        const res = await this.fetchText(best.uri, ctx.referer);
        const media = parseM3u8(res, best.uri);
        if (media) {
          duration = media.duration || null;
          if (media.protection === 'drm' || (media.protection === 'encrypted' && protection === 'none')) protection = media.protection;
        }
      } catch (e) {
        console.error('[hls] variant fetch failed', e.message);
      }
      // An audio-only variant is never a video quality: it comes last, as "audio only".
      const withVideo = pl.variants.filter((v) => !v.audioOnly);
      const audioOnly = withVideo.length ? pl.variants.find((v) => v.audioOnly) : null;
      const qualities = dedupe(
        (withVideo.length ? withVideo : pl.variants).map((v) => {
          const [width, height] = v.resolution ? v.resolution.split('x').map(Number) : [null, null];
          return { label: labelOf(width, height, v.bandwidth), height, bandwidth: v.bandwidth, streamUrl: v.uri, audioUrl: audioFor(v, pl.renditions)?.uri || null };
        })
      );
      if (audioOnly) qualities.push({ label: 'audio only', audioOnly: true, height: null, bandwidth: audioOnly.bandwidth, streamUrl: audioOnly.uri, audioUrl: null });
      this.addVideo(page, {
        gen,
        kind: 'hls',
        url,
        quality: qualities[0].label,
        qualities,
        duration,
        protection,
        ...ctx,
      });
    } else {
      this.addVideo(page, {
        gen,
        kind: 'hls',
        url,
        quality: null,
        qualities: [{ label: 'default', streamUrl: url, audioUrl: null }],
        duration: pl.duration || null,
        protection: pl.protection,
        ...ctx,
      });
    }
  }

  addVideo(page, { gen = page.generation, ...v }) {
    // Found for a page that has closed or moved on meanwhile.
    if (this.pages.get(page.wc.id) !== page || gen !== page.generation) return null;
    const protection = v.protection || 'none';
    const { canDownload, reason } = verdict(protection, v.canDownload, v.reason);
    // A stream explains the parts: the "unsupported" line goes.
    if (STREAM_KINDS.has(v.kind) && page.unsupported) {
      this.videos.delete(page.unsupported.id);
      page.unsupported = null;
    }
    const id = `v${this.nextVideo++}`;
    const video = {
      id,
      page,
      pageUrl: page.wc.getURL(),
      pageTitle: page.wc.getTitle(),
      foundAt: new Date().toISOString(),
      ...v,
      protection,
      canDownload,
      reason,
    };
    this.videos.set(id, video);
    this.emit('change');
    // A second video: look at the page's elements now to tell the main one.
    if (this.pageVideos(page).length > 1) this.scanMedia(page);
    return video;
  }

  // YouTube: read the player's answers only until its video is listed with its length.
  youtubeWanted(page) {
    const id = youtubeId(page.wc.getURL());
    if (!id) return false;
    const v = this.pageVideos(page).find((x) => x.kind === 'youtube' && x.videoId === id);
    return !v || !v.duration;
  }

  // An answer YouTube's player got on this page. Listed once it carries the
  // watch page's own video (an ad has another video id); its length comes from
  // the formats' end times.
  youtubeAnswer(page, answer) {
    const id = youtubeId(page.wc.getURL());
    if (!id || this.pages.get(page.wc.id) !== page) return;
    const mine = answer.segments.some((s) => s.videoId === id) || answer.formats.some((f) => f.videoId === id);
    if (!mine) return;
    page.ytId = id;
    const ends = answer.formats.filter((f) => f.videoId === id && f.endMs).map((f) => f.endMs / 1000);
    const duration = ends.length ? Math.max(...ends) : null;
    let v = this.pageVideos(page).find((x) => x.kind === 'youtube' && x.videoId === id);
    if (v) {
      if (!v.duration && duration) {
        v.duration = duration;
        this.emit('change');
      }
      return;
    }
    v = this.addVideo(page, {
      kind: 'youtube',
      videoId: id,
      url: page.wc.getURL(),
      duration,
      quality: 'as played',
      qualities: [{ label: 'as played', yt: null }],
      referer: page.wc.getURL(),
    });
    if (v) this.refreshYoutube(page, true);
  }

  // The qualities YouTube's player on the page offers, and the one it plays.
  async refreshYoutube(page, now = false) {
    const id = page.ytId;
    const v = id && this.pageVideos(page).find((x) => x.kind === 'youtube' && x.videoId === id);
    if (!v || page.ytRefreshing || (!now && Date.now() - (page.ytRefreshed || 0) < 3000)) return;
    page.ytRefreshing = true;
    try {
      const info = await Promise.race([page.wc.mainFrame.executeJavaScript(playerInfo(id)), sleep(SCAN_TIMEOUT).then(() => null)]);
      const qualities = qualitiesOf(info?.levels);
      if (qualities.length) {
        const playing = labelOfQuality(info.quality) || qualities[0].label;
        const changed = qualities.map((q) => q.label).join() !== v.qualities.map((q) => q.label).join() || playing !== v.quality;
        v.qualities = qualities;
        v.quality = qualities.some((q) => q.label === playing) ? playing : qualities[0].label;
        v.pageTitle = page.wc.getTitle() || v.pageTitle; // YouTube changes the title after moving to a video
        if (changed) this.emit('change');
      }
    } catch {
      // The page is between loads: next time.
    } finally {
      page.ytRefreshing = false;
      page.ytRefreshed = Date.now();
    }
  }

  // Forget the videos of the previous page when a tab opens a new page.
  reset(wc) {
    const page = this.pageOf(wc);
    if (!page) return;
    page.generation++;
    page.navigating = true;
    page.seen.clear();
    page.childUrls.clear();
    page.parts = 0;
    page.pending = 0;
    page.pieces.clear();
    page.probing = 0;
    page.unsupported = null;
    page.media = [];
    page.order = '';
    page.ytId = null;
    for (const [id, v] of this.videos) if (v.page === page) this.videos.delete(id);
    this.emit('change');
  }

  // A page's videos in the order they were found.
  pageVideos(page) {
    return [...this.videos.values()].filter((v) => v.page === page);
  }

  // The videos of one page (default: the first page, the agent's), the main
  // one first (see rank).
  listVideos(wc = this.wc) {
    const page = this.pages.get(wc?.id);
    return page ? this.rank(page, this.pageVideos(page)) : [];
  }

  // Looks at the page's <video> elements (every frame), then re-ranks; the
  // list changes only when the order does.
  async scanMedia(page) {
    if (page.scanning) return;
    const gen = page.generation;
    page.scanning = true;
    try {
      if (page.wc.isDestroyed()) return;
      const main = page.wc.mainFrame;
      const frames = main.framesInSubtree;
      const run = (f, code) => Promise.race([f.executeJavaScript(code).catch(() => []), sleep(SCAN_TIMEOUT).then(() => [])]);
      const found = await Promise.all(frames.map((f) => run(f, MEDIA_SCAN)));
      if (page.generation !== gen || this.pages.get(page.wc.id) !== page) return;
      // An iframe's videos are measured inside it: placed on the page by its
      // iframe element, when the main frame has exactly one with that address.
      const needOffsets = this.thumbs && found.some((list, i) => frames[i] !== main && Array.isArray(list) && list.length);
      const iframes = needOffsets ? await run(main, FRAME_SCAN) : [];
      const offset = (f) => {
        if (f === main) return { x: 0, y: 0 };
        if (f.parent !== main || !Array.isArray(iframes)) return null;
        const same = iframes.filter((x) => x && x.src === f.url);
        return same.length === 1 ? { x: Number(same[0].x) || 0, y: Number(same[0].y) || 0 } : null;
      };
      page.media = found.flatMap((list, i) => {
        if (!Array.isArray(list)) return [];
        const at = offset(frames[i]);
        // frame: the address of the iframe it plays in (null: the page itself).
        const frame = frames[i] === main ? null : String(frames[i].url || '');
        return list.slice(0, 50).map(cleanMedia).filter(Boolean).map((m) => (at ? { ...m, frame, x: m.x + at.x, y: m.y + at.y } : { ...m, frame, w: 0, h: 0 }));
      });
    } catch {
      // A page between loads: try again next time.
    } finally {
      page.scanning = false;
    }
    this.foldPlain(page);
    const order = this.listVideos(page.wc).map((v) => `${v.id}:${Math.round(v.duration || 0)}`).join();
    if (order !== page.order) {
      page.order = order;
      this.emit('change');
    }
    if (this.wantsThumbs(page)) this.takeThumbs(page);
  }

  // The page in front has videos without a thumbnail that may still get one.
  wantsThumbs(page) {
    return this.thumbs && page === this.active && this.pageVideos(page).some((v) => !v.thumb && v.kind !== 'unsupported');
  }

  // Takes the thumbnails that can be taken now: the part of the page where a
  // video shows a picture (rank matched each video to its element). No request
  // goes anywhere: it is a picture of what the page already shows.
  async takeThumbs(page) {
    if (page.thumbing) return;
    page.thumbing = true;
    const gen = page.generation;
    let changed = false;
    try {
      for (const v of this.listVideos(page.wc)) {
        if (v.thumb || v.kind === 'unsupported') continue;
        const m = v.element;
        // The element's poster while it has drawn no frame yet (Facebook's
        // blurred one, a spinner on it): only when no frame of the video's own
        // can be had (YouTube, DRM, a failed try).
        const posterOnly = m && m.poster && m.ready < 2 && fitsOnScreen(m) && (v.frame === 'failed' || !this.wantsFrame(v));
        if (!m || !(showsPicture(m) || posterOnly)) continue;
        // Checked again right before the picture, more strictly.
        if (!(await this.uncovered(page, m))) continue;
        const rect = { x: Math.round(m.x), y: Math.round(m.y), width: Math.round(m.w), height: Math.round(m.h) };
        const img = await Promise.race([page.wc.capturePage(rect).catch(() => null), sleep(SCAN_TIMEOUT).then(() => null)]);
        if (!img || img.isEmpty() || page.generation !== gen || this.videos.get(v.id) !== v) continue;
        v.thumb = toThumb(img);
        changed = true;
      }
    } catch (e) {
      console.error('[thumbs]', e.message);
    } finally {
      page.thumbing = false;
    }
    if (changed) this.emit('change');
    // The rest: a frame from the video itself, in the background.
    for (const v of this.listVideos(page.wc)) {
      if (this.framing >= FRAMES_AT_ONCE) break;
      if (v.thumb || v.frame || Date.now() - Date.parse(v.foundAt) < FRAME_AFTER) continue;
      if (this.wantsFrame(v)) this.grabFrame(page, v);
      else if (v.kind === 'youtube' && v.videoId) this.grabPageImage(page, v);
    }
  }

  // Whether a video's area shows the video right now, checked at a grid of
  // points by the page's DevTools hit test, which, unlike the page's own,
  // also hits what has pointer-events: none (YouTube's consent dialog while
  // it opens let the page's hit test through to the page below it). Every
  // point must land in the video's player (or in the iframe it plays in).
  // Without DevTools (they are open): the page's own hit test, strictly.
  async uncovered(page, m) {
    const wc = page.wc;
    const points = COVER_POINTS.map(([fx, fy]) => [m.x + m.w * fx, m.y + m.h * fy]);
    const group = 'downloader-cover';
    const send = (method, params) => wc.debugger.sendCommand(method, params);
    const check = async () => {
      try {
        cdp(wc);
      } catch {
        if (m.frame) return !m.covered;
        return (await wc.mainFrame.executeJavaScript(SHOWS_PLAYER(m.src, points)).catch(() => false)) === true;
      }
      try {
        // The DevTools hit test takes the point on the whole page, scroll included.
        const { result } = await send('Runtime.evaluate', { expression: '[scrollX, scrollY]', returnByValue: true });
        const [sx, sy] = Array.isArray(result?.value) ? result.value : [0, 0];
        const hits = new Set();
        for (const [x, y] of points) hits.add((await send('DOM.getNodeForLocation', { x: Math.round(x + sx), y: Math.round(y + sy), ignorePointerEventsNone: true })).backendNodeId);
        for (const backendNodeId of hits) {
          const { object } = await send('DOM.resolveNode', { backendNodeId, objectGroup: group });
          const r = await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: IN_PLAYER, arguments: [{ value: m.src }, { value: m.frame || '' }], returnByValue: true });
          if (r.result?.value !== true) return false;
        }
        return true;
      } finally {
        send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => {});
      }
    };
    return Promise.race([check().catch(() => false), sleep(SCAN_TIMEOUT).then(() => false)]);
  }

  // YouTube's card when its player can't be pictured (a consent dialog over
  // it): the video's picture on YouTube's image server, the one the page has
  // loaded, else the one its markup names (youtube.js, pageImage). Never a
  // frame: the app sends nothing of its own to googlevideo.com.
  async grabPageImage(page, v) {
    const gen = page.generation;
    v.frame = 'trying';
    try {
      const { nativeImage } = await import('electron');
      const decode = (buf) => {
        const img = nativeImage.createFromBuffer(buf);
        return img.isEmpty() ? null : img;
      };
      const fetch = async (url) => {
        const res = await this.request(url, { referer: page.wc.getURL(), cache: 'default' });
        if (!/^image\//i.test(res.headers.get('content-type') || '')) throw new Error('not an image');
        return readUpTo(res, 0, 4 * 1048576 - 1);
      };
      const got = await Promise.race([pageImage(page.wc, v.videoId, { fetch, accept: (b) => !!decode(b) }), sleep(FRAME_TIMEOUT).then(() => null)]);
      if (!got) throw new Error('no picture named');
      if (page.generation !== gen || this.videos.get(v.id) !== v || v.thumb) return;
      v.thumb = toThumb(withoutBars(decode(got.buf)));
      v.frame = 'done';
      if (process.env.DOWNLOADER_DEBUG) console.error('[thumbs] youtube picture', got.from, got.url);
      this.emit('change');
    } catch (e) {
      v.frame = 'failed';
      if (process.env.DOWNLOADER_DEBUG) console.error('[thumbs] no youtube picture for', v.id, e.message);
    }
  }

  // Whether a frame may be taken from the video's own bytes: a video that
  // downloads (no DRM, no encryption), never YouTube's (the app sends no
  // request of its own to googlevideo.com).
  wantsFrame(v) {
    return v.canDownload && v.protection === 'none' && !['youtube', 'unsupported'].includes(v.kind) && !isGoogleVideo(v.url);
  }

  // Takes a frame from the start of the video (frames.js), fetched like a
  // download: the page's cookies and Referer. Once per video; the panel
  // never waits for it.
  async grabFrame(page, v) {
    const gen = page.generation;
    v.frame = 'trying';
    this.framing++;
    const net = { text: (u) => this.fetchText(u, v.referer), some: (u, range, max) => this.fetchSome(u, range, v.referer, max) };
    try {
      const url = await Promise.race([frameThumb(v, net), sleep(FRAME_TIMEOUT).then(() => Promise.reject(new Error('timed out')))]);
      if (page.generation !== gen || this.videos.get(v.id) !== v || v.thumb) return;
      v.thumb = url;
      v.frame = 'done';
      this.emit('change');
    } catch (e) {
      v.frame = 'failed';
      if (process.env.DOWNLOADER_DEBUG) console.error('[thumbs] no frame for', v.id, e.message);
    } finally {
      this.framing--;
    }
  }

  // "Clear the list" in the window: the found videos of this page (they come
  // back when the page is opened again) and the finished downloads. Running
  // and waiting downloads stay; files stay on disk.
  clear(wc) {
    const page = this.pageOf(wc);
    if (page) for (const [id, v] of this.videos) if (v.page === page) this.videos.delete(id);
    // A failed download leaves the list with what it had fetched (no Retry any more).
    for (const [id, d] of this.downloads) {
      if (d.state === 'failed') this.cleanup(d);
      if (d.state === 'done' || d.state === 'failed' || d.state === 'cancelled') this.downloads.delete(id);
    }
    if (page) page.order = '';
    this.save();
    this.emit('change');
  }

  // One video reached two ways: the plain file a <video> element plays, and a
  // track of a manifest (Threads: its page carries an MPD whose 720p file has
  // the same address path as the file that plays; the query differs). Same
  // path and the same length (within half a second, once the element has read
  // the file's length): the plain file goes, the manifest's entry stays (every
  // quality, and the audio) and is matched to that element from then on.
  foldPlain(page) {
    const videos = this.listVideos(page.wc); // ranking fills in the plain files' lengths
    const manifests = videos.filter((v) => v.paths?.size && v.canDownload && v.duration);
    if (!manifests.length) return;
    for (const f of videos) {
      if (f.kind !== 'file' || !f.duration) continue;
      const into = manifests.find((s) => s.paths.has(new URL(f.url).pathname) && Math.abs(s.duration - f.duration) <= 0.5);
      if (!into) continue;
      (into.playedAs ??= new Set()).add(f.url);
      this.videos.delete(f.id);
    }
  }

  // The main video first: the one playing with sound, else one that isn't a
  // short muted preview, the biggest on screen, the longest, the sharpest;
  // ties keep the order found. A video is matched to the element that plays
  // it: by address for a plain file, by length for a stream (its element
  // plays a blob: address).
  rank(page, videos) {
    const media = page.media;
    const better = (a, b) => withSound(b) - withSound(a) || isPreview(a) - isPreview(b) || b.area - a.area;
    // Several elements may play one file (w3schools shows it twice): the best one counts.
    const byUrl = new Map();
    for (const m of media) if (/^https?:/.test(m.src) && (!byUrl.has(m.src) || better(m, byUrl.get(m.src)) < 0)) byUrl.set(m.src, m);
    const streams = media.filter((m) => !/^https?:/.test(m.src));
    const element = new Map();
    for (const v of videos) {
      let m = v.kind === 'file' ? byUrl.get(v.url) : null;
      // A manifest's entry that a plain file was folded into (foldPlain): that file's element.
      for (const u of v.playedAs || []) m ||= byUrl.get(u);
      if (!m && v.kind !== 'file') {
        // Of several videos within the tolerance, an element plays the one nearest to its length.
        const nearest = (x) => videos.every((o) => o.kind === 'file' || !o.duration || Math.abs(x.duration - v.duration) <= Math.abs(x.duration - o.duration) + 0.05);
        const fits = streams.filter((x) => (v.kind === 'unsupported' ? x.src : sameLength(x.duration, v.duration) && nearest(x)));
        m = fits.sort(better)[0];
      }
      // A plain file's length is known once its element has read it.
      if (m && v.kind === 'file' && !v.duration && m.duration) v.duration = m.duration;
      element.set(v, m);
      v.element = m; // for its thumbnail
    }
    const height = (v) => v.qualities?.[0]?.height || 0;
    const num = (v) => Number(v.id.slice(1));
    return [...videos].sort((a, b) => {
      const ma = element.get(a);
      const mb = element.get(b);
      return (
        withSound(mb) - withSound(ma) ||
        isPreview(ma) - isPreview(mb) ||
        (mb?.area || 0) - (ma?.area || 0) ||
        (b.duration || 0) - (a.duration || 0) ||
        height(b) - height(a) ||
        (b.size || 0) - (a.size || 0) ||
        num(a) - num(b)
      );
    });
  }

  // The file name a video gets by default (no extension): the page's title
  // without the links in it, else the file's own name; made safe for every
  // file system.
  defaultName(v) {
    let fromUrl = '';
    try {
      fromUrl = decodeURIComponent(path.basename(new URL(v.url).pathname)).replace(/\.[a-z0-9]{2,4}$/i, '');
    } catch {}
    return safeName(withoutLinks(v.pageTitle) || fromUrl);
  }

  // The saved file's extension: streams become MP4; plain files keep theirs.
  extension(v) {
    if (v.kind !== 'file') return '.mp4';
    try {
      return path.extname(new URL(v.url).pathname).toLowerCase() || '.mp4';
    } catch {
      return '.mp4';
    }
  }

  // name: the file name to save as (no folder; the extension is added). Not
  // given: the default name, plus the quality when one other than the default
  // was asked for. folder: see resolveFolder (names.js); created if missing.
  download(videoId, { folder, quality, name } = {}) {
    const v = this.videos.get(videoId);
    if (!v) throw new Error(`No video with id "${videoId}". Call list_videos to see the current ids.`);
    if (!v.canDownload) throw new Error(`Cannot download ${videoId}: ${v.reason}`);
    // No quality asked: the default one from Settings (or the nearest lower).
    const set = this.settings();
    const def = pickDefault(v.qualities, set.quality);
    const q = quality == null || quality === '' ? def : pickQuality(v, quality);
    const dir = folder ? resolveFolder(folder, set.folder) : set.folder;
    if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new Error(`"${dir}" is a file, not a folder.`);
    const created = !fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });
    const ext = this.extension(v);
    let base = name != null && String(name).trim() ? userName(name, ext) : '';
    if (!base) {
      base = this.defaultName(v);
      if (q && def && q.label !== def.label) base += ` ${q.label}`;
    }
    const file = uniquePath(dir, base, ext);
    const dl = {
      id: `d${this.nextDownload++}`,
      videoId,
      quality: q?.label ?? null,
      state: 'queued',
      progress: 0,
      bytes: 0,
      file,
      folderCreated: created,
      error: null,
      note: null,
      startedAt: new Date().toISOString(),
      // For its History entry: the video's entry goes when the page changes.
      pageUrl: v.pageUrl ?? null,
      pageTitle: v.pageTitle ?? null,
      duration: v.duration ?? null,
      kind: v.kind,
      thumb: v.thumb ?? null,
      // What to fetch, kept so a paused download can go on, also after a restart.
      job: this.jobOf(v, q),
    };
    this.downloads.set(dl.id, dl);
    // Reserve the name so a second download does not pick the same file.
    fs.writeFileSync(file, '');
    // Only so many run at once (Settings); the rest wait as "queued", in order.
    this.waiting.push(dl);
    this.startWaiting();
    this.save();
    this.emit('change');
    return dl;
  }

  // Everything a download needs to start (or go on) without the page: plain
  // data, saved as JSON with the unfinished downloads.
  jobOf(v, q) {
    if (v.kind === 'file') return { kind: 'file', url: v.url, referer: v.referer };
    if (v.kind === 'youtube') return { kind: 'youtube', watchUrl: `${new URL(v.url).origin}/watch?v=${v.videoId}`, videoId: v.videoId, yt: q?.yt ?? null };
    const tracks =
      v.kind === 'hls'
        ? [{ name: 'video', hls: q.streamUrl }, ...(q.audioUrl ? [{ name: 'audio', hls: q.audioUrl }] : [])]
        : v.kind === 'pieces'
          ? // Whole files, fetched in ranges; the address the player used last.
            q.files.map((f, i) => ({ name: i === 0 ? 'video' : 'audio', whole: f.url }))
          : q.reps.map((r, i) => ({ name: i === 0 ? 'video' : 'audio', parts: r.parts.map((p) => (p.data ? { b64: p.data.toString('base64') } : { uri: p.uri, range: p.range ?? null })) }));
    return { kind: 'segments', referer: v.referer, tracks };
  }

  // The quality download() takes for this video when none is asked for.
  defaultQuality(v) {
    return v.canDownload ? (pickDefault(v.qualities, this.settings().quality)?.label ?? null) : null;
  }

  // Starts waiting downloads while fewer than the allowed number run.
  startWaiting() {
    const max = this.settings().parallel || Infinity;
    let running = [...this.downloads.values()].filter((d) => d.state === 'downloading').length;
    while (this.waiting.length && running < max) {
      this.start(this.waiting.shift());
      running++;
    }
  }

  // Runs a download (again). A run that is still stopping (just paused) ends
  // first, so two never write the same files.
  start(dl) {
    const run = { abort: new AbortController() };
    const before = dl.settled ?? Promise.resolve();
    const resumed = dl.bytes > 0 || dl.progress > 0;
    dl.run = run;
    dl.state = 'downloading';
    dl.error = null;
    dl.retry = null;
    dl.settled = before
      .then(() => this.runJob(dl, run.abort.signal, resumed))
      .then(
        () => this.finish(dl, run, null),
        (e) => this.finish(dl, run, e.stopped ? 'stopped' : e.message)
      );
    this.save();
    this.emit('change');
  }

  async runJob(dl, signal, resumed) {
    if (signal.aborted) throw Object.assign(new Error('stopped'), { stopped: true });
    const job = dl.job;
    const progress = (f, bytes) => {
      dl.progress = f;
      dl.bytes = bytes;
      dl.retry = null;
      this.emit('change');
    };
    // A dropped connection: the card says it tries again.
    const onRetry = (n, of, e) => {
      dl.retry = `Connection lost (${e.message}). Trying again (${n} of ${of})…`;
      if (process.env.DOWNLOADER_DEBUG) console.error('[retry]', dl.id, dl.retry);
      this.emit('change');
    };
    if (job.kind === 'file') {
      return downloadFile({
        url: job.url,
        file: dl.file,
        signal,
        fetch: (url, { from, signal }) => this.request(url, { referer: job.referer, range: from > 0 ? [from, null] : null, signal }),
        progress,
        onRetry,
        onNote: (note) => {
          dl.note = note;
          this.emit('change');
        },
      });
    }
    if (job.kind === 'youtube') return this.downloadYoutube(dl, job, signal, resumed, progress);
    const net = this.net(job.referer);
    const tracks = job.tracks.map((t) => ({
      name: t.name,
      parts: t.hls ? () => hlsParts(t.hls, net) : t.whole ? async () => [{ uri: t.whole, whole: true }] : async () => t.parts,
    }));
    return downloadTracks({ tracks, file: dl.file, net, signal, progress, onRetry });
  }

  // YouTube: its player plays the video in a hidden page while the app keeps
  // what it receives (youtube.js); then ffmpeg joins video and audio. A pause
  // closes that page; going on starts the capture over (the player can't
  // continue where it stopped), and the card says so.
  async downloadYoutube(dl, job, signal, resumed, progress) {
    if (!this.openHidden) throw new Error('This build cannot play YouTube in the background.');
    const dir = `${dl.file}.parts`;
    fs.rmSync(dir, { recursive: true, force: true });
    if (resumed) {
      dl.note = "YouTube's player can't continue where it stopped, so this download started over.";
      dl.progress = 0;
      dl.bytes = 0;
    }
    try {
      const { tracks } = await captureYoutube({
        open: async () => {
          const page = await this.openHidden();
          this.hidden.add(page.wc.id);
          return { wc: page.wc, close: () => (this.hidden.delete(page.wc.id), page.close()) };
        },
        watchUrl: job.watchUrl,
        videoId: job.videoId,
        quality: job.yt,
        dir,
        signal,
        progress,
      });
      await remux(tracks, dl.file, signal);
    } catch (e) {
      if (signal.aborted) throw Object.assign(new Error('stopped'), { stopped: true });
      throw e;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  onWillDownload(item, wc) {
    // The hidden page YouTube's player plays in never downloads anything.
    if (wc && this.hidden.has(wc.id)) return item.cancel();
    // The app fetches its own downloads itself (segments.js), so every download
    // the browser starts was started by a page, and is never saved silently.
    // A video is listed like any found video, to download with a click or a tool call.
    const url = item.getURL();
    const mime = item.getMimeType() || '';
    item.cancel();
    const isVideo = /^(video|audio)\//.test(mime) || PLAIN_EXT.test(new URL(url).pathname);
    const page = this.pageOf(wc);
    if (isVideo && isAdUrl(url)) return;
    if (isVideo && page && !page.seen.has(url)) {
      page.seen.add(url);
      this.addVideo(page, { kind: 'file', url, mime: mime || null, size: item.getTotalBytes() || null, referer: page.wc.getURL(), canDownload: true, offeredByPage: true });
    } else if (!isVideo) {
      console.error('[safety] blocked a download the page started by itself:', url);
    }
  }

  // --- Pause, resume, cancel ---
  // pause: a running download stops at once and keeps what it has; a waiting
  // one leaves the line. resume: a paused or failed one (Retry) goes back in
  // line, or starts now when a place is free; a waiting one starts now (ahead
  // of the line, even past "Downloads at once"). cancel: stops it and removes
  // what it had fetched and the file that reserved its name.
  pause(id) {
    const dl = this.getDownload(id);
    if (dl.state === 'queued') this.waiting = this.waiting.filter((d) => d !== dl);
    else if (dl.state === 'downloading') dl.run?.abort.abort();
    else if (dl.state !== 'paused') throw new Error(`Download ${id} is ${dl.state}; only a running or waiting download can be paused.`);
    dl.state = 'paused';
    dl.retry = null;
    this.save();
    this.emit('change');
    this.startWaiting();
    return dl;
  }

  resume(id) {
    const dl = this.getDownload(id);
    if (dl.state === 'queued') {
      this.waiting = this.waiting.filter((d) => d !== dl);
      this.start(dl);
      return dl;
    }
    if (dl.state === 'downloading') return dl;
    if (dl.state !== 'paused' && dl.state !== 'failed') throw new Error(`Download ${id} is ${dl.state}; only a paused, failed or waiting download can be resumed.`);
    dl.state = 'queued';
    dl.error = null;
    this.waiting.push(dl);
    this.startWaiting();
    this.save();
    this.emit('change');
    return dl;
  }

  cancel(id) {
    const dl = this.getDownload(id);
    if (dl.state === 'done') throw new Error(`Download ${id} is already done; the file stays.`);
    if (dl.state === 'cancelled') return dl;
    this.waiting = this.waiting.filter((d) => d !== dl);
    dl.run?.abort.abort();
    dl.state = 'cancelled';
    dl.retry = null;
    dl.progress = 0;
    dl.bytes = 0;
    // The files go once the run has stopped writing them.
    (dl.settled ?? Promise.resolve()).then(() => this.cleanup(dl));
    this.save();
    this.emit('change');
    this.startWaiting();
    return dl;
  }

  // What an unfinished download left on disk: the partial file, the parts
  // folder and the (empty or half-made) file that reserved its name.
  cleanup(dl) {
    for (const f of [`${dl.file}.part`, `${dl.file}.parts`, dl.file]) fs.rmSync(f, { recursive: true, force: true });
  }

  finish(dl, run, error) {
    if (dl.run !== run) return; // an older run, already replaced
    dl.run = null;
    dl.retry = null;
    // Paused or cancelled on purpose: the state is already set.
    if (dl.state === 'paused' || dl.state === 'cancelled') {
      this.save();
      this.emit('change');
      this.startWaiting();
      return;
    }
    // A thumbnail that came while it downloaded.
    const v = this.videos.get(dl.videoId);
    if (!dl.thumb) dl.thumb = v?.thumb ?? null;
    if (!dl.duration) dl.duration = v?.duration ?? null;
    dl.finishedAt = new Date().toISOString();
    if (error) {
      // What was fetched stays, so Retry goes on from there.
      dl.state = 'failed';
      dl.error = error;
    } else {
      dl.state = 'done';
      dl.progress = 1;
      try {
        dl.bytes = fs.statSync(dl.file).size;
      } catch {}
    }
    this.save();
    this.emit('change');
    this.emit('download-finished', dl);
    this.startWaiting();
  }

  // --- Unfinished downloads across a restart ---
  // Every one that isn't done or cancelled, written at each change of state
  // (not of progress: what a download has is on disk). They come back paused.
  save() {
    if (!this.store) return;
    const keep = [...this.downloads.values()].filter((d) => d.state !== 'done' && d.state !== 'cancelled' && d.job);
    const list = keep.map(({ run, settled, retry, ...d }) => ({ ...d, state: 'paused' }));
    try {
      fs.mkdirSync(path.dirname(this.store), { recursive: true });
      const tmp = `${this.store}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(list));
      fs.renameSync(tmp, this.store);
    } catch (e) {
      console.error('[downloads] could not save the unfinished downloads:', e.message);
    }
  }

  restore() {
    if (!this.store) return;
    let list = [];
    try {
      list = JSON.parse(fs.readFileSync(this.store, 'utf8'));
    } catch {
      return;
    }
    for (const d of Array.isArray(list) ? list : []) {
      if (!d?.id || !d.job || !d.file) continue;
      // Its video was on a page of the last run: video ids start again, so it belongs to none.
      const dl = { ...d, videoId: null, state: 'paused', error: null };
      if (d.job.kind === 'youtube') Object.assign(dl, { bytes: 0, progress: 0 });
      else dl.bytes = d.job.kind === 'file' ? (fs.existsSync(`${d.file}.part`) ? fs.statSync(`${d.file}.part`).size : 0) : partsDone(d.file);
      if (!fs.existsSync(d.file)) {
        try {
          fs.mkdirSync(path.dirname(d.file), { recursive: true });
          fs.writeFileSync(d.file, ''); // keep the name reserved
        } catch {}
      }
      this.downloads.set(dl.id, dl);
      this.nextDownload = Math.max(this.nextDownload, Number(String(dl.id).slice(1)) + 1 || 1);
    }
  }

  getDownload(id) {
    const dl = this.downloads.get(id);
    if (!dl) throw new Error(`No download with id "${id}".`);
    return dl;
  }

  listDownloads() {
    return [...this.downloads.values()];
  }

  // Resolves once the download is not running or waiting any more (done,
  // failed, paused or cancelled), or after timeoutMs.
  waitForDownload(id, timeoutMs) {
    const dl = this.getDownload(id);
    const busy = () => dl.state === 'queued' || dl.state === 'downloading';
    if (!busy() || timeoutMs <= 0) return Promise.resolve(dl);
    return new Promise((resolve) => {
      const check = () => {
        if (busy()) return;
        clearTimeout(t);
        this.off('change', check);
        resolve(dl);
      };
      const t = setTimeout(() => {
        this.off('change', check);
        resolve(dl);
      }, timeoutMs);
      this.on('change', check);
    });
  }
}
