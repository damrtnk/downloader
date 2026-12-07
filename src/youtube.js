// YouTube, by keeping what YouTube's own player receives.
//
// The app never deciphers anything and never asks googlevideo.com for anything
// itself. YouTube's player, running in the app's browser, resolves its own
// addresses, signatures and tokens and fetches the video; the app reads the
// answers that player gets (UMP, see ump.js) through the page's DevTools
// protocol and keeps their media segments. To get every segment, Download
// opens the same watch page in a hidden page on the same browser profile,
// with its sound off, and drives YouTube's player there through the player's
// own controls: play, a faster playback rate, seeking ahead to what it has
// already fetched, and the quality setting. The person's own tab is left alone.
// Then ffmpeg joins the kept video and audio into an MP4 (no network).
//
// Ads: only segments whose media header names the watch page's own video id
// are kept, and only on a YouTube watch page. Anything else from
// googlevideo.com (an ad another site's player plays from there, such as a
// Google IMA pre-roll) is never listed: core.js leaves every googlevideo.com
// address alone.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { cdp } from './cdp.js';
import { click } from './click.js';
import { readAnswer, formatKey } from './ump.js';

const YT_HOST = /^(www\.|m\.)?youtube\.com$/i;
const ID = /^[\w-]{11}$/;

// The video id of a YouTube watch page (or Shorts page), else null.
export function youtubeId(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !YT_HOST.test(u.hostname)) return null;
  const id = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/shorts\/([\w-]{11})\/?$/) || [])[1];
  return id && ID.test(id) ? id : null;
}

// YouTube's video servers (also used by Google's ad players and other Google
// video products). The app never fetches anything from them.
export function isGoogleVideo(url) {
  try {
    return /(^|\.)googlevideo\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

// A picture of a video on YouTube's image server (i.ytimg.com, i9.ytimg.com):
// the poster the player shows, the og:image of the watch page. Static images,
// never a videoplayback request.
const YT_IMAGE = /^https:\/\/i\d*\.ytimg\.com(:\d+)?\/(vi|vi_webp)\/([\w-]{11})\/([\w-]+)\.(jpg|webp)(\?|$)/i;
export function isYoutubeImage(url, id) {
  const m = YT_IMAGE.exec(String(url));
  return !!m && m[3] === id && !isGoogleVideo(url);
}
// Bigger pictures first, by YouTube's names for them; JPEG before WebP.
const IMAGE_RANK = ['maxresdefault', 'sddefault', 'hq720', 'hqdefault', 'mqdefault', 'default'];
const imageRank = (url) => {
  const m = YT_IMAGE.exec(url);
  const i = IMAGE_RANK.indexOf(m[4]);
  return (i < 0 ? IMAGE_RANK.length : i) * 2 + (m[5].toLowerCase() === 'webp' ? 1 : 0);
};

// Runs in the watch page: the pictures of this video its markup names (the
// og:image, the thumbnailUrl, the player response's thumbnails). Only strings come back.
const NAMED_IMAGES = (id) => `(() => {
  const out = [];
  const add = (u) => { if (typeof u === 'string' && u.length < 2000) out.push(u); };
  add(document.querySelector('meta[property="og:image"]')?.content);
  add(document.querySelector('link[itemprop="thumbnailUrl"]')?.href);
  add(document.querySelector('meta[name="twitter:image"]')?.content);
  try {
    const d = window.ytInitialPlayerResponse?.videoDetails;
    if (d?.videoId === ${JSON.stringify(id)}) for (const t of [...(d.thumbnail?.thumbnails || [])].reverse()) add(t.url);
  } catch {}
  return out.slice(0, 20);
})()`;

// The card's picture for a YouTube video when the player can't be pictured
// (a consent dialog over it): the video's picture on YouTube's image server.
// First the one the page has already loaded (the player's poster; read from
// the page's own resources over the DevTools protocol, no request), else the
// one its markup names, fetched with fetch(url) (the page's session). accept(buf)
// says whether a picture is usable (decodes); the first usable one is returned,
// else null. Never anything on googlevideo.com.
export async function pageImage(wc, id, { fetch, accept }) {
  const named = await Promise.race([wc.mainFrame.executeJavaScript(NAMED_IMAGES(id)).catch(() => []), new Promise((r) => setTimeout(() => r([]), 3000))]);
  const names = (Array.isArray(named) ? named : []).filter((u) => isYoutubeImage(u, id));
  try {
    cdp(wc);
    const send = (method, params) => wc.debugger.sendCommand(method, params);
    await send('Page.enable');
    const { frameTree } = await send('Page.getResourceTree');
    const loaded = frameTree.resources.filter((r) => r.type === 'Image' && !r.failed && !r.canceled && isYoutubeImage(r.url, id));
    // The one the markup names first, then the biggest.
    loaded.sort((a, b) => names.includes(b.url) - names.includes(a.url) || imageRank(a.url) - imageRank(b.url));
    for (const r of loaded.slice(0, 5)) {
      try {
        const c = await send('Page.getResourceContent', { frameId: frameTree.frame.id, url: r.url });
        const buf = Buffer.from(c.content, c.base64Encoded ? 'base64' : 'utf8');
        if (accept(buf)) return { buf, url: r.url, from: 'page' };
      } catch {}
    }
  } catch (e) {
    if (process.env.DOWNLOADER_DEBUG) console.error('[youtube] page resources not read:', e.message);
  }
  for (const url of [...new Set(names)].sort((a, b) => imageRank(a) - imageRank(b)).slice(0, 3)) {
    if (isGoogleVideo(url)) continue; // never: isYoutubeImage already says so
    try {
      const buf = await fetch(url);
      if (buf && accept(buf)) return { buf, url, from: 'fetched' };
    } catch {}
  }
  return null;
}

// YouTube's quality names, as the player's own menu labels them.
const QUALITY = { highres: 4320, hd2880: 2880, hd2160: 2160, hd1440: 1440, hd1080: 1080, hd720: 720, large: 480, medium: 360, small: 240, tiny: 144 };

// The player's qualities, best first: [{ label: '720p', height: 720, yt: 'hd720' }].
export function qualitiesOf(levels) {
  return (Array.isArray(levels) ? levels : [])
    .filter((l) => typeof l === 'string' && QUALITY[l])
    .sort((a, b) => QUALITY[b] - QUALITY[a])
    .map((l) => ({ label: `${QUALITY[l]}p`, height: QUALITY[l], yt: l }));
}
export const labelOfQuality = (l) => (QUALITY[l] ? `${QUALITY[l]}p` : null);

// Runs in the page: the player that plays this video (the watch page has
// one; a Shorts page has several), else the page's main player.
const FIND_PLAYER = (id) => `
  const players = Array.from(document.querySelectorAll('.html5-video-player'));
  const p = players.find((x) => typeof x.getVideoData === 'function' && x.getVideoData()?.video_id === ${JSON.stringify(id)}) || document.querySelector('#movie_player');`;

// What the person's player offers and plays (for the list). Only plain values come back.
export const playerInfo = (id) => `(() => {${FIND_PLAYER(id)}
  if (!p || typeof p.getAvailableQualityLevels !== 'function') return null;
  return { levels: p.getAvailableQualityLevels().slice(0, 20).map(String), quality: String(p.getPlaybackQuality() || '') };
})()`;

// Watches the answers a page's player gets from googlevideo.com: for each one
// that has finished, want(request) says whether to read it, then onAnswer
// gets it read (readAnswer). bufferSize: Chromium keeps answers for reading up
// to this size each (the Network domain); null leaves Network as it is.
export function watchAnswers(wc, { want = () => true, onAnswer, onRequest, bufferSize = null }) {
  let s;
  try {
    s = cdp(wc);
  } catch (e) {
    console.error('[youtube] no access to the page:', e.message);
    return () => {};
  }
  const send = (method, params) => wc.debugger.sendCommand(method, params);
  // Not awaited: a command to a page that has not loaded yet waits for its first navigation (cdp.js).
  if (bufferSize) send('Network.enable', { maxResourceBufferSize: bufferSize, maxTotalBufferSize: 4 * bufferSize }).catch(() => {});
  const requests = new Map(); // request id -> url
  const listener = async (_e, method, params, sessionId) => {
    if (sessionId) return; // the top page only (YouTube's player runs there)
    if (method === 'Network.requestWillBeSent') {
      if (isGoogleVideo(params.request.url) && /\/videoplayback/.test(new URL(params.request.url).pathname)) {
        requests.set(params.requestId, params.request.url);
        if (requests.size > 500) requests.delete(requests.keys().next().value);
      }
    } else if (method === 'Network.loadingFailed') {
      requests.delete(params.requestId);
    } else if (method === 'Network.loadingFinished' && requests.has(params.requestId)) {
      const url = requests.get(params.requestId);
      requests.delete(params.requestId);
      onRequest?.(url);
      if (!want(url)) return;
      try {
        const b = await send('Network.getResponseBody', { requestId: params.requestId });
        const buf = Buffer.from(b.body, b.base64Encoded ? 'base64' : 'utf8');
        if (buf.length) onAnswer(readAnswer(buf), url);
      } catch (e) {
        if (process.env.DOWNLOADER_DEBUG) console.error('[youtube] answer not read:', e.message);
      }
    }
  };
  wc.debugger.on('message', listener);
  return () => wc.debugger.removeListener('message', listener);
}

// Runs in the hidden page every tick: reads the player's state and drives it
// through its own controls. a: { id, quality, seek, fast }. Fast (16 times
// the speed, and seeking ahead) only once YouTube's server says the player's
// own check of itself has passed; before that, normal speed.
const DRIVE = (a) => `(() => {
  const a = ${JSON.stringify(a)};
  const out = { url: location.href };${FIND_PLAYER(a.id)}
  const v = p && p.querySelector('video');
  if (!p || !v || typeof p.getPlayerState !== 'function') return out;
  const pr = typeof p.getPlayerResponse === 'function' ? p.getPlayerResponse() : null;
  out.status = pr?.playabilityStatus?.status || null;
  out.reason = String(pr?.playabilityStatus?.reason || '').slice(0, 300);
  out.id = p.getVideoData?.()?.video_id || null;
  out.ad = p.classList.contains('ad-showing');
  out.state = p.getPlayerState();
  out.t = v.currentTime;
  out.d = v.duration;
  out.levels = (p.getAvailableQualityLevels?.() || []).map(String);
  out.quality = String(p.getPlaybackQuality?.() || '');
  out.itags = {};
  for (const f of pr?.streamingData?.adaptiveFormats || []) if (f.quality && String(f.mimeType || '').startsWith('video/')) out.itags[f.itag] = f.quality;
  if (!a.prefRead) {
    out.prefRead = true;
    out.pref = localStorage.getItem('yt-player-quality');
  }
  if (out.ad) {
    // An ad plays first: it is never sped up. Its own "Skip" button, when it shows, is pressed.
    const b = Array.from(document.querySelectorAll('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern')).find((x) => x.offsetParent);
    if (b) { const r = b.getBoundingClientRect(); out.skip = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    return out;
  }
  if (out.status && out.status !== 'OK') return out;
  if (a.quality && out.levels.includes(a.quality) && out.quality !== a.quality) {
    p.setPlaybackQualityRange(a.quality, a.quality);
    out.pinned = true;
  }
  if (a.seek != null) p.seekTo(a.seek, true);
  else if (a.fast && isFinite(v.duration)) {
    // Ahead to the end of what the player already has, so it fetches the next part.
    for (let i = 0; i < v.buffered.length; i++) {
      const s = v.buffered.start(i), e = v.buffered.end(i);
      if (s <= v.currentTime + 0.5 && e - v.currentTime > 8 && e < v.duration - 1) { p.seekTo(e - 1, true); out.seeked = e - 1; }
    }
  }
  if (out.state !== 1 && out.state !== 3) p.playVideo();
  v.playbackRate = a.fast ? 16 : 1;
  return out;
})()`;

const restorePref = (pref) => `(() => {
  const k = 'yt-player-quality';
  const pref = ${JSON.stringify(pref)};
  if (pref == null) localStorage.removeItem(k); else localStorage.setItem(k, pref);
})()`;

const TICK = 700;
const RELOAD = 20000; // no new segment for this long: the page is loaded again (the kept segments stay)
const RELOADS = 3;
const STALL = 45000; // and after that, this long: the player stopped
const MAX_SEEKS = 4; // tries to get one missing segment
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Plays the watch page in a hidden page and keeps every segment of one video
// format and one audio format that YouTube's player there receives.
//   open(): { wc, close } — a hidden page on the app's browser profile
//   quality: the player's quality name to ask for ('hd720'), or null
//   dir: where the segments go
// Returns { tracks: [video file, audio file?] } in dir.
export async function captureYoutube({ open, watchUrl, videoId, quality, dir, signal, progress = () => {} }) {
  fs.mkdirSync(dir, { recursive: true });
  const formats = new Map(); // format key -> { itag, mime, endSegment, endMs }
  const got = new Map(); // format key -> Map(segment number (0: init) -> { file, startMs, durationMs })
  const lastAt = new Map(); // format key -> when its last segment came
  const index = new Map(); // format key -> short name for files
  let lastNew = Date.now();
  let bytes = 0;
  let sabrError = null;
  // STREAM_PROTECTION_STATUS from YouTube's server: 1 the player's check of itself
  // passed (its own PO token), 2 still pending, 3 required. While pending, the
  // server sends little, and a player that ran ahead can stall for good.
  let protection = null;
  const debug = process.env.DOWNLOADER_DEBUG ? (...m) => console.error('[youtube]', ...m) : null;
  const keep = (answer) => {
    debug?.('answer', JSON.stringify(Object.fromEntries(answer.seen)), answer.segments.map((s) => `${s.videoId === videoId ? '' : s.videoId + '/'}${s.itag}/${s.isInit ? 'init' : s.segment}`).join(' '), answer.protection != null ? `protection ${answer.protection}` : '', answer.error ? `error ${JSON.stringify(answer.error)}` : '');
    for (const f of answer.formats) if (f.videoId === videoId) formats.set(formatKey(f), f);
    if (answer.error) sabrError = answer.error;
    if (answer.protection != null) protection = answer.protection;
    for (const s of answer.segments) {
      if (s.videoId !== videoId) continue; // an ad, or another video
      const key = formatKey(s);
      const n = s.isInit ? 0 : s.segment;
      if (n == null) continue;
      if (!got.has(key)) got.set(key, new Map());
      if (!index.has(key)) index.set(key, `f${index.size}`);
      const segs = got.get(key);
      lastAt.set(key, Date.now());
      if (segs.has(n)) continue;
      let data = s.data;
      if (s.compression === 1) data = zlib.gunzipSync(data);
      else if (s.compression === 2) data = zlib.brotliDecompressSync(data);
      const file = path.join(dir, `${index.get(key)}-${n}.bin`);
      fs.writeFileSync(file, data);
      bytes += data.length;
      segs.set(n, { file, startMs: s.startMs, durationMs: s.durationMs });
      lastNew = Date.now();
    }
  };

  const page = await open();
  const wc = page.wc;
  const stop = watchAnswers(wc, { onAnswer: keep, bufferSize: 64 * 1048576 });
  let pref; // the quality preference YouTube keeps for every tab; put back at the end
  let prefRead = false;
  let itags = {}; // itag -> the player's quality name (from the player's own data)
  let lastReload = 0;
  let reloads = 0;
  let pinReload = 0; // when to load the page again after asking for another quality
  const seeks = new Map(); // "key/segment" -> tries
  let lastSeek = 0;
  let st0 = null; // the player's state at the last tick
  try {
    wc.loadURL(watchUrl).catch(() => {});
    const isVideo = (k) => /^video\//.test(formats.get(k)?.mime || '');
    const isAudio = (k) => /^audio\//.test(formats.get(k)?.mime || '');
    // The format the player plays now: the asked quality if it has one, the latest otherwise.
    const pick = (test) => {
      let keys = [...got.keys()].filter(test);
      const asked = keys.filter((k) => itags[formats.get(k).itag] === quality);
      if (quality && asked.length) keys = asked;
      return keys.sort((a, b) => lastAt.get(b) - lastAt.get(a))[0] ?? null;
    };
    const missing = (k) => {
      const f = formats.get(k);
      const segs = got.get(k);
      if (!f?.endSegment) return null;
      for (let n = 0; n <= f.endSegment; n++) if (!segs.has(n)) return n;
      return -1; // complete
    };
    // Where segment n of a format starts, in seconds, from its neighbours.
    const timeOf = (k, n) => {
      const segs = got.get(k);
      const f = formats.get(k);
      const prev = segs.get(n - 1);
      if (prev?.startMs != null && prev.durationMs != null) return (prev.startMs + prev.durationMs) / 1000;
      const next = segs.get(n + 1);
      if (next?.startMs != null) return Math.max(0, next.startMs - (next.durationMs || 0)) / 1000;
      return f.endMs && f.endSegment ? (((n - 1) / f.endSegment) * f.endMs) / 1000 : 0;
    };

    for (;;) {
      if (signal?.aborted) throw new Error('cancelled');
      const v = pick(isVideo);
      const a = pick(isAudio);
      const anyAudio = [...formats.values()].some((f) => /^audio\//.test(f.mime || ''));
      const mv = v && missing(v);
      const ma = a && missing(a);
      if (mv === -1 && (ma === -1 || (!anyAudio && Date.now() - lastNew > 3000))) {
        const tracks = [v, ...(ma === -1 ? [a] : [])].map((k) => {
          const out = path.join(dir, `${index.get(k)}.track`);
          const segs = got.get(k);
          fs.writeFileSync(out, '');
          for (const n of [...segs.keys()].sort((x, y) => x - y)) fs.appendFileSync(out, fs.readFileSync(segs.get(n).file));
          return out;
        });
        return { tracks, formats: [v, a].filter(Boolean).map((k) => formats.get(k)) };
      }
      // Progress: segments kept of the two formats.
      const total = (v ? formats.get(v).endSegment + 1 : 0) + (a ? formats.get(a).endSegment + 1 : 0);
      const have = (v ? got.get(v).size : 0) + (a ? got.get(a).size : 0);
      if (total) progress(Math.min(0.95, (have / total) * 0.95), bytes);

      // A segment the player skipped (it changed quality, or we seeked past it): seek back to it.
      let seek = null;
      for (const [k, m] of [[v, mv], [a, ma]]) {
        if (!k || m == null || m < 1) continue;
        const at = timeOf(k, m);
        const atEnd = st0 && (st0.state === 0 || (st0.d > 0 && st0.t >= st0.d - 1));
        const behind = st0 && (atEnd || at < st0.t - 2);
        if (!behind || Date.now() - lastSeek < 4000) continue;
        const tries = (seeks.get(`${k}/${m}`) || 0) + 1;
        if (tries > MAX_SEEKS) throw new Error(`YouTube's player did not fetch part ${m} of the video.`);
        seeks.set(`${k}/${m}`, tries);
        seek = Math.max(0, at + 0.05);
        lastSeek = Date.now();
        break;
      }

      const st = await Promise.race([wc.executeJavaScript(DRIVE({ id: videoId, quality, seek, prefRead, fast: protection !== 2 && protection !== 3 })).catch(() => null), sleep(3000).then(() => null)]);
      st0 = st;
      debug?.('tick', JSON.stringify({ ...st, levels: undefined, itags: undefined, pref: undefined, url: undefined }), 'seek', seek, 'protection', protection, 'video', v, v && `${got.get(v).size}/${formats.get(v).endSegment + 1}`, 'audio', a, a && `${got.get(a).size}/${formats.get(a).endSegment + 1}`);
      if (st) {
        if (st.prefRead && !prefRead) {
          prefRead = true;
          pref = st.pref;
        }
        if (st.itags) itags = st.itags;
        // Another quality was asked for: YouTube's player keeps that choice, but
        // switching while it starts stalled it in 3 of 3 tries; a page loaded
        // again starts in that quality.
        if (st.pinned && !pinReload) pinReload = Date.now() + 1500;
        const host = (() => {
          try {
            return new URL(st.url).hostname;
          } catch {
            return '';
          }
        })();
        if (/^consent\./.test(host)) throw new Error('YouTube asks about cookies first. Open the video in the app, answer YouTube\'s cookie question, then download again.');
        if (st.status && st.status !== 'OK') throw new Error(`YouTube's player won't play this video here: ${st.reason || st.status}`);
        if (st.ad) {
          lastNew = Date.now(); // an ad playing is not a stall
          if (st.skip) await click(wc, st.skip.x, st.skip.y).catch(() => {});
        }
        // The player moved on to another video (autoplay): back to this one.
        if (st.id && st.id !== videoId && Date.now() - lastReload > 10000) {
          lastReload = Date.now();
          wc.loadURL(watchUrl).catch(() => {});
        }
      }
      if (pinReload > 0 && Date.now() > pinReload) {
        pinReload = -1;
        debug?.('asked for another quality: loading the page again');
        lastReload = Date.now();
        protection = null;
        wc.loadURL(watchUrl).catch(() => {});
      }
      if (sabrError && !got.size) throw new Error(`YouTube's server refused the stream (${sabrError.type || sabrError.code}).`);
      if (reloads < RELOADS && Date.now() - lastNew > RELOAD) {
        // Stuck (seen in about 1 of 3 real runs, while the server's check was still pending): start the page over.
        debug?.('stalled: loading the page again');
        reloads++;
        lastNew = Date.now();
        protection = null;
        lastReload = Date.now();
        wc.loadURL(watchUrl).catch(() => {});
      } else if (Date.now() - lastNew > STALL) throw new Error("YouTube's player stopped sending the video.");
      await sleep(TICK);
    }
  } finally {
    stop();
    if (prefRead && !wc.isDestroyed()) await Promise.race([wc.executeJavaScript(restorePref(pref)).catch(() => {}), sleep(2000)]);
    page.close();
  }
}
