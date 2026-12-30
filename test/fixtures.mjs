// Builds a local test site with known videos, and serves it.
//   sample.mp4         a plain file played by a <video> element
//   hls/master.m3u8    an HLS stream with two qualities (360p, 720p)
//   alt/master.m3u8    an HLS stream whose audio comes as a separate playlist
//   drm/master.m3u8    an HLS stream marked as Widevine DRM (must be refused)
//   dash/manifest.mpd        DASH, SegmentTemplate + SegmentTimeline, 720p + 360p, separate audio
//   dashnum/manifest.mpd     DASH, SegmentTemplate with $Number$ and a fixed duration
//   dashsingle/manifest.mpd  DASH, one file per track, fetched by byte ranges
//   dashdrm/manifest.mpd     DASH marked as Widevine DRM (must be refused)
//   vimeo/             a page that plays Vimeo's own JSON manifest (playlist.json,
//                      the real format's fields): 720p + 360p, separate audio
//   vimeodrm/          the same JSON with a DRM box in its init segment (must be refused)
//   unknown/           a page that fetches video parts with no manifest the app knows
//   pieces/one/        a player script fetches one MP4 in Range pieces (moov at the end),
//                      and a 3 s "recommendation" MP4 whole
//   pieces/fb/         video-only 720p and 360p files and an audio-only file, fetched in
//                      pieces through bytestart/byteend in the query (Facebook style)
//   pieces/bili/       a video-only and an audio-only .m4s, both served as video/mp4,
//                      fetched in pieces through Range headers (Bilibili style)
//   pieces/near/       the page's own video and a longer, sharper recommendation within 1 s of it
//   embedded/meta/     the player fetches a video-only 360p file in query pieces (no audio),
//                      then a JSON answer that carries a URL-encoded DASH manifest (MPD) with
//                      720p, 360p and an audio file (Instagram/Facebook style)
//   embedded/inline/   the same MPD JSON-escaped (\u003CMPD) in the page's HTML (Facebook style)
//   embedded/drm/      an MPD marked as Widevine DRM in the page's HTML (must be refused)
//   embedded/bili/     a Bilibili-style page: window.__playinfo__ holds a `dash` object with
//                      720p, 360p and audio; the player fetches 360p and audio in Range pieces
//   embedded/threads/  Threads style: the page's HTML carries an MPD (720p, 360p, audio) and a
//                      <video> plays v720.mp4 with another query, which the CDN answers with
//                      a progressive file with sound: one video reached two ways
//   offers/            a main video with sound, 5 ad videos from ad-network host names
//                      (mapped to this server, see HOST_RULES) and 3 short muted previews
//   audioonly/         an HLS stream with 720p, 360p and an audio-only variant
//   childquery/        a master with a query (?tag=14), then its media playlists asked for
//                      bare, video and audio (X and Reddit style): one entry
//   signed/            an HLS stream whose playlists and parts answer 403 without the
//                      signed query (Loom style: bare parts, the player adds the query)
//   consent/           a consent dialog in a cross-site iframe (frame.html, served from the
//                      other site) covers the player until "Reject all"; then Play starts it
//   cards/             2.21: a page with an icon (icon.png) and a title with characters file
//                      systems refuse; a playing video, a paused one showing its poster
//                      (poster.jpg, solid blue) and one playing in a same-site iframe;
//                      covered.html: a playing video under a consent-like dialog that the
//                      page's own hit test can't see (pointer-events: none, magenta)
//   private/           a page whose video is served only after /login (cookie)
//   adblock/           2.19: a news page served as NEWS_HOST (an ordinary site name: the
//                      lists never hide boxes on 127.0.0.1 or localhost) with its own video,
//                      an ad script and an ad picture from ad hosts and an ad box (#ad-box);
//                      its title says what loaded and whether the box shows
//   safety/            a page that asks for the camera, microphone, location and
//                      notifications, checks for Node.js, and starts two downloads by itself
// Every video is 6 seconds long.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

export const DURATION = 6;

// The tests drive the app from the source, or a built app when DOWNLOADER_APP
// names one (npm run test:dist: DOWNLOADER_APP=dist/downloader-linux-x64.AppImage).
export const BUILT_APP = process.env.DOWNLOADER_APP ? path.resolve(process.env.DOWNLOADER_APP) : null;

// An AppImage writes its launcher for agents at each start (src/launcher.cjs):
// every app a test starts writes it here, never to ~/.local/share/downloader.
process.env.DOWNLOADER_LAUNCHER ??= path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-launcher-')), 'downloader');

// Paths go to ffmpeg with forward slashes: its DASH writer finds a manifest's
// folder by the last '/', so on Windows it would write the segments into the
// current folder instead.
function ff(args) {
  if (process.platform === 'win32') args = args.map((a) => (path.isAbsolute(a) ? a.replaceAll('\\', '/') : a));
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
}

const SRC_V = (size) => ['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25:duration=${DURATION}`];
const SRC_A = ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${DURATION}`];
const ENC = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '50', '-c:a', 'aac', '-b:a', '96k'];
const HLS = ['-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod'];

// Bump when the site changes, so an old built copy is rebuilt.
const VERSION = '2.21c';

// Ad-network host names the test pages use, all mapped to this machine by
// Chromium's --host-resolver-rules, so no request leaves it.
export const AD_HOSTS = ['s0.2mdn.net', 'ads.trafficjunky.net', 'hw-cdn2.adtng.com', 'syndication.exoclick.com', 'ads.juicyads.com', 'pagead2.googlesyndication.com', 'ad.doubleclick.net'];
// 2.19: the ad stand-in page's own site name, mapped to this machine too.
export const NEWS_HOST = 'news.example.net';
export const HOST_RULES = `--host-resolver-rules=${[...AD_HOSTS, NEWS_HOST].map((h) => `MAP ${h} 127.0.0.1`).join(',')}`;
// The app's requests to the ad hosts that reached a test server (by the Host header).
export const adHits = (site) => site.hits.filter((h) => AD_HOSTS.includes(h.host.split(':')[0]));

export function build(dir) {
  const ready = path.join(dir, 'ready');
  if (fs.existsSync(ready) && fs.readFileSync(ready, 'utf8') === VERSION) return;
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

  buildVimeo(dir);
  buildPieces(dir);
  buildOffers(dir);
  buildAdblock(dir);
  buildConsent(dir);
  buildEmbedded(dir);
  buildCards(dir);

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
  fs.writeFileSync(ready, VERSION);
}

// Vimeo's JSON manifest, laid out like the real one (2026-12-06): the playlist
// sits deep under v2/playlist/..., its base_url climbs back up to remux/avf/,
// each track has its own base_url, an init segment in base64, and segments
// addressed as segment.m4s?...&sid=<n>&st=<video|audio> (the server maps that
// to <st>-<n>.m4s).
const CLIP = 'd62ae05f-0000-4000-8000-000000000001';
export const VIMEO_PLAYLIST = `vimeo/${CLIP}/psid=0a1b2c/v2/playlist/av/primary/prot/cHI9NTQw/playlist.json?omit=av1-hevc&pathsig=8c953e4f~test&pr=540&r=dXM%3D`;

function buildVimeo(dir) {
  const src = path.join(dir, 'vimeo-src');
  fs.mkdirSync(src, { recursive: true });
  ff([...SRC_V('1280x720'), ...SRC_A, '-map', '0:v', '-map', '0:v', '-map', '1:a', ...ENC, '-s:v:1', '640x360', '-b:v:0', '1500k', '-b:v:1', '500k',
    '-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-use_timeline', '0', '-adaptation_sets', 'id=0,streams=v id=1,streams=a',
    '-init_seg_name', 'init-$RepresentationID$.m4s', '-media_seg_name', 'chunk-$RepresentationID$-$Number$.m4s', path.join(src, 'manifest.mpd')]);
  const avf = path.join(dir, `vimeo/${CLIP}/psid=0a1b2c/v2/remux/avf`);
  const groups = [
    { id: '4e610703-0000-4000-8000-000000000720', rep: 0, width: 1280, height: 720, bitrate: 1700000 },
    { id: '7ca4748d-0000-4000-8000-000000000360', rep: 1, width: 640, height: 360, bitrate: 600000 },
  ];
  const trackJson = (g, st, rep, extra) => {
    const out = path.join(avf, g.id);
    fs.mkdirSync(out, { recursive: true });
    const chunks = fs.readdirSync(src).filter((f) => f.startsWith(`chunk-${rep}-`)).length;
    const segments = [];
    for (let n = 1; n <= chunks; n++) {
      const file = path.join(out, `${st}-${n}.m4s`);
      fs.copyFileSync(path.join(src, `chunk-${rep}-${n}.m4s`), file);
      segments.push({ start: (n - 1) * 2, end: Math.min(n * 2, DURATION), url: `segment.m4s?pathsig=8c953e4f~${st}${n}&r=dXMtd2VzdDE%3D&sid=${n}&st=${st}`, size: fs.statSync(file).size });
    }
    return {
      id: g.id,
      avg_id: 'd62ae05f',
      base_url: `${g.id}/`,
      format: 'mp42',
      mime_type: `${st}/mp4`,
      ...extra,
      max_segment_duration: 2,
      init_segment: fs.readFileSync(path.join(src, `init-${rep}.m4s`)).toString('base64'),
      init_segment_url: '',
      segments,
    };
  };
  const json = {
    clip_id: CLIP,
    base_url: '../../../../../remux/avf/',
    video: groups.map((g) =>
      trackJson(g, 'video', g.rep, { codecs: 'avc1.64001F', bitrate: g.bitrate, avg_bitrate: g.bitrate, duration: DURATION, framerate: 25, width: g.width, height: g.height })
    ),
    audio: groups.map((g) =>
      trackJson(g, 'audio', 2, { codecs: 'mp4a.40.2', bitrate: 96000, avg_bitrate: 96000, duration: DURATION, channels: 1, sample_rate: 44100, audio_primary: true })
    ),
  };
  const playlist = path.join(dir, VIMEO_PLAYLIST.split('?')[0]);
  fs.mkdirSync(path.dirname(playlist), { recursive: true });
  fs.writeFileSync(playlist, JSON.stringify(json));
  // Like the player: read the manifest, then fetch the first parts of a video and an audio track.
  const player = (title, manifest) => `<!DOCTYPE html><html><head><title>${title}</title></head><body style="font-family:sans-serif">
<h1>${title}</h1><p>A stand-in for the Vimeo player: it loads Vimeo's JSON manifest and then its parts.</p><script>
(async () => {
  const url = new URL(${JSON.stringify(manifest)}, location.href);
  const j = await (await fetch(url)).json();
  const base = new URL(j.base_url, url);
  for (const t of [j.video[j.video.length - 1], j.audio[0]])
    for (const s of t.segments) await (await fetch(new URL(s.url, new URL(t.base_url, base)))).arrayBuffer();
  document.title += ' (played)';
})();
</script></body></html>`;
  fs.writeFileSync(path.join(dir, 'vimeo/index.html'), player('Vimeo lesson', `/${VIMEO_PLAYLIST}`));

  // DRM: an encrypted init segment carries a pssh box. The path doesn't say drm,
  // so the box alone must give it away. Its parts are the clear ones above.
  const pssh = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from('pssh'), Buffer.alloc(24)]);
  const drm = structuredClone(json);
  drm.base_url = `/vimeo/${CLIP}/psid=0a1b2c/v2/remux/avf/`;
  for (const t of [...drm.video, ...drm.audio]) t.init_segment = Buffer.concat([Buffer.from(t.init_segment, 'base64'), pssh]).toString('base64');
  fs.mkdirSync(path.join(dir, 'vimeodrm/v2/playlist/av/primary'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'vimeodrm/v2/playlist/av/primary/playlist.json'), JSON.stringify(drm));
  fs.writeFileSync(path.join(dir, 'vimeodrm/index.html'), player('Vimeo lesson (DRM)', 'v2/playlist/av/primary/playlist.json?pathsig=x'));

  // Video parts with no manifest the app knows (like a player with its own private format).
  fs.mkdirSync(path.join(dir, 'unknown/parts'), { recursive: true });
  for (let n = 1; n <= 3; n++) fs.copyFileSync(path.join(src, `chunk-1-${n}.m4s`), path.join(dir, `unknown/parts/${n}.mp4`));
  fs.copyFileSync(path.join(src, 'init-1.m4s'), path.join(dir, 'unknown/parts/0.mp4'));
  fs.writeFileSync(
    path.join(dir, 'unknown/index.html'),
    `<!DOCTYPE html><html><head><title>Private player</title></head><body style="font-family:sans-serif">
<h1>Private player</h1><p>This page fetches video parts, but no manifest the app knows.</p><script>
(async () => {
  for (let n = 0; n <= 3; n++) await (await fetch('parts/' + n + '.mp4?range=' + n)).arrayBuffer();
  document.title += ' (played)';
})();
</script></body></html>`
  );
  fs.rmSync(src, { recursive: true, force: true });
}

// Stand-ins for players that fetch media files by script, with no manifest.
// Fragmented files carry a segment index (sidx), like the real ones.
const FRAG = ['-movflags', '+frag_keyframe+empty_moov+default_base_moof+global_sidx'];
function buildPieces(dir) {
  const d = (p) => path.join(dir, 'pieces', p);
  for (const sub of ['one', 'fb', 'bili', 'near']) fs.mkdirSync(d(sub), { recursive: true });
  // (a) a progressive MP4, moov at the end, and an unrelated 3 s clip.
  ff([...SRC_V('640x360'), ...SRC_A, ...ENC, d('one/main.mp4')]);
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=25:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3', ...ENC, '-movflags', '+faststart', d('one/clip.mp4')]);
  // (b) and (c): video-only and audio-only fragmented files.
  ff([...SRC_V('1280x720'), '-an', ...ENC, ...FRAG, d('fb/v720.mp4')]);
  ff([...SRC_V('640x360'), '-an', ...ENC, ...FRAG, d('fb/v360.mp4')]);
  ff([...SRC_A, '-vn', '-c:a', 'aac', '-b:a', '96k', ...FRAG, '-frag_duration', '1000000', d('fb/audio.mp4')]);
  fs.copyFileSync(d('fb/v360.mp4'), d('bili/12345-1-30016.m4s'));
  fs.copyFileSync(d('fb/audio.mp4'), d('bili/12345-1-30216.m4s'));
  // (d) the page's own video and a recommendation 0.8 s longer and sharper, both whole files (TikTok).
  fs.copyFileSync(d('one/main.mp4'), d('near/own.mp4'));
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=6.8', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=6.8', ...ENC, '-b:v', '3M', '-movflags', '+faststart', d('near/next.mp4')]);
  fs.writeFileSync(
    d('near/index.html'),
    `<!DOCTYPE html><title>Near lengths</title><video id="v" width="640" height="360" controls></video><script>
(async () => {
  const get = async (u) => URL.createObjectURL(await (await fetch(u)).blob());
  await get('next.mp4');
  v.src = await get('own.mp4');
  v.play().catch(() => {});
})();
</script>`
  );
  const size = (p) => fs.statSync(d(p)).size;
  // A player: fetches each file in 100 KB pieces, interleaved, the way the page asks for them.
  const page = (title, how, files) => `<!DOCTYPE html><html><head><title>${title}</title></head><body style="font-family:sans-serif">
<h1>${title}</h1><p>A stand-in player: it fetches media files by script, ${how}, with no manifest.</p><script>
const files = ${JSON.stringify(files)};
const piece = (f, s, e) =>
  f.mode === 'query'
    ? fetch(f.url + '?oh=' + Math.random().toString(36).slice(2) + '&bytestart=' + s + '&byteend=' + e)
    : f.mode === 'range'
      ? fetch(f.url, { headers: { Range: 'bytes=' + s + '-' + e } })
      : fetch(f.url);
(async () => {
  const at = files.map(() => 0);
  for (let more = true; more; ) {
    more = false;
    for (const [i, f] of files.entries()) {
      const limit = f.upTo ?? f.size;
      if (at[i] >= limit) continue;
      const end = f.mode === 'whole' ? f.size - 1 : Math.min(limit, at[i] + 100000) - 1;
      await (await piece(f, at[i], end)).arrayBuffer();
      at[i] = end + 1;
      more = true;
    }
  }
  document.title += ' (played)';
})();
</script></body></html>`;
  fs.writeFileSync(
    d('one/index.html'),
    page('Range pieces', 'one MP4 in Range pieces and a short clip whole', [
      { url: 'main.mp4', size: size('one/main.mp4'), mode: 'range' },
      { url: 'clip.mp4', size: size('one/clip.mp4'), mode: 'whole' },
    ])
  );
  // The player starts at 360p, then switches to 720p: both qualities are seen.
  fs.writeFileSync(
    d('fb/index.html'),
    page('Query pieces', 'video and audio apart, the range in the query', [
      { url: 'v360.mp4', size: size('fb/v360.mp4'), mode: 'query', upTo: Math.min(size('fb/v360.mp4'), 200000) },
      { url: 'audio.mp4', size: size('fb/audio.mp4'), mode: 'query' },
      { url: 'v720.mp4', size: size('fb/v720.mp4'), mode: 'query' },
    ])
  );
  fs.writeFileSync(
    d('bili/index.html'),
    page('Range m4s', 'a video .m4s and an audio .m4s in Range pieces', [
      { url: '12345-1-30016.m4s', size: size('bili/12345-1-30016.m4s'), mode: 'range' },
      { url: '12345-1-30216.m4s', size: size('bili/12345-1-30216.m4s'), mode: 'range' },
    ])
  );
}

// 2.13: fewer wrong offers.
function buildOffers(dir) {
  const d = (p) => path.join(dir, p);
  for (const sub of ['offers/previews', 'offers/ads/hls', 'audioonly', 'signed', 'childquery']) fs.mkdirSync(d(sub), { recursive: true });
  // The page's own video (6 s, with sound) and three 2 s previews (muted loops).
  fs.copyFileSync(d('sample.mp4'), d('offers/main.mp4'));
  for (const [n, size, f] of [[1, '320x180', 300], [2, '320x180', 500], [3, '256x144', 700]])
    ff(['-f', 'lavfi', '-i', `testsrc=size=${size}:rate=25:duration=2`, '-f', 'lavfi', '-i', `sine=frequency=${f}:duration=2`, ...ENC, '-movflags', '+faststart', d(`offers/previews/p${n}.mp4`)]);
  // Ad videos, each a copy of the sample, served under ad-network host names.
  for (const n of [1, 2, 3, 4]) fs.copyFileSync(d('sample.mp4'), d(`offers/ads/a${n}.mp4`));
  fs.writeFileSync(d('offers/ads/hls/master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n../../../hls/360.m3u8\n');
  fs.writeFileSync(
    d('offers/index.html'),
    `<!DOCTYPE html><html><head><title>Ad-heavy page</title></head><body style="font-family:sans-serif;margin:8px">
<h1 style="margin:0 0 8px">Ad-heavy page</h1>
<div style="display:flex;gap:8px;align-items:flex-start">
  <video id="main" src="main.mp4" width="480" autoplay controls></video>
  <div id="ads" style="display:grid;gap:4px"></div>
</div>
<p style="margin:6px 0">More videos (hover previews):</p>
<div style="display:flex;gap:6px">
  <video src="previews/p1.mp4" width="120" muted loop autoplay></video>
  <video src="previews/p2.mp4" width="120" muted loop autoplay></video>
  <video src="previews/p3.mp4" width="120" muted loop autoplay></video>
</div>
<script>
  // Five ads from ad networks: three video files played by <video> elements, one
  // MP4 and one HLS stream fetched by script.
  const port = location.port;
  const ads = document.getElementById('ads');
  for (const [host, n] of [['s0.2mdn.net', 1], ['ads.trafficjunky.net', 2], ['hw-cdn2.adtng.com', 3]]) {
    const v = document.createElement('video');
    Object.assign(v, { src: 'http://' + host + ':' + port + '/offers/ads/a' + n + '.mp4', muted: true, autoplay: true, loop: true, width: 150 });
    ads.append(v);
  }
  fetch('http://syndication.exoclick.com:' + port + '/offers/ads/a4.mp4').then((r) => r.arrayBuffer());
  fetch('http://ads.juicyads.com:' + port + '/offers/ads/hls/master.m3u8').then((r) => r.text());
</script>
</body></html>`
  );

  // HLS with an audio-only variant (its CODECS name no video codec), like JW Player's.
  fs.writeFileSync(
    d('audioonly/master.m3u8'),
    '#EXTM3U\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="mp4a.40.2,avc1.64001f"\n../hls/720.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="mp4a.40.2,avc1.64001e"\n../hls/360.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=120000,CODECS="mp4a.40.2"\n../alt/audio.m3u8\n'
  );
  fs.writeFileSync(
    d('audioonly/index.html'),
    `<!DOCTYPE html><title>Audio-only variant</title><body style="font-family:sans-serif"><h1>Audio-only variant</h1><p>The player loads an HLS stream whose lowest variant has no picture.</p>
<script>fetch('master.m3u8').then((r) => r.text());</script></body>`
  );

  // X and Reddit style: the master has a query of its own, and the player asks for the
  // media playlists it names (video, and audio apart) without it.
  fs.writeFileSync(
    d('childquery/index.html'),
    `<!DOCTYPE html><title>Media playlists asked for bare</title><body style="font-family:sans-serif"><h1>Media playlists asked for bare</h1><p>The player loads a master with a query, then its video and audio playlists without one.</p>
<script>
(async () => {
  await (await fetch('../alt/master.m3u8?tag=14')).text();
  for (const u of ['../alt/video.m3u8', '../alt/audio.m3u8']) await (await fetch(u)).text();
  document.title += ' (played)';
})();
</script></body>`
  );

  // Signed parts: the server answers 403 under signed/ without the query below.
  // The playlists name their parts bare, like Loom's; the player adds the query.
  fs.writeFileSync(d('signed/master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n360.m3u8\n');
  fs.writeFileSync(d('signed/360.m3u8'), fs.readFileSync(d('hls/360.m3u8'), 'utf8'));
  for (const n of [0, 1, 2]) fs.copyFileSync(d(`hls/360_${n}.ts`), d(`signed/360_${n}.ts`));
  fs.writeFileSync(
    d('signed/index.html'),
    `<!DOCTYPE html><title>Signed parts</title><body style="font-family:sans-serif"><h1>Signed parts</h1><p>Every request needs the signed query; the player adds it to each part.</p>
<script>
(async () => {
  const q = '?${SIGNED_QUERY}';
  await (await fetch('master.m3u8' + q)).text();
  const media = await (await fetch('360.m3u8' + q)).text();
  for (const line of media.split('\\n')) if (line && !line.startsWith('#')) await (await fetch(line + q)).arrayBuffer();
  document.title += ' (played)';
})();
</script></body>`
  );
}

// A consent dialog in a cross-site iframe (consent managers often are one) over
// the whole page; the player starts only on a click on Play. Both buttons act
// only on real (trusted) clicks and have colors of their own, so a test can
// find them in a screenshot. ?frame=<url> names the dialog on the other site.
export const CONSENT_BUTTON = [0, 200, 83]; // "Reject all"
export const PLAY_BUTTON = [255, 0, 255];
function buildConsent(dir) {
  const d = (p) => path.join(dir, p);
  fs.mkdirSync(d('consent'), { recursive: true });
  fs.copyFileSync(d('sample.mp4'), d('consent/video.mp4'));
  const rgb = ([r, g, b]) => `rgb(${r},${g},${b})`;
  const button = 'font:24px sans-serif;width:220px;height:80px;border:0;color:#000';
  fs.writeFileSync(
    d('consent/frame.html'),
    `<!DOCTYPE html><html><head><title>Consent</title></head><body style="margin:0;padding:24px;background:#fff;font-family:sans-serif">
<p style="margin:0 0 16px">We and our partners use cookies.</p>
<button id="reject" style="${button};background:${rgb(CONSENT_BUTTON)}">Reject all</button>
<script>
  document.getElementById('reject').addEventListener('click', (e) => parent.postMessage(e.isTrusted ? 'consent:rejected' : 'consent:untrusted', '*'));
</script></body></html>`
  );
  fs.writeFileSync(
    d('consent/index.html'),
    `<!DOCTYPE html><html><head><title>Consent: asked</title></head><body style="margin:0;font-family:sans-serif">
<h1 style="margin:16px">A page behind a consent dialog</h1>
<div id="player" style="position:absolute;left:160px;top:260px;width:480px;height:270px;background:#222">
  <button id="play" style="${button};position:absolute;left:130px;top:95px;background:${rgb(PLAY_BUTTON)}">Play</button>
</div>
<div id="overlay" style="position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:10">
  <iframe id="dialog" style="position:absolute;left:360px;top:140px;width:420px;height:200px;border:0"></iframe>
</div>
<script>
  document.getElementById('dialog').src = new URLSearchParams(location.search).get('frame') || 'frame.html';
  addEventListener('message', (e) => {
    if (e.data === 'consent:rejected') document.getElementById('overlay').remove();
    document.title = 'Consent: ' + e.data.slice(8);
  });
  document.getElementById('play').addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const v = document.createElement('video');
    Object.assign(v, { src: 'video.mp4', width: 480, autoplay: true, controls: true });
    document.getElementById('player').replaceChildren(v);
    document.title = 'Consent: playing';
  });
</script></body></html>`
  );
}

// 2.18: streams named only in the page's data. Reuses 2.12's fragmented files.
function buildEmbedded(dir) {
  const d = (p) => path.join(dir, 'embedded', p);
  for (const sub of ['meta', 'inline', 'drm', 'bili', 'threads']) fs.mkdirSync(d(sub), { recursive: true });
  const src = (f) => path.join(dir, 'pieces/fb', f);
  for (const f of ['v720.mp4', 'v360.mp4', 'audio.mp4']) fs.copyFileSync(src(f), d(`meta/${f}`));
  fs.copyFileSync(src('v720.mp4'), d('bili/12345-1-30064.m4s'));
  fs.copyFileSync(src('v360.mp4'), d('bili/12345-1-30016.m4s'));
  fs.copyFileSync(src('audio.mp4'), d('bili/12345-1-30216.m4s'));
  for (const f of ['v720.mp4', 'v360.mp4', 'audio.mp4']) fs.copyFileSync(src(f), d(`threads/${f}`));
  // What Threads' CDN sends for the same path with the progressive query: picture and sound in one file.
  ff([...SRC_V('1280x720'), ...SRC_A, ...ENC, '-movflags', '+faststart', d('threads/progressive.mp4')]);
  const size = (p) => fs.statSync(d(p)).size;
  // Like Facebook's: one file per track (SegmentBase), addresses in BaseURL.
  const mpd = (base, protection = '') => `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT2S" type="static" mediaPresentationDuration="PT${DURATION}S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><Period duration="PT${DURATION}S">
<AdaptationSet segmentAlignment="true" contentType="video" mimeType="video/mp4">${protection}
<Representation id="v720" codecs="avc1.64001f" width="1280" height="720" bandwidth="1500000"><BaseURL>${base}v720.mp4</BaseURL><SegmentBase indexRange="0-0"><Initialization range="0-0"/></SegmentBase></Representation>
<Representation id="v360" codecs="avc1.64001e" width="640" height="360" bandwidth="500000"><BaseURL>${base}v360.mp4</BaseURL><SegmentBase indexRange="0-0"><Initialization range="0-0"/></SegmentBase></Representation>
</AdaptationSet>
<AdaptationSet contentType="audio" mimeType="audio/mp4"><Representation id="a" codecs="mp4a.40.2" bandwidth="96000"><BaseURL>${base}audio.mp4</BaseURL><SegmentBase indexRange="0-0"><Initialization range="0-0"/></SegmentBase></Representation></AdaptationSet>
</Period></MPD>`;
  const jsonEscaped = (x) => JSON.stringify(x).replace(/</g, '\\u003C').replace(/\//g, '\\/');
  // (a) The JSON answer, the MPD URL-encoded in it.
  fs.writeFileSync(d('meta/data.json'), JSON.stringify({ data: { media: { id: '1', video_dash_manifest_encoded: encodeURIComponent(mpd('')), has_audio: true } } }));
  fs.writeFileSync(
    d('meta/index.html'),
    `<!DOCTYPE html><html><head><title>Embedded MPD in JSON</title></head><body style="font-family:sans-serif">
<h1>Embedded MPD in JSON</h1><p>A stand-in player: it fetches the 360p video file in pieces (no audio), then the page's JSON, which names every quality and the audio in a URL-encoded MPD.</p><script>
(async () => {
  const size = ${size('meta/v360.mp4')};
  for (let at = 0; at < size; at += 100000) await (await fetch('v360.mp4?oh=' + at + '&bytestart=' + at + '&byteend=' + (Math.min(size, at + 100000) - 1))).arrayBuffer();
  await new Promise((r) => setTimeout(r, 800));
  await (await fetch('data.json')).json();
  document.title += ' (played)';
})();
</script></body></html>`
  );
  // (b) The MPD JSON-escaped in the page's own HTML, as Facebook's pages carry it.
  const inline = (title, x) => `<!DOCTYPE html><html><head><title>${title}</title></head><body style="font-family:sans-serif">
<h1>${title}</h1><p>The page's HTML carries a DASH manifest in its JSON.</p>
<script type="application/json">{"require":[["VideoPlayer",{"videoDeliveryLegacyFields":{"dash_manifest_xml_string":${x}}}]]}</script>
</body></html>`;
  fs.writeFileSync(d('inline/index.html'), inline('Embedded MPD in HTML', jsonEscaped(mpd('../meta/'))));
  const widevine = '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" value="Widevine"/>';
  fs.writeFileSync(d('drm/index.html'), inline('Embedded MPD with DRM', jsonEscaped(mpd('../meta/', widevine))));
  // (d) Threads: the MPD in the page's data, and the plain file the <video> plays at its 720p path.
  fs.writeFileSync(
    d('threads/index.html'),
    `<!DOCTYPE html><html><head><title>Threads-style post</title></head><body style="font-family:sans-serif">
<h1>Threads-style post</h1><p>The page's data names 720p, 360p and the audio in an MPD; the player plays the 720p path as one progressive file.</p>
<script type="application/json">{"require":[["PostPage",{"media":{"video_dash_manifest":${jsonEscaped(mpd(''))},"has_audio":true}}]]}</script>
<video src="v720.mp4?_nc_vs=progressive" autoplay muted playsinline width="640" height="360"></video>
</body></html>`
  );
  // (c) Bilibili: window.__playinfo__ with its `dash` object; the player fetches 360p and the audio.
  const track = (id, file, w, h, bw, codecs) => ({ id, baseUrl: new URL(file, 'http://x/embedded/bili/').pathname, base_url: new URL(file, 'http://x/embedded/bili/').pathname, backupUrl: null, bandwidth: bw, mimeType: w ? 'video/mp4' : 'audio/mp4', codecs, width: w, height: h, SegmentBase: { Initialization: '0-999', indexRange: '1000-1999' }, codecid: 7 });
  const playinfo = {
    code: 0,
    data: {
      quality: 16,
      accept_quality: [64, 16],
      dash: {
        duration: DURATION,
        minBufferTime: 1.5,
        video: [track(64, '12345-1-30064.m4s', 1280, 720, 1500000, 'avc1.64001F'), track(16, '12345-1-30016.m4s', 640, 360, 500000, 'avc1.64001E')],
        audio: [track(30216, '12345-1-30216.m4s', 0, 0, 96000, 'mp4a.40.2')],
        dolby: { type: 0, audio: null },
        flac: null,
      },
    },
  };
  fs.writeFileSync(
    d('bili/index.html'),
    `<!DOCTYPE html><html><head><title>Bilibili-style dash</title></head><body style="font-family:sans-serif">
<h1>Bilibili-style dash</h1><p>The page names every quality in window.__playinfo__; the player fetches only 360p and the audio, in Range pieces.</p>
<script>window.__playinfo__=${JSON.stringify(playinfo)}</script><script>
(async () => {
  const files = [['12345-1-30016.m4s', ${size('bili/12345-1-30016.m4s')}], ['12345-1-30216.m4s', ${size('bili/12345-1-30216.m4s')}]];
  for (const [f, size] of files)
    for (let at = 0; at < size; at += 100000) await (await fetch(f, { headers: { Range: 'bytes=' + at + '-' + (Math.min(size, at + 100000) - 1) } })).arrayBuffer();
  document.title += ' (played)';
})();
</script></body></html>`
  );
}

// 2.19: a page with ads, for the ad blocker. Its script checks every half
// second what loaded and puts it in the title, e.g. "Ads: blocked, box: hidden".
function buildAdblock(dir) {
  fs.mkdirSync(path.join(dir, 'adblock'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'sample.mp4'), path.join(dir, 'adblock/news.mp4'));
  // The "ad network's" script: it fills the ad box.
  fs.writeFileSync(path.join(dir, 'adblock/ads.js'), "window.adLoaded = true; document.getElementById('ad-box').textContent = 'AD (loaded from the ad network)';\n");
  // A 1x1 picture, as an ad pixel.
  fs.writeFileSync(path.join(dir, 'adblock/pixel.gif'), Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64'));
  fs.writeFileSync(
    path.join(dir, 'adblock/index.html'),
    `<!DOCTYPE html><html><head><title>News with ads</title></head><body style="font-family:sans-serif;margin:8px">
<h1 style="margin:0 0 8px">News with ads</h1>
<div style="display:flex;gap:8px;align-items:flex-start">
  <video id="main" src="news.mp4" width="480" autoplay muted controls></video>
  <div id="ad-box" style="width:300px;height:250px;background:#ff8800;color:#fff;font:bold 20px sans-serif;display:grid;place-items:center">AD</div>
</div>
<script>
  const port = location.port;
  const s = document.createElement('script');
  s.src = 'http://pagead2.googlesyndication.com:' + port + '/adblock/ads.js';
  document.head.append(s);
  const img = new Image();
  img.onload = () => (window.pixelLoaded = true);
  img.src = 'http://ad.doubleclick.net:' + port + '/adblock/pixel.gif';
  setInterval(() => {
    const box = getComputedStyle(document.getElementById('ad-box')).display === 'none' ? 'hidden' : 'shown';
    document.title = 'Ads: ' + (window.adLoaded && window.pixelLoaded ? 'loaded' : window.adLoaded || window.pixelLoaded ? 'partly' : 'blocked') + ', box: ' + box;
  }, 500);
</script>
</body></html>`
  );
}

// 2.21: the video cards. The poster is one solid color, so a test can tell a
// thumbnail shows it.
export const POSTER_RGB = [32, 80, 224];
export const CARDS_TITLE = 'Launch: "day" one? <final>|cut*';
function buildCards(dir) {
  const d = (p) => path.join(dir, p);
  fs.mkdirSync(d('cards'), { recursive: true });
  for (const f of ['main.mp4', 'clip.mp4', 'framed.mp4']) fs.copyFileSync(d('sample.mp4'), d(`cards/${f}`));
  const hex = POSTER_RGB.map((c) => c.toString(16).padStart(2, '0')).join('');
  ff(['-f', 'lavfi', '-i', `color=c=0x${hex}:s=480x270`, '-frames:v', '1', '-q:v', '2', d('cards/poster.jpg')]);
  ff(['-f', 'lavfi', '-i', 'color=c=0xff8800:s=32x32', '-frames:v', '1', d('cards/icon.png')]);
  const title = CARDS_TITLE.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  fs.writeFileSync(
    d('cards/frame.html'),
    '<!DOCTYPE html><html><head><title>Framed</title></head><body style="margin:0"><video src="framed.mp4" width="320" height="180" style="display:block" muted autoplay loop></video></body></html>'
  );
  // A consent-like dialog over the video, made of layers with pointer-events:
  // none (YouTube's consent dialog while it opens): the page's own hit test
  // sees the video through them. Magenta, so a test can tell it in a picture.
  fs.writeFileSync(
    d('cards/covered.html'),
    `<!DOCTYPE html><html><head><title>Covered video</title></head><body style="margin:16px;font-family:sans-serif">
<video src="main.mp4" width="480" height="270" muted autoplay loop></video>
<div style="position:fixed;inset:0;background:rgba(255,0,255,0.9);z-index:10;pointer-events:none"></div>
<div role="dialog" style="position:fixed;left:60px;top:40px;width:360px;height:200px;padding:16px;background:#ff00ff;color:#fff;z-index:11;pointer-events:none">
  <h2>Before you continue</h2><p>We use cookies.</p><button>Reject all</button><button>Accept all</button>
</div>
</body></html>`
  );
  fs.writeFileSync(
    d('cards/index.html'),
    `<!DOCTYPE html><html><head><title>${title}</title><link rel="icon" href="icon.png"></head><body style="margin:16px;font-family:sans-serif">
<h1 style="margin:0 0 12px">Cards</h1>
<video id="main" src="main.mp4" width="480" height="270" muted autoplay></video>
<div style="display:flex;gap:16px;margin-top:12px">
  <video id="poster" src="clip.mp4" poster="poster.jpg" preload="metadata" width="320" height="180"></video>
  <iframe src="frame.html" width="320" height="180" scrolling="no" style="border:0"></iframe>
</div>
</body></html>`
  );
}

// The CloudFront-style query the signed/ stand-in needs on every request.
export const SIGNED_QUERY = 'Policy=eyJTdGF0ZW1lbnQiOltdfQ__&Signature=test-signature~ok&Key-Pair-Id=KTEST';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mpd': 'application/dash+xml',
  '.m4s': 'video/iso.segment',
  '.json': 'application/json',
  '.js': 'text/javascript',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

// A tiny static server with Range support (video elements need it).
// requireReferer: like a CDN that only serves its own customers' pages.
// The login cookie's value is unique per server, so a test can search the
// app's cookie database for it (it must not be there in plain text).
// slow: send video files slowly, so downloads take a few seconds: true is about
// 320 KB/s per connection, a number is the rate in bytes per second per connection,
// a function (path) => rate | false picks it per file.
// site.fault (2.25), set by a test: (url, req, hit) => null | { status } | { cut: bytes }:
// answer with that status, or close the connection after that many bytes.
export function serve(dir, { host = '127.0.0.1', requireReferer = null, slow = false } = {}) {
  const loginCookie = `login-${crypto.randomBytes(12).toString('hex')}`;
  const hits = []; // every request: the Host header, the path, its Range, Sec-Fetch-Dest and time
  const site = { loginCookie, hits, fault: null };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const hit = { host: req.headers.host || '', path: url.pathname, range: req.headers.range || null, dest: req.headers['sec-fetch-dest'] || '', at: Date.now() };
    hits.push(hit);
    if (hits.length > 20000) hits.shift();
    const fault = site.fault?.(url, req, hit) || null;
    if (fault?.status) {
      hit.fault = `status ${fault.status}`;
      res.writeHead(fault.status, { 'Content-Type': 'text/plain' }).end('fault');
      return;
    }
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
    // Like a signed CDN: no valid signature in the query, no answer.
    if (url.pathname.startsWith('/signed/') && !url.pathname.endsWith('/index.html') && url.pathname !== '/signed/' && url.searchParams.get('Signature') !== 'test-signature~ok') {
      res.writeHead(403, { 'Content-Type': 'text/plain' }).end('missing signature');
      return;
    }
    // Ad networks let any page fetch their files.
    if (url.pathname.startsWith('/offers/ads/')) res.setHeader('Access-Control-Allow-Origin', '*');
    if (requireReferer) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (!(req.headers.referer || '').startsWith(requireReferer)) {
        res.writeHead(403).end('referer required');
        return;
      }
    }
    let p = path.join(dir, decodeURIComponent(url.pathname));
    // Vimeo-style parts: <track dir>/segment.m4s?sid=<n>&st=<video|audio> is <st>-<n>.m4s.
    let typeOverride = null;
    // Threads style: the same path with the progressive query is the file with picture and sound.
    if (url.pathname.startsWith('/embedded/threads/') && url.searchParams.get('_nc_vs') === 'progressive') p = path.join(path.dirname(p), 'progressive.mp4');
    if (url.pathname.endsWith('/segment.m4s') && url.searchParams.get('sid')) {
      const st = url.searchParams.get('st') === 'audio' ? 'audio' : 'video';
      p = path.join(path.dirname(p), `${st}-${Number(url.searchParams.get('sid'))}.m4s`);
      typeOverride = `${st}/mp4`;
    }
    if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
      const index = path.join(p, 'index.html');
      if (fs.existsSync(index)) return send(index);
      res.writeHead(404).end('not found');
      return;
    }
    send(p);
    function send(file) {
      const size = fs.statSync(file).size;
      // Bilibili serves its .m4s files (audio too) as video/mp4.
      const type = typeOverride || (/[\\/](pieces|embedded)[\\/]/.test(file) && file.endsWith('.m4s') ? 'video/mp4' : TYPES[path.extname(file)] || 'application/octet-stream');
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const stream = (opts) => {
        const chunk = 16 * 1024;
        const s = fs.createReadStream(file, { ...opts, highWaterMark: chunk });
        const rate = typeof slow === 'function' ? slow(url.pathname) : slow === true ? 320 * 1024 : slow;
        if (rate && /\.(mp4|ts|m4s)$/.test(file)) {
          s.on('data', () => {
            s.pause();
            setTimeout(() => s.resume(), (1000 * chunk) / rate);
          });
        }
        res.on('close', () => s.destroy());
        if (fault?.cut != null) {
          // A dropped connection: after `cut` bytes the socket just closes.
          hit.fault = `cut after ${fault.cut} bytes`;
          let sent = 0;
          s.on('data', (b) => {
            sent += b.length;
            if (sent >= fault.cut) {
              s.destroy();
              res.destroy();
            }
          });
        }
        s.pipe(res);
      };
      // Facebook style: the range in the query, answered with 200 and just those bytes.
      if (url.searchParams.has('bytestart') && url.searchParams.has('byteend')) {
        const start = Number(url.searchParams.get('bytestart'));
        const end = Math.min(size - 1, Number(url.searchParams.get('byteend')));
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': end - start + 1 });
        stream({ start, end });
        return;
      }
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
        stream({ start, end });
      } else {
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
        stream({});
      }
    }
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(Object.assign(site, { url: `http://${host}:${server.address().port}/`, close: () => (server.closeAllConnections?.(), server.close()) })))
  );
}
