// The core: watches every network response of the built-in browser, keeps the
// list of videos it found, and downloads them. Both the MCP server (for agents)
// and the window (for people) use this same object.

import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { parseM3u8, audioFor } from './hls.js';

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
      this.addVideo({
        kind: 'dash',
        url: d.url,
        referer,
        userAgent,
        canDownload: false,
        reason: 'DASH streams are not supported yet (next version).',
      });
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

  async handleHls(url, ctx) {
    let text;
    try {
      const res = await this.ses.fetch(url, { headers: { Referer: ctx.referer }, credentials: 'include' });
      text = await res.text();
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
      const audio = audioFor(best, pl.renditions);
      // Keys usually sit in the media playlist, so read the best one too.
      let protection = pl.protection;
      let duration = null;
      try {
        const res = await this.ses.fetch(best.uri, { headers: { Referer: ctx.referer }, credentials: 'include' });
        const media = parseM3u8(await res.text(), best.uri);
        if (media) {
          duration = media.duration || null;
          if (media.protection === 'drm' || (media.protection === 'encrypted' && protection === 'none')) protection = media.protection;
        }
      } catch (e) {
        console.error('[hls] variant fetch failed', e.message);
      }
      this.addVideo({
        kind: 'hls',
        url,
        streamUrl: best.uri,
        audioUrl: audio?.uri || null,
        quality: best.resolution,
        variants: pl.variants.length,
        duration,
        protection,
        ...ctx,
      });
    } else {
      this.addVideo({
        kind: 'hls',
        url,
        streamUrl: url,
        audioUrl: null,
        quality: null,
        variants: 1,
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

  download(videoId, { folder } = {}) {
    const v = this.videos.get(videoId);
    if (!v) throw new Error(`No video with id "${videoId}". Call list_videos to see the current ids.`);
    if (!v.canDownload) throw new Error(`Cannot download ${videoId}: ${v.reason}`);
    const dir = folder || this.downloadDir;
    fs.mkdirSync(dir, { recursive: true });
    const base = sanitize(v.pageTitle || path.basename(new URL(v.url).pathname));
    const ext = v.kind === 'file' ? path.extname(new URL(v.url).pathname).toLowerCase() || '.mp4' : '.mp4';
    const file = uniquePath(dir, base, ext);
    const dl = {
      id: `d${this.nextDownload++}`,
      videoId,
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
    else this.downloadHls(v, dl);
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
      // A download the page itself started: save it to the download folder.
      item.setSavePath(uniquePath(this.downloadDir, sanitize(path.parse(item.getFilename()).name), path.extname(item.getFilename())));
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

  async downloadHls(v, dl) {
    const cookies = await this.ses.cookies.get({ url: v.streamUrl });
    const headers =
      `Referer: ${v.referer}\r\n` + (cookies.length ? `Cookie: ${cookies.map((c) => `${c.name}=${c.value}`).join('; ')}\r\n` : '');
    const httpOpts = ['-user_agent', v.userAgent, '-headers', headers];
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...httpOpts, '-i', v.streamUrl];
    if (v.audioUrl) args.push(...httpOpts, '-i', v.audioUrl, '-map', '0:v?', '-map', '1:a:0');
    else args.push('-map', '0:v?', '-map', '0:a?');
    args.push('-c', 'copy', '-movflags', '+faststart', '-progress', 'pipe:1', dl.file);

    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    dl.proc = proc;
    let errText = '';
    proc.stderr.on('data', (b) => (errText = (errText + b).slice(-2000)));
    proc.stdout.on('data', (b) => {
      const m = String(b).match(/out_time_us=(\d+)/g);
      if (m && v.duration) {
        const us = Number(m[m.length - 1].split('=')[1]);
        dl.progress = Math.min(0.99, us / 1e6 / v.duration);
      }
      try {
        dl.bytes = fs.statSync(dl.file).size;
      } catch {}
      this.emit('change');
    });
    proc.on('close', (code) => this.finish(dl, code === 0 ? null : `ffmpeg failed (exit ${code}): ${errText.trim()}`));
  }

  finish(dl, error) {
    delete dl.proc;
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
