// A stand-in for YouTube, on this machine: a watch page whose player gets its
// video the way YouTube's web player does since 2025 (POST requests to a
// googlevideo.com server, answers framed as UMP with protobuf media headers),
// from the 6 s DASH test files (720p, 360p, audio). The player has the
// controls the app drives on YouTube (play, seek, quality, state) and fetches
// only one segment ahead, so the app must drive it to get everything. Its
// first answer also carries an ad segment of another video id, which must
// never end up in the file. Served over HTTPS (youtube.com is on Chromium's
// HSTS preload list) with a self-signed certificate: the app runs with
// --ignore-certificate-errors and the host names mapped to this machine.
//
// ?consent=1 adds a consent-like dialog over the player (layers with
// pointer-events: none, like YouTube's EU dialog while it opens) and an
// og:image naming maxresdefault.jpg on the i.ytimg.com stand-in (solid red,
// 16:9); &poster=1 also shows the player's poster, hqdefault.jpg (green, 4:3
// with black bars, like YouTube's), as a CSS background the page loads.
//
// ima/ (on the plain test site): a page whose <video> plays a pre-roll from
// the googlevideo.com stand-in by a plain GET (as Google IMA does on Al
// Jazeera), next to the page's own HLS stream. The pre-roll must never be listed.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { HOST_RULES } from './fixtures.mjs';

export const YT_ID = 'StandIn_v01';
export const AD_ID = 'adVideo0001';
const YT_HOST = 'www.youtube.com';
const GV_HOST = 'rr1---sn-standin.googlevideo.com';
const IMG_HOST = 'i.ytimg.com';
// The app's switches for these tests: the ad hosts (fixtures.mjs) plus the three YouTube hosts.
export const YT_SWITCHES = [`${HOST_RULES},MAP ${YT_HOST} 127.0.0.1,MAP ${GV_HOST} 127.0.0.1,MAP ${IMG_HOST} 127.0.0.1`, '--ignore-certificate-errors'];
// The colors of the stand-in's pictures of the video (RGB).
export const POSTER_GREEN = [48, 192, 96];
export const OG_RED = [208, 48, 48];
const hex = (rgb) => rgb.map((c) => c.toString(16).padStart(2, '0')).join('');

// itag -> the DASH test files it is made of.
const FORMATS = {
  136: { stream: 0, mime: 'video/mp4; codecs="avc1.42c01f"', quality: 'hd720', lmt: 1700000000000136 },
  134: { stream: 1, mime: 'video/mp4; codecs="avc1.42c01e"', quality: 'medium', lmt: 1700000000000134 },
  140: { stream: 2, mime: 'audio/mp4; codecs="mp4a.40.2"', quality: 'tiny', lmt: 1700000000000140 },
};
const SEGMENTS = 3; // of 2 s each

// --- UMP and protobuf, the writing side (the app only reads) ---
export function umpVarint(v, width = null) {
  const n = width ?? (v < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : 5);
  if (n === 1) return Buffer.from([v]);
  if (n === 2) return Buffer.from([0x80 | (v & 0x3f), v >> 6]);
  if (n === 3) return Buffer.from([0xc0 | (v & 0x1f), (v >> 5) & 0xff, v >> 13]);
  if (n === 4) return Buffer.from([0xe0 | (v & 0x0f), (v >> 4) & 0xff, (v >> 12) & 0xff, v >> 20]);
  const b = Buffer.alloc(5);
  b[0] = 0xf0;
  b.writeUInt32LE(v, 1);
  return b;
}
export const umpPart = (type, data, typeWidth) => Buffer.concat([umpVarint(type, typeWidth), umpVarint(data.length), data]);

function pbVarint(v) {
  const out = [];
  for (let x = v; ; ) {
    const low = x % 128;
    x = Math.floor(x / 128);
    if (x === 0) {
      out.push(low);
      break;
    }
    out.push(low | 0x80);
  }
  return Buffer.from(out);
}
// fields: [[number, value]] — numbers as varints, strings and buffers length-delimited.
export function pb(fields) {
  return Buffer.concat(
    fields
      .filter(([, v]) => v != null)
      .map(([n, v]) =>
        typeof v === 'number' || typeof v === 'boolean'
          ? Buffer.concat([pbVarint(n * 8), pbVarint(Number(v))])
          : Buffer.concat([pbVarint(n * 8 + 2), pbVarint(Buffer.byteLength(v)), Buffer.from(v)])
      )
  );
}
export const mediaHeaderPb = (h) =>
  pb([[1, h.headerId], [2, h.videoId], [3, h.itag], [4, h.lmt], [8, h.isInit ? 1 : null], [9, h.segment], [11, h.startMs], [12, h.durationMs], [13, pb([[1, h.itag], [2, h.lmt]])], [14, h.length]]);
export const formatInitPb = (f) => pb([[1, f.videoId], [2, pb([[1, f.itag], [2, f.lmt]])], [3, f.endMs], [4, f.endSegment], [5, f.mime]]);

// One segment as UMP parts: its header, then its bytes in two MEDIA parts, then MEDIA_END.
export function segmentParts(headerId, h, data) {
  const half = Math.ceil(data.length / 2);
  const id = Buffer.from([headerId]);
  return [
    umpPart(20, mediaHeaderPb({ ...h, headerId, length: data.length })),
    umpPart(21, Buffer.concat([id, data.subarray(0, half)])),
    umpPart(21, Buffer.concat([id, data.subarray(half)])),
    umpPart(22, id),
  ];
}

// --- the player, in the page ---
const PLAYER = String.raw`(() => {
  const ID = new URLSearchParams(location.search).get('v');
  const GV = document.documentElement.dataset.gv;
  const ITAGS = { hd720: 136, medium: 134 };
  const AUDIO = 140;
  const SEG = 2, COUNT = 3, LENGTH = 6;
  const p = document.getElementById('movie_player');
  const v = p.querySelector('video');
  let quality = 'hd720';
  let vInit = null, aInit = false, busy = false, rn = 0, vsb, asb;
  const ms = new MediaSource();
  v.src = URL.createObjectURL(ms);
  ms.addEventListener('sourceopen', () => {
    ms.duration = LENGTH;
    vsb = ms.addSourceBuffer('video/mp4; codecs="avc1.42c01f"');
    asb = ms.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"');
  }, { once: true });
  const until = (sb, t) => { for (let i = 0; i < sb.buffered.length; i++) if (sb.buffered.start(i) <= t + 0.1 && sb.buffered.end(i) > t) return sb.buffered.end(i); return t; };
  const append = (sb, data) => new Promise((res, rej) => { sb.addEventListener('updateend', res, { once: true }); sb.addEventListener('error', rej, { once: true }); sb.appendBuffer(data); });
  const varint = (b, at) => {
    const b0 = b[at], n = b0 < 128 ? 1 : b0 < 192 ? 2 : b0 < 224 ? 3 : b0 < 240 ? 4 : 5;
    const v = n === 1 ? b0 : n === 2 ? (b0 & 0x3f) + b[at + 1] * 64 : n === 3 ? (b0 & 0x1f) + (b[at + 1] + b[at + 2] * 256) * 32 : n === 4 ? (b0 & 0x0f) + (b[at + 1] + b[at + 2] * 256 + b[at + 3] * 65536) * 16 : new DataView(b.buffer, b.byteOffset + at + 1, 4).getUint32(0, true);
    return [v, at + n];
  };
  const proto = (b) => {
    const f = {}; let at = 0;
    const vi = () => { let x = 0, m = 1; for (;;) { const c = b[at++]; x += (c & 127) * m; m *= 128; if (c < 128) return x; } };
    while (at < b.length) { const k = vi(), n = Math.floor(k / 8), w = k % 8; if (w === 0) f[n] = vi(); else if (w === 2) { const l = vi(); f[n] = b.subarray(at, at + l); at += l; } else throw new Error('wire ' + w); }
    return f;
  };
  // The segments of one answer, each { videoId, itag, init, data }.
  const read = (buf) => {
    const open = {}, out = [];
    for (let at = 0; at < buf.length; ) {
      const [type, a1] = varint(buf, at); const [size, a2] = varint(buf, a1); const d = buf.subarray(a2, a2 + size); at = a2 + size;
      if (type === 20) { const h = proto(d); open[h[1]] = { videoId: new TextDecoder().decode(h[2]), itag: h[3], init: h[8] === 1, chunks: [] }; }
      else if (type === 21) open[d[0]]?.chunks.push(d.subarray(1));
      else if (type === 22) { const s = open[d[0]]; if (s) { const n = s.chunks.reduce((x, c) => x + c.length, 0), data = new Uint8Array(n); let o = 0; for (const c of s.chunks) { data.set(c, o); o += c.length; } out.push({ ...s, data }); } }
    }
    return out;
  };
  async function tick() {
    if (busy || !vsb || vsb.updating || asb.updating) return;
    const t = v.currentTime;
    const end = Math.min(until(vsb, t), until(asb, t));
    if (end >= LENGTH - 0.05) { if (ms.readyState === 'open') try { ms.endOfStream(); } catch {} return; }
    if (end - t >= SEG) return; // one segment ahead is enough, like a player's buffer
    const seg = Math.min(COUNT, Math.floor((end + 0.1) / SEG) + 1);
    const itag = ITAGS[quality];
    busy = true;
    try {
      const body = JSON.stringify({ v: ID, video: itag, audio: AUDIO, seg, init: vInit !== itag, audioInit: !aInit });
      const r = await fetch(GV + '/videoplayback?id=' + ID + '&sabr=1&rn=' + ++rn, { method: 'POST', body });
      for (const s of read(new Uint8Array(await r.arrayBuffer()))) {
        if (s.videoId !== ID) continue; // an ad
        if (s.itag === AUDIO) { await append(asb, s.data); if (s.init) aInit = true; }
        else if (s.itag === ITAGS[quality]) { await append(vsb, s.data); if (s.init) vInit = s.itag; }
      }
    } catch (e) { console.error(e); }
    busy = false;
  }
  setInterval(tick, 150);
  // The controls of YouTube's player, by the names the app uses there.
  Object.assign(p, {
    getPlayerState: () => (v.ended ? 0 : v.paused ? 2 : 1),
    playVideo: () => v.play().catch(() => {}),
    seekTo: (s) => { v.currentTime = s; },
    getVideoData: () => ({ video_id: ID }),
    getPlayerResponse: () => ({ playabilityStatus: { status: 'OK' }, streamingData: { adaptiveFormats: [136, 134, 140].map((itag) => ({ itag, quality: { 136: 'hd720', 134: 'medium', 140: 'tiny' }[itag], mimeType: itag === 140 ? 'audio/mp4' : 'video/mp4' })) } }),
    getAvailableQualityLevels: () => ['hd720', 'medium', 'auto'],
    getPlaybackQuality: () => quality,
    setPlaybackQualityRange: (q) => {
      if (!ITAGS[q] || q === quality) return;
      quality = q;
      // Like YouTube: the choice is kept for every tab, and the player starts over in the new quality.
      localStorage.setItem('yt-player-quality', JSON.stringify({ data: JSON.stringify({ quality: q === 'hd720' ? 720 : 360 }) }));
      vInit = null;
      const drop = () => (vsb.updating ? setTimeout(drop, 20) : vsb.remove(0, Infinity));
      drop();
    },
  });
  v.play().catch(() => {});
})();`;

export function buildYoutube(dir) {
  const yt = path.join(dir, 'youtube');
  if (fs.existsSync(path.join(yt, 'cert.pem')) && fs.existsSync(path.join(yt, 'hqdefault.jpg')) && fs.existsSync(path.join(dir, 'ima/index.html'))) return;
  fs.mkdirSync(yt, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(yt, 'key.pem'), '-out', path.join(yt, 'cert.pem'), '-days', '3650', '-subj', '/CN=standin', '-addext', `subjectAltName=DNS:${YT_HOST},DNS:${GV_HOST},DNS:${IMG_HOST}`], { stdio: 'ignore' });
  const ff = (args) => execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
  ff(['-f', 'lavfi', '-i', `color=c=0x${hex(POSTER_GREEN)}:s=480x270,pad=480:360:0:45:black`, '-frames:v', '1', '-q:v', '2', path.join(yt, 'hqdefault.jpg')]);
  ff(['-f', 'lavfi', '-i', `color=c=0x${hex(OG_RED)}:s=1280x720`, '-frames:v', '1', '-q:v', '2', path.join(yt, 'maxresdefault.jpg')]);
  fs.writeFileSync(
    path.join(yt, 'watch.html'),
    `<!DOCTYPE html><html data-gv="__GV__"><head><title>Stand-in video - YouTube</title>__HEAD__</head>
<body style="margin:0;background:#0f0f0f;color:#f1f1f1;font-family:sans-serif">
<div id="movie_player" class="html5-video-player" style="position:relative;width:854px;height:480px;background:#000">__POSTER__<video class="html5-main-video" muted style="position:relative;width:100%;height:100%"></video></div>
__COVER__
<h1 style="font-size:20px;margin:12px">Stand-in video</h1>
<script src="/yt/player.js"></script></body></html>`
  );
  fs.mkdirSync(path.join(dir, 'ima'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'ima/index.html'),
    `<!DOCTYPE html><html><head><title>News with a pre-roll</title></head><body style="font-family:sans-serif">
<h1>News with a pre-roll</h1>
<video id="ad" width="480" muted autoplay controls></video>
<script>
  // The pre-roll, from Google's video servers, by a plain GET (Google IMA on Al Jazeera, 2026-12-06).
  document.getElementById('ad').src = new URLSearchParams(location.search).get('gv');
  // The page's own video: an HLS stream its player reads.
  fetch('../hls/master.m3u8').then((r) => r.text());
</script></body></html>`
  );
}

// The two hosts on one HTTPS server: www.youtube.com (the watch page and its
// player) and the googlevideo.com stand-in (UMP answers to POSTs; a plain file
// to a GET, the pre-roll). requests: every request it got, to check the app
// never asked googlevideo.com for anything itself.
export function serveYoutube(dir) {
  const yt = path.join(dir, 'youtube');
  const requests = [];
  // lastDelay: ms before the answer with the last segment, so a download stays
  // running (and partly on disk) that long. Only the last one: the stand-in player
  // keeps one segment ahead, and at 16x Chromium waits for more than that after a
  // slow answer, so a slow answer in the middle can stall it for good.
  const opts = { lastDelay: 0 };
  let port;
  const server = https.createServer({ key: fs.readFileSync(path.join(yt, 'key.pem')), cert: fs.readFileSync(path.join(yt, 'cert.pem')) }, (req, res) => {
    const url = new URL(req.url, 'https://x');
    const host = String(req.headers.host || '').split(':')[0];
    requests.push({ method: req.method, host, path: url.pathname, query: url.search, dest: req.headers['sec-fetch-dest'] || '', at: Date.now() });
    if (host === GV_HOST && url.pathname === '/videoplayback') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const ask = JSON.parse(body || '{}');
          const answer = umpAnswer(dir, ask);
          setTimeout(() => res.writeHead(200, { 'Content-Type': 'application/vnd.yt-ump', 'Content-Length': answer.length }).end(answer), ask.seg === SEGMENTS ? opts.lastDelay : 0);
        });
        return;
      }
      // A plain GET: the pre-roll file, with ranges (a <video> asks for them).
      const file = path.join(dir, 'sample.mp4');
      const size = fs.statSync(file).size;
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const start = m?.[1] ? Number(m[1]) : 0;
      const end = m?.[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
      res.writeHead(m ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    const pic = host === IMG_HOST && /^\/vi\/([\w-]{11})\/(hqdefault|maxresdefault)\.jpg$/.exec(url.pathname);
    if (pic) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Access-Control-Allow-Origin': '*' }).end(fs.readFileSync(path.join(yt, `${pic[2]}.jpg`)));
      return;
    }
    if (host === YT_HOST && url.pathname === '/watch' && url.searchParams.get('v')) {
      const v = url.searchParams.get('v');
      const consent = url.searchParams.get('consent') === '1';
      const img = (name) => `https://${IMG_HOST}:${port}/vi/${v}/${name}.jpg`;
      const html = fs
        .readFileSync(path.join(yt, 'watch.html'), 'utf8')
        .replace('__GV__', `https://${GV_HOST}:${port}`)
        .replace('__HEAD__', consent ? `<meta property="og:image" content="${img('maxresdefault')}">` : '')
        .replace('__POSTER__', consent && url.searchParams.get('poster') === '1' ? `<div class="ytp-cued-thumbnail-overlay-image" style="position:absolute;inset:0;background:url('${img('hqdefault')}') center/cover"></div>` : '')
        .replace(
          '__COVER__',
          consent
            ? `<div class="iron-overlay-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:2201;pointer-events:none"></div>
<div role="dialog" class="consent-bump" style="position:fixed;left:100px;top:20px;width:640px;height:440px;background:#fff;color:#0f0f0f;z-index:2202;pointer-events:none;padding:24px">
<h2>Before you continue to YouTube</h2><p>We use cookies and data to deliver and maintain services.</p><button>Reject all</button> <button>Accept all</button></div>`
            : ''
        );
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      return;
    }
    // 2.27: a page whose first inline script tells whether the lists' YouTube
    // scriptlets were already in place (set-constant on
    // ytInitialPlayerResponse.adPlacements makes it undefined), and whether
    // the test's own scriptlets ran next to one that throws, and whether
    // JSON.parse (wrapped by two json-prune scriptlets) still answers toString.
    if (host === YT_HOST && url.pathname === '/scriptlets') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(SCRIPTLETS_PAGE);
      return;
    }
    if (host === YT_HOST && url.pathname === '/yt/player.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(PLAYER);
      return;
    }
    res.writeHead(404).end('not found');
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve({
        watchUrl: `https://${YT_HOST}:${port}/watch?v=${YT_ID}`,
        preroll: `https://${GV_HOST}:${port}/videoplayback?expire=1796608253&id=50f37b3b1f512c93&itag=22&source=youtube&susc=gvp&mime=video/mp4&dur=6.000`,
        requests,
        slowLastAnswer: (ms) => (opts.lastDelay = ms),
        close: () => server.close(),
      });
    })
  );
}

const SCRIPTLETS_PAGE = `<!DOCTYPE html><html><head><title>Scriptlets: not run</title>
<script>
  var ytInitialPlayerResponse = { adPlacements: [{ ad: 1 }], videoDetails: { title: 'Stand-in' } };
  var broken = '';
  try { Function.prototype.toString.call(JSON.parse); } catch (e) { broken = ', ' + e.name; }
  document.title = 'Scriptlets: ' + (ytInitialPlayerResponse.adPlacements === undefined ? 'in place' : 'not in place') + (window.scriptletAfterThrow ? ', after the throw' : '') + broken;
</script></head><body style="font-family:sans-serif"><h1>Scriptlets</h1></body></html>`;

// One answer: the formats (first answer), an ad segment (first answer), then
// the asked segment of the video and the audio format, each with its init
// segment when asked; plus a part type the app doesn't use.
let nextHeader = 0;
function umpAnswer(dir, { v, video, audio, seg, init, audioInit }) {
  const parts = [umpPart(35, pb([[1, 1000]]))]; // NEXT_REQUEST_POLICY, not used by the app
  const file = (itag, name) => fs.readFileSync(path.join(dir, 'dash', name.replace('$', FORMATS[itag].stream)));
  const header = () => (nextHeader = (nextHeader + 1) % 100);
  if (init) {
    for (const itag of [video, audio]) parts.push(umpPart(42, formatInitPb({ videoId: v, itag, lmt: FORMATS[itag].lmt, endMs: 6000, endSegment: SEGMENTS, mime: FORMATS[itag].mime })));
    // An ad of another video, in the same format and slot: never kept.
    parts.push(...segmentParts(header(), { videoId: AD_ID, itag: video, lmt: FORMATS[video].lmt, segment: seg, startMs: (seg - 1) * 2000, durationMs: 2000 }, Buffer.from('not the video '.repeat(100))));
  }
  for (const [itag, withInit] of [[video, init], [audio, audioInit]]) {
    const base = { videoId: v, itag, lmt: FORMATS[itag].lmt };
    if (withInit) parts.push(...segmentParts(header(), { ...base, isInit: true }, file(itag, 'init-stream$.m4s')));
    parts.push(...segmentParts(header(), { ...base, segment: seg, startMs: (seg - 1) * 2000, durationMs: 2000 }, file(itag, `chunk-stream$-${String(seg).padStart(5, '0')}.m4s`)));
  }
  return Buffer.concat(parts);
}
