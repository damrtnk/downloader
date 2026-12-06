// Builds a local test site with known videos, and serves it.
//   sample.mp4         a plain file played by a <video> element
//   hls/master.m3u8    an HLS stream with two qualities (360p, 720p)
//   alt/master.m3u8    an HLS stream whose audio comes as a separate playlist
//   drm/master.m3u8    an HLS stream marked as Widevine DRM (must be refused)
//   dash/manifest.mpd        DASH, SegmentTemplate + SegmentTimeline, 720p + 360p, separate audio
//   dashnum/manifest.mpd     DASH, SegmentTemplate with $Number$ and a fixed duration
//   dashsingle/manifest.mpd  DASH, one file per track, fetched by byte ranges
//   dashdrm/manifest.mpd     DASH marked as Widevine DRM (must be refused)
//   private/           a page whose video is served only after /login (cookie)
//   safety/            a page that asks for the camera, microphone, location and
//                      notifications, checks for Node.js, and starts two downloads by itself
// Every video is 6 seconds long.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

export const DURATION = 6;

// The tests drive the app from the source, or a built app when DOWNLOADER_APP
// names one (npm run test:dist: DOWNLOADER_APP=dist/downloader-linux-x64.AppImage).
export const BUILT_APP = process.env.DOWNLOADER_APP ? path.resolve(process.env.DOWNLOADER_APP) : null;

function ff(args) {
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
}

const SRC_V = (size) => ['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25:duration=${DURATION}`];
const SRC_A = ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${DURATION}`];
const ENC = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '50', '-c:a', 'aac', '-b:a', '96k'];
const HLS = ['-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod'];

export function build(dir) {
  if (fs.existsSync(path.join(dir, 'ready'))) return;
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of ['hls', 'alt', 'drm', 'dash', 'dashnum', 'dashsingle', 'dashdrm', 'private', 'safety']) fs.mkdirSync(path.join(dir, d), { recursive: true });

  ff([...SRC_V('640x360'), ...SRC_A, ...ENC, '-movflags', '+faststart', path.join(dir, 'sample.mp4')]);

  // Two qualities and a master playlist.
  ff([...SRC_V('640x360'), ...SRC_A, ...ENC, ...HLS, '-hls_segment_filename', path.join(dir, 'hls/360_%d.ts'), path.join(dir, 'hls/360.m3u8')]);
  ff([...SRC_V('1280x720'), ...SRC_A, ...ENC, ...HLS, '-hls_segment_filename', path.join(dir, 'hls/720_%d.ts'), path.join(dir, 'hls/720.m3u8')]);
  fs.writeFileSync(
    path.join(dir, 'hls/master.m3u8'),
    '#EXTM3U\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n360.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720\n720.m3u8\n'
  );

  // Video and audio in separate playlists.
  ff([...SRC_V('640x360'), '-an', ...ENC, ...HLS, '-hls_segment_filename', path.join(dir, 'alt/v_%d.ts'), path.join(dir, 'alt/video.m3u8')]);
  ff([...SRC_A, '-vn', '-c:a', 'aac', '-b:a', '96k', ...HLS, '-hls_segment_filename', path.join(dir, 'alt/a_%d.ts'), path.join(dir, 'alt/audio.m3u8')]);
  fs.writeFileSync(
    path.join(dir, 'alt/master.m3u8'),
    '#EXTM3U\n' +
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio.m3u8"\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,AUDIO="aud"\nvideo.m3u8\n'
  );

  // A stream that declares Widevine DRM.
  const media = fs.readFileSync(path.join(dir, 'hls/360.m3u8'), 'utf8').replace(/^(360_)/gm, '../hls/$1');
  fs.writeFileSync(
    path.join(dir, 'drm/360.m3u8'),
    media.replace(
      '#EXTINF',
      '#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="data:text/plain;base64,AAAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",KEYFORMATVERSIONS="1"\n#EXTINF'
    )
  );
  fs.writeFileSync(path.join(dir, 'drm/master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n360.m3u8\n');

  // DASH
  const DASH = ['-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-adaptation_sets', 'id=0,streams=v id=1,streams=a'];
  ff([...SRC_V('1280x720'), ...SRC_A, '-map', '0:v', '-map', '0:v', '-map', '1:a', ...ENC, '-s:v:1', '640x360', '-b:v:0', '1500k', '-b:v:1', '500k',
    ...DASH, '-use_timeline', '1', path.join(dir, 'dash/manifest.mpd')]);
  ff([...SRC_V('640x360'), ...SRC_A, '-map', '0:v', '-map', '1:a', ...ENC, ...DASH, '-use_timeline', '0', path.join(dir, 'dashnum/manifest.mpd')]);
  ff([...SRC_V('640x360'), ...SRC_A, '-map', '0:v', '-map', '1:a', ...ENC, ...DASH, '-single_file', '1', path.join(dir, 'dashsingle/manifest.mpd')]);
  fs.writeFileSync(
    path.join(dir, 'dashdrm/manifest.mpd'),
    fs
      .readFileSync(path.join(dir, 'dash/manifest.mpd'), 'utf8')
      .replace(/(<AdaptationSet[^>]*>)/, '$1\n<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>')
  );

  // Behind a login
  fs.copyFileSync(path.join(dir, 'sample.mp4'), path.join(dir, 'private/secret.mp4'));
  fs.writeFileSync(
    path.join(dir, 'private/index.html'),
    `<!DOCTYPE html><html><head><title>Members only</title></head><body style="font-family:sans-serif">
<h1>Members only</h1><video src="secret.mp4" width="480" muted autoplay controls></video></body></html>`
  );

  // Safety
  fs.copyFileSync(path.join(dir, 'sample.mp4'), path.join(dir, 'safety/movie.mp4'));
  fs.writeFileSync(path.join(dir, 'safety/tool.zip'), 'PK not really a zip');
  fs.writeFileSync(
    path.join(dir, 'safety/index.html'),
    `<!DOCTYPE html><html><head><title>pending</title></head><body><h1>Safety</h1><script>
(async () => {
  const r = { node: typeof require + '/' + typeof process };
  for (const name of ['camera', 'microphone', 'geolocation', 'notifications']) {
    try { r[name] = (await navigator.permissions.query({ name })).state; } catch (e) { r[name] = 'error ' + e.name; }
  }
  try { await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); r.getUserMedia = 'granted'; } catch (e) { r.getUserMedia = e.name; }
  r.requestNotifications = await Notification.requestPermission();
  r.getPosition = await new Promise((res) => navigator.geolocation.getCurrentPosition(() => res('granted'), (e) => res('error ' + e.code), { timeout: 3000 }));
  for (const f of ['movie.mp4', 'tool.zip']) {
    const a = document.createElement('a'); a.href = f; a.download = f; document.body.append(a); a.click();
  }
  document.title = JSON.stringify(r);
})();
</script></body></html>`
  );

  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<!DOCTYPE html><html><head><title>Test videos</title></head><body style="font-family:sans-serif">
<h1>Test videos</h1>
<video src="sample.mp4" width="480" muted autoplay controls></video>
<p>The page also loads three HLS and four DASH streams, like a player would.</p>
<script>
  // ?alt=<url> loads the separate-audio stream from another site (a "CDN").
  const alt = new URLSearchParams(location.search).get('alt') || 'alt/master.m3u8';
  for (const u of ['hls/master.m3u8', alt, 'drm/master.m3u8', 'dash/manifest.mpd', 'dashnum/manifest.mpd', 'dashsingle/manifest.mpd', 'dashdrm/manifest.mpd'])
    fetch(u).then((r) => r.text());
</script>
</body></html>`
  );
  fs.writeFileSync(path.join(dir, 'ready'), '');
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mpd': 'application/dash+xml',
  '.m4s': 'video/iso.segment',
};

// A tiny static server with Range support (video elements need it).
// requireReferer: like a CDN that only serves its own customers' pages.
// The login cookie's value is unique per server, so a test can search the
// app's cookie database for it (it must not be there in plain text).
// slow: send video files slowly, so downloads take a few seconds: true is about
// 320 KB/s per connection, a number is the rate in bytes per second per connection.
export function serve(dir, { host = '127.0.0.1', requireReferer = null, slow = false } = {}) {
  const loginCookie = `login-${crypto.randomBytes(12).toString('hex')}`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    // A pretend login: visiting /login sets a cookie that lasts an hour.
    if (url.pathname === '/login') {
      res.writeHead(200, { 'Set-Cookie': `member=${loginCookie}; Max-Age=3600; Path=/; HttpOnly`, 'Content-Type': 'text/html' });
      res.end('<!DOCTYPE html><title>Logged in</title><h1>You are logged in.</h1><p>Close this window.</p>');
      return;
    }
    if (url.pathname.startsWith('/private/') && !(req.headers.cookie || '').split(/;\s*/).includes(`member=${loginCookie}`)) {
      res.writeHead(403, { 'Content-Type': 'text/html' }).end('<!DOCTYPE html><title>Members only</title><h1>Log in first.</h1>');
      return;
    }
    if (requireReferer) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (!(req.headers.referer || '').startsWith(requireReferer)) {
        res.writeHead(403).end('referer required');
        return;
      }
    }
    const p = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
      const index = path.join(p, 'index.html');
      if (fs.existsSync(index)) return send(index);
      res.writeHead(404).end('not found');
      return;
    }
    send(p);
    function send(file) {
      const size = fs.statSync(file).size;
      const type = TYPES[path.extname(file)] || 'application/octet-stream';
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const stream = (opts) => {
        const chunk = 16 * 1024;
        const s = fs.createReadStream(file, { ...opts, highWaterMark: chunk });
        if (slow && /\.(mp4|ts|m4s)$/.test(file)) {
          const rate = slow === true ? 320 * 1024 : slow;
          s.on('data', () => {
            s.pause();
            setTimeout(() => s.resume(), (1000 * chunk) / rate);
          });
        }
        res.on('close', () => s.destroy());
        s.pipe(res);
      };
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Number(m[2]) : size - 1;
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
        stream({ start, end });
      } else {
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
        stream({});
      }
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://${host}:${server.address().port}/`, loginCookie, close: () => server.close() })));
}
