// The core: watches every network response of the built-in browser, keeps the
// list of videos it found, and downloads them. Both the MCP server (for agents)
// and the window (for people) use this same object.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { parseM3u8, audioFor } from './hls.js';
import { parseMpd } from './dash.js';
import { downloadTracks, hlsParts } from './segments.js';

// Our own requests carry the page's Referer in this header; it is swapped for a
// real Referer just before sending (Chromium refuses a cross-site Referer set
// directly on the request).
const REFERER_MARK = 'x-downloader-referer';
const PLAIN_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;

function lowerHeaders(h = {}) {
  const out = {};
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
  return out;
}

function sanitize(name) {
  const clean = String(name || 'video')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return clean || 'video';
}

function uniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext);
  for (let n = 2; fs.existsSync(p); n++) p = path.join(dir, `${base} (${n})${ext}`);
  return p;
}

// "720p" from a height, else the bitrate.
function labelOf(height, bandwidth) {
  if (height) return `${height}p`;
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

export class Core extends EventEmitter {
  constructor({ session, webContents, downloadDir }) {
    super();
    this.ses = session;
    this.wc = webContents;
    this.downloadDir = downloadDir;
    this.videos = new Map(); // id -> video
    this.downloads = new Map(); // id -> download
    this.seen = new Set(); // URLs already handled
    this.childUrls = new Set(); // variant/rendition playlists of a known master
    this.reqHeaders = new Map(); // request id -> request headers
    this.pendingFiles = new Map(); // url -> download (plain files via downloadURL)
    this.nextVideo = 1;
    this.nextDownload = 1;
    this.attach();
  }

  attach() {
    this.ses.webRequest.onBeforeSendHeaders((d, cb) => {
      const h = d.requestHeaders;
      const ref = h[REFERER_MARK];
      if (ref === undefined) return cb({});
      delete h[REFERER_MARK];
      h.Referer = ref;
      cb({ requestHeaders: h });
    });
    this.ses.webRequest.onSendHeaders((d) => {
      this.reqHeaders.set(d.id, d.requestHeaders || {});
      if (this.reqHeaders.size > 5000) this.reqHeaders.delete(this.reqHeaders.keys().next().value);
    });
    this.ses.webRequest.onResponseStarted((d) => {
      const req = this.reqHeaders.get(d.id) || {};
      this.reqHeaders.delete(d.id);
      try {
        this.inspect(d, req);
      } catch (e) {
        console.error('[detect]', e);
      }
    });
    this.ses.on('will-download', (_e, item) => this.onWillDownload(item));
  }

  // Called for every response the page gets. Decides if it is a video.
  inspect(d, reqHeaders) {
    if (d.statusCode >= 400 || this.seen.has(d.url) || this.childUrls.has(d.url)) return;
    if (!/^https?:/.test(d.url)) return;
    const h = lowerHeaders(d.responseHeaders);
    const ct = (h['content-type'] || '').toLowerCase();
    if (process.env.DOWNLOADER_DEBUG) console.error('[resp]', d.statusCode, d.resourceType, ct, d.url.slice(0, 120));
    const p = new URL(d.url).pathname.toLowerCase();
    const referer = reqHeaders.Referer || reqHeaders.referer || this.wc.getURL();
    const userAgent = reqHeaders['User-Agent'] || this.ses.getUserAgent();

    if (ct.includes('mpegurl') || p.endsWith('.m3u8')) {
      this.seen.add(d.url);
      this.handleHls(d.url, { referer, userAgent });
      return;
    }
    if (ct.includes('dash+xml') || p.endsWith('.mpd')) {
      this.seen.add(d.url);
      this.handleDash(d.url, { referer, userAgent });
      return;
    }
    // Plain files: what a <video> element (or a direct link) loads as one file.
    const isMediaRequest = d.resourceType === 'media' || d.resourceType === 'mainFrame' || d.resourceType === 'subFrame';
    const looksVideo = (ct.startsWith('video/') && !ct.includes('mp2t')) || (PLAIN_EXT.test(p) && !ct.startsWith('text/'));
    if (isMediaRequest && looksVideo) {
      this.seen.add(d.url);
      let size = null;
      const range = h['content-range'];
      if (range && /\/(\d+)$/.test(range)) size = Number(range.match(/\/(\d+)$/)[1]);
      else if (d.statusCode === 200 && h['content-length']) size = Number(h['content-length']);
      this.addVideo({ kind: 'file', url: d.url, mime: ct || null, size, referer, userAgent, canDownload: true });
    }
  }

  // Requests made by the app itself, through the browser session: same cookies
  // and network stack as the page.
  async request(url, { referer, range } = {}) {
    const headers = {};
    if (referer) headers[REFERER_MARK] = referer;
    if (range) headers.Range = `bytes=${range[0]}-${range[1]}`;
    const res = await this.ses.fetch(url, { credentials: 'include', headers, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  }

  async fetchText(url, referer) {
    return (await this.request(url, { referer })).text();
  }

  async fetchBytes(url, range, referer) {
    return Buffer.from(await (await this.request(url, { referer, range })).arrayBuffer());
  }

  // Total size of a file, from a one-byte range request (null if unknown).
  async size(url, referer) {
    const res = await this.request(url, { referer, range: [0, 0] });
    const cr = res.headers.get('content-range');
    res.body?.cancel().catch(() => {});
    if (cr && /\/(\d+)$/.test(cr)) return Number(cr.match(/\/(\d+)$/)[1]);
    return null;
  }

  // What the segment downloader uses to reach the network, with the page's Referer.
  net(referer) {
    return {
      text: (url) => this.fetchText(url, referer),
      bytes: (url, range) => this.fetchBytes(url, range, referer),
      size: (url) => this.size(url, referer),
    };
  }

  async handleDash(url, ctx) {
    let mpd;
    try {
      mpd = parseMpd(await this.fetchText(url, ctx.referer), url);
    } catch (e) {
      console.error('[dash] fetch failed', url, e.message);
      return;
    }
    if (!mpd || (!mpd.video.length && !mpd.audio.length)) return;
    const tracksOf = (videoRep) => [videoRep, mpd.audio[0]].filter(Boolean);
    const qualities = dedupe(
      (mpd.video.length ? mpd.video : mpd.audio).map((r) => ({
        label: labelOf(r.height, r.bandwidth),
        height: r.height,
        bandwidth: r.bandwidth,
        reps: mpd.video.length ? tracksOf(r) : [r],
      }))
    );
    this.addVideo({
      kind: 'dash',
      url,
      quality: qualities[0].label,
      qualities,
      duration: mpd.duration,
      protection: mpd.protection,
      canDownload: !mpd.live,
      reason: mpd.live ? 'Live DASH streams are not supported yet.' : null,
      ...ctx,
    });
  }

  async handleHls(url, ctx) {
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
    if (this.childUrls.has(url)) return; // a master claimed it meanwhile

    if (pl.isMaster) {
      const children = [...pl.variants.map((v) => v.uri), ...pl.renditions.map((r) => r.uri)];
      for (const c of children) this.childUrls.add(c);
      for (const [id, v] of this.videos) if (this.childUrls.has(v.url)) this.videos.delete(id);
      const best = pl.variants[0];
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
      const qualities = dedupe(
        pl.variants.map((v) => {
          const height = v.resolution ? Number(v.resolution.split('x')[1]) : null;
          return { label: labelOf(height, v.bandwidth), height, bandwidth: v.bandwidth, streamUrl: v.uri, audioUrl: audioFor(v, pl.renditions)?.uri || null };
        })
      );
      this.addVideo({
        kind: 'hls',
        url,
        quality: qualities[0].label,
        qualities,
        duration,
        protection,
        ...ctx,
      });
    } else {
      this.addVideo({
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

  addVideo(v) {
    const protection = v.protection || 'none';
    let canDownload = v.canDownload ?? true;
    let reason = v.reason || null;
    if (protection === 'drm') {
      canDownload = false;
      reason = 'Protected by DRM. We do not download DRM-protected videos.';
    } else if (protection === 'encrypted') {
      canDownload = false;
      reason = 'The stream is encrypted. This version does not download encrypted streams.';
    }
    const id = `v${this.nextVideo++}`;
    const video = {
      id,
      pageUrl: this.wc.getURL(),
      pageTitle: this.wc.getTitle(),
      foundAt: new Date().toISOString(),
      ...v,
      protection,
      canDownload,
      reason,
    };
    this.videos.set(id, video);
    this.emit('change');
    return video;
  }

  // Forget the videos of the previous page when a new page opens.
  reset() {
    this.videos.clear();
    this.seen.clear();
    this.childUrls.clear();
    this.emit('change');
  }

  listVideos() {
    return [...this.videos.values()];
  }

  download(videoId, { folder, quality } = {}) {
    const v = this.videos.get(videoId);
    if (!v) throw new Error(`No video with id "${videoId}". Call list_videos to see the current ids.`);
    if (!v.canDownload) throw new Error(`Cannot download ${videoId}: ${v.reason}`);
    const q = pickQuality(v, quality);
    const dir = folder || this.downloadDir;
    fs.mkdirSync(dir, { recursive: true });
    let base = sanitize(v.pageTitle || path.basename(new URL(v.url).pathname));
    if (quality && q) base += ` ${q.label}`;
    const ext = v.kind === 'file' ? path.extname(new URL(v.url).pathname).toLowerCase() || '.mp4' : '.mp4';
    const file = uniquePath(dir, base, ext);
    const dl = {
      id: `d${this.nextDownload++}`,
      videoId,
      quality: q?.label ?? null,
      state: 'downloading',
      progress: 0,
      bytes: 0,
      file,
      error: null,
      startedAt: new Date().toISOString(),
    };
    this.downloads.set(dl.id, dl);
    // Reserve the name so a second download does not pick the same file.
    fs.writeFileSync(file, '');
    if (v.kind === 'file') this.downloadFile(v, dl);
    else this.downloadStream(v, dl, q);
    this.emit('change');
    return dl;
  }

  downloadFile(v, dl) {
    this.pendingFiles.set(v.url, dl);
    this.ses.downloadURL(v.url, { headers: { Referer: v.referer } });
  }

  onWillDownload(item) {
    const dl = this.pendingFiles.get(item.getURL());
    if (!dl) {
      // A download the page started by itself is never saved silently. A video
      // is listed like any found video, to download with a click or a tool call.
      const url = item.getURL();
      const mime = item.getMimeType() || '';
      item.cancel();
      const isVideo = /^(video|audio)\//.test(mime) || PLAIN_EXT.test(new URL(url).pathname);
      if (isVideo && !this.seen.has(url)) {
        this.seen.add(url);
        this.addVideo({ kind: 'file', url, mime: mime || null, size: item.getTotalBytes() || null, referer: this.wc.getURL(), canDownload: true, offeredByPage: true });
      } else if (!isVideo) {
        console.error('[safety] blocked a download the page started by itself:', url);
      }
      return;
    }
    this.pendingFiles.delete(item.getURL());
    item.setSavePath(dl.file);
    item.on('updated', () => {
      dl.bytes = item.getReceivedBytes();
      const total = item.getTotalBytes();
      dl.progress = total ? dl.bytes / total : 0;
      this.emit('change');
    });
    item.once('done', (_e, state) => this.finish(dl, state === 'completed' ? null : `Download ${state}.`));
  }

  downloadStream(v, dl, q) {
    const net = this.net(v.referer);
    const tracks =
      v.kind === 'hls'
        ? [
            { name: 'video', parts: () => hlsParts(q.streamUrl, net) },
            ...(q.audioUrl ? [{ name: 'audio', parts: () => hlsParts(q.audioUrl, net) }] : []),
          ]
        : q.reps.map((r, i) => ({ name: i === 0 ? 'video' : 'audio', parts: async () => r.parts }));
    const abort = new AbortController();
    dl.abort = abort;
    downloadTracks({
      tracks,
      file: dl.file,
      net,
      signal: abort.signal,
      progress: (f, bytes) => {
        dl.progress = f;
        dl.bytes = bytes;
        this.emit('change');
      },
    }).then(
      () => this.finish(dl, null),
      (e) => this.finish(dl, e.message)
    );
  }

  finish(dl, error) {
    delete dl.abort;
    dl.finishedAt = new Date().toISOString();
    if (error) {
      dl.state = 'failed';
      dl.error = error;
    } else {
      dl.state = 'done';
      dl.progress = 1;
      try {
        dl.bytes = fs.statSync(dl.file).size;
      } catch {}
    }
    this.emit('change');
    this.emit('download-finished', dl);
  }

  getDownload(id) {
    const dl = this.downloads.get(id);
    if (!dl) throw new Error(`No download with id "${id}".`);
    return dl;
  }

  listDownloads() {
    return [...this.downloads.values()];
  }

  // Resolves once the download is no longer running, or after timeoutMs.
  waitForDownload(id, timeoutMs) {
    const dl = this.getDownload(id);
    if (dl.state !== 'downloading' || timeoutMs <= 0) return Promise.resolve(dl);
    return new Promise((resolve) => {
      const done = (d) => {
        if (d.id !== id) return;
        clearTimeout(t);
        this.off('download-finished', done);
        resolve(d);
      };
      const t = setTimeout(() => {
        this.off('download-finished', done);
        resolve(dl);
      }, timeoutMs);
      this.on('download-finished', done);
    });
  }
}
