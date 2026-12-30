// Drives the app the way an agent does: over MCP, against the local test site.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import ffmpegPath from 'ffmpeg-static';
import { build, serve, DURATION, BUILT_APP, HOST_RULES, AD_HOSTS, CONSENT_BUTTON, PLAY_BUTTON } from './fixtures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proof = path.join(root, '.proof');
fs.mkdirSync(proof, { recursive: true });

export function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file]);
  const j = JSON.parse(out);
  return {
    duration: Number(j.format.duration),
    video: j.streams.find((s) => s.codec_type === 'video'),
    audio: j.streams.some((s) => s.codec_type === 'audio'),
  };
}

// switches: Chromium switches for the app (default: the ad hosts mapped to this machine).
// log: keep what the app writes to stderr in .log (a list of lines).
export async function connect(extraEnv = {}, switches = [HOST_RULES], { log = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-test-'));
  const downloads = path.join(tmp, 'downloads');
  const transport = new StdioClientTransport({
    command: BUILT_APP ?? path.join(root, 'bin/downloader-mcp'),
    // The ad-network host names of the test pages resolve to this machine.
    args: BUILT_APP ? ['--mcp', ...switches] : switches,
    env: { ...process.env, DOWNLOADER_DIR: downloads, DOWNLOADER_PROFILE: path.join(tmp, 'profile'), ...extraEnv },
    stderr: log ? 'pipe' : 'ignore',
  });
  const lines = [];
  if (log) transport.stderr.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean)));
  const client = new Client({ name: 'test-agent', version: '0.0.1' });
  await client.connect(transport);
  const once = async (name, args) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 15 * 60 * 1000 });
    const first = r.content[0];
    return { isError: !!r.isError, data: first.type === 'text' ? tryJson(first.text) : first, raw: r };
  };
  // The app cuts every wait to 50 s (no call outlasts an agent's tool timeout);
  // like a patient agent, a longer wait_seconds asks download_status again.
  const call = async (name, args = {}) => {
    const deadline = Date.now() + (args.wait_seconds || 0) * 1000;
    let r = await once(name, args);
    while (['download_video', 'download_status'].includes(name) && !r.isError && r.data?.id && ['queued', 'downloading'].includes(r.data.state) && Date.now() < deadline - 1000)
      r = await once('download_status', { download_id: r.data.id, wait_seconds: Math.min(50, (deadline - Date.now()) / 1000) });
    return r;
  };
  return { client, call, once, downloads, tmp, transport, log: lines };
}

// The middle of the area of one color in a PNG (a screenshot), or null.
export function findColor(png, [r, g, b]) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const raw = execFileSync(ffmpegPath, ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: png, maxBuffer: 64 << 20 });
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (Math.abs(raw[i] - r) < 8 && Math.abs(raw[i + 1] - g) < 8 && Math.abs(raw[i + 2] - b) < 8) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
    }
  return x1 < 0 ? null : { x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), width, height };
}

const tryJson = (t) => {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  const site = await serve(fixtures);
  // The separate-audio stream comes from another site that checks the Referer.
  const cdn = await serve(fixtures, { host: 'localhost', requireReferer: site.url });
  const { client, call, tmp } = await connect();
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    check(`MCP lists the tools: ${tools.join(', ')}`, () =>
      assert.deepEqual(tools, ['cancel_download', 'click', 'download_status', 'download_video', 'list_downloads', 'list_posts', 'list_videos', 'open_page', 'pause_download', 'resume_download', 'screenshot', 'set_ad_blocking', 'show_window', 'window_status'])
    );

    const opened = await call('open_page', { url: `${site.url}?alt=${encodeURIComponent(cdn.url + 'alt/master.m3u8')}`, wait_seconds: 3 });
    const videos = opened.data.videos;
    const byKind = (k) => videos.filter((v) => v.kind === k);
    const file = byKind('file')[0];
    const hls = videos.find((v) => v.url.endsWith('hls/master.m3u8'));
    const alt = videos.find((v) => v.url.endsWith('alt/master.m3u8'));
    const drm = videos.find((v) => v.url.endsWith('drm/master.m3u8'));
    const dash = videos.find((v) => v.url.endsWith('/dash/manifest.mpd'));
    const dashnum = videos.find((v) => v.url.endsWith('dashnum/manifest.mpd'));
    const dashsingle = videos.find((v) => v.url.endsWith('dashsingle/manifest.mpd'));
    const dashdrm = videos.find((v) => v.url.endsWith('dashdrm/manifest.mpd'));

    check(`open_page finds 8 videos, no duplicates (got ${videos.length}: ${videos.map((v) => v.kind + ' ' + new URL(v.url).pathname).join(', ')})`, () =>
      assert.equal(videos.length, 8)
    );
    check('the plain MP4 is found and downloadable', () => assert.ok(file && file.can_download && file.mime === 'video/mp4'));
    check(`the HLS stream lists its qualities, best first (${hls?.qualities?.join(', ')}, ${hls?.duration_s} s)`, () =>
      assert.ok(hls && hls.can_download && hls.quality === '720p' && hls.qualities.join() === '720p,360p' && hls.duration_s === DURATION)
    );
    check('the stream with separate audio is found on the other site (CDN that checks the Referer)', () =>
      assert.ok(alt && alt.can_download && alt.url.startsWith(cdn.url))
    );
    check(`the DRM stream is refused: "${drm?.reason}"`, () => assert.ok(drm && !drm.can_download && drm.protection === 'drm'));
    check(`the DASH streams are found (${[dash, dashnum, dashsingle].map((v) => v?.qualities?.join('/')).join(', ')})`, () =>
      assert.ok([dash, dashnum, dashsingle].every((v) => v?.can_download) && dash.qualities.join() === '720p,360p' && dash.duration_s === DURATION)
    );
    check(`the DASH stream with DRM is refused: "${dashdrm?.reason}"`, () => assert.ok(dashdrm && !dashdrm.can_download && dashdrm.protection === 'drm'));

    const refused = await call('download_video', { video_id: drm.id });
    check('download_video on the DRM stream returns an error', () => assert.ok(refused.isError && /DRM/.test(refused.data)));
    const badQuality = await call('download_video', { video_id: hls.id, quality: '4k' });
    check(`asking for a quality that isn't there says which ones are: "${badQuality.data}"`, () => assert.ok(badQuality.isError && /720p, 360p/.test(badQuality.data)));

    for (const [label, v, quality, expectHeight] of [
      ['plain MP4', file, undefined, 360],
      ['HLS, best quality', hls, undefined, 720],
      ['HLS, asked for 360p', hls, '360p', 360],
      ['HLS with separate audio, from the CDN', alt, undefined, 360],
      ['DASH (timeline), best quality', dash, undefined, 720],
      ['DASH (timeline), asked for 360', dash, '360', 360],
      ['DASH (numbered segments)', dashnum, undefined, 360],
      ['DASH (single file, byte ranges)', dashsingle, undefined, 360],
    ]) {
      const started = await call('download_video', { video_id: v.id, quality });
      assert.ok(!started.isError, `${label}: ${started.data}`);
      const done = await call('download_status', { download_id: started.data.id, wait_seconds: 60 });
      assert.equal(done.data.state, 'done', `${label}: ${JSON.stringify(done.data)}`);
      const p = probe(done.data.file);
      check(`${label} downloaded: ${path.basename(done.data.file)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio}`, () => {
        assert.ok(Math.abs(p.duration - DURATION) < 0.5);
        assert.equal(p.video?.height, expectHeight);
        assert.ok(p.audio);
      });
    }

    // 2.11: Vimeo's own JSON manifest, and a line for parts of an unknown format.
    const vpage = await call('open_page', { url: `${site.url}vimeo/`, wait_seconds: 3 });
    const vids = vpage.data.videos;
    const vimeo = vids.find((v) => v.kind === 'vimeo');
    check(`the Vimeo JSON stream is listed with both qualities, nothing else (${vids.map((v) => `${v.kind} ${v.qualities?.join('/')} ${v.duration_s} s`).join(', ')})`, () =>
      assert.ok(vids.length === 1 && vimeo?.can_download && vimeo.qualities.join() === '720p,360p' && vimeo.duration_s === DURATION && vimeo.url.includes('/playlist.json?'))
    );
    for (const [label, quality, expectHeight] of [['Vimeo JSON, best quality', undefined, 720], ['Vimeo JSON, asked for 360p', '360p', 360]]) {
      const started = await call('download_video', { video_id: vimeo.id, quality });
      assert.ok(!started.isError, `${label}: ${started.data}`);
      const done = await call('download_status', { download_id: started.data.id, wait_seconds: 60 });
      assert.equal(done.data.state, 'done', `${label}: ${JSON.stringify(done.data)}`);
      const p = probe(done.data.file);
      check(`${label} downloaded: ${path.basename(done.data.file)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio}`, () => {
        assert.ok(Math.abs(p.duration - DURATION) < 0.5);
        assert.equal(p.video?.height, expectHeight);
        assert.ok(p.audio);
      });
    }
    const vdrm = (await call('open_page', { url: `${site.url}vimeodrm/`, wait_seconds: 3 })).data.videos;
    check(`the Vimeo JSON stream with a DRM box is refused: "${vdrm[0]?.reason}"`, () =>
      assert.ok(vdrm.length === 1 && vdrm[0].kind === 'vimeo' && !vdrm[0].can_download && vdrm[0].protection === 'drm')
    );
    const unknown = (await call('open_page', { url: `${site.url}unknown/`, wait_seconds: 3 })).data.videos;
    check(`parts with no known manifest give one "not supported yet" entry: "${unknown[0]?.reason}"`, () =>
      assert.ok(unknown.length === 1 && unknown[0].kind === 'unsupported' && !unknown[0].can_download && /isn't supported yet/.test(unknown[0].reason))
    );
    const noDl = await call('download_video', { video_id: unknown[0].id });
    check('download_video on it says why it cannot', () => assert.ok(noDl.isError && /supported yet/.test(noDl.data)));

    // 2.12: media files a player fetches by script, in pieces, with no manifest.
    const desc = (vs) => vs.map((v) => `${v.kind} ${v.qualities?.join('/')} ${v.duration_s} s`).join(', ');
    const one = (await call('open_page', { url: `${site.url}pieces/one/`, wait_seconds: 3 })).data.videos;
    const oneMain = one.find((v) => v.duration_s === DURATION);
    check(`(a) one MP4 in Range pieces is listed once, the 3 s clip fetched whole apart (${desc(one)})`, () =>
      assert.ok(
        one.length === 2 && one.every((v) => v.kind === 'pieces' && v.can_download) && oneMain?.qualities.join() === '360p' && one.some((v) => v.duration_s === 3 && v.qualities.join() === '270p')
      )
    );
    const fb = (await call('open_page', { url: `${site.url}pieces/fb/`, wait_seconds: 3 })).data.videos;
    check(`(b) video-only 720p and 360p and an audio file, range in the query, are one entry with both qualities (${desc(fb)})`, () =>
      assert.ok(fb.length === 1 && fb[0].kind === 'pieces' && fb[0].can_download && fb[0].qualities.join() === '720p,360p' && fb[0].duration_s === DURATION)
    );
    const bili = (await call('open_page', { url: `${site.url}pieces/bili/`, wait_seconds: 3 })).data.videos;
    check(`(c) a video .m4s and an audio .m4s in Range pieces are one entry (${desc(bili)})`, () =>
      assert.ok(bili.length === 1 && bili[0].kind === 'pieces' && bili[0].can_download && bili[0].qualities.join() === '360p' && bili[0].duration_s === DURATION)
    );
    const near = (await call('open_page', { url: `${site.url}pieces/near/`, wait_seconds: 4 })).data.videos;
    check(`(d) a recommendation 0.8 s longer than the page's own video is another video, and not the main one (${desc(near)})`, () =>
      assert.ok(near.length === 2 && near.every((v) => v.qualities.join() === '360p') && near[0].main && near[0].duration_s === DURATION)
    );
    // Downloads right after listing: a page's newer listing replaces the ids, so open each page again.
    for (const [label, pageUrl, pick, quality, expectHeight] of [
      ['(a) MP4 in Range pieces', 'pieces/one/', (vs) => vs.find((v) => v.duration_s === DURATION), undefined, 360],
      ['(b) query pieces, best quality', 'pieces/fb/', (vs) => vs[0], undefined, 720],
      ['(b) query pieces, asked for 360p', 'pieces/fb/', (vs) => vs[0], '360p', 360],
      ['(c) .m4s in Range pieces', 'pieces/bili/', (vs) => vs[0], undefined, 360],
      ['(d) the own video next to one of nearly its length', 'pieces/near/', (vs) => vs[0], undefined, 360],
    ]) {
      const v = pick((await call('open_page', { url: `${site.url}${pageUrl}`, wait_seconds: 3 })).data.videos);
      const started = await call('download_video', { video_id: v.id, quality });
      assert.ok(!started.isError, `${label}: ${started.data}`);
      const done = await call('download_status', { download_id: started.data.id, wait_seconds: 60 });
      assert.equal(done.data.state, 'done', `${label}: ${JSON.stringify(done.data)}`);
      const p = probe(done.data.file);
      check(`${label} downloaded: ${path.basename(done.data.file)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio}`, () => {
        assert.ok(Math.abs(p.duration - DURATION) < 0.5);
        assert.equal(p.video?.height, expectHeight);
        assert.ok(p.audio);
      });
    }

    // 2.18: streams named only in the page's data (an MPD inside JSON or HTML,
    // Bilibili's dash object): every quality, with sound, instead of the pieces.
    for (const [label, sub] of [
      ['(a) a URL-encoded MPD in a JSON answer, after the player fetched 360p video-only pieces', 'meta'],
      ['(b) a JSON-escaped MPD in the page HTML', 'inline'],
      ['(c) a Bilibili-style dash object in the page, the player fetching 360p and audio pieces', 'bili'],
    ]) {
      const vs = (await call('open_page', { url: `${site.url}embedded/${sub}/`, wait_seconds: 4 })).data.videos;
      check(`${label}: one entry with every quality (${desc(vs)})`, () =>
        assert.ok(vs.length === 1 && vs[0].kind === 'dash' && vs[0].can_download && vs[0].qualities.join() === '720p,360p' && vs[0].duration_s === DURATION)
      );
    }
    const edrm = (await call('open_page', { url: `${site.url}embedded/drm/`, wait_seconds: 3 })).data.videos;
    check(`an MPD in the page marked as DRM is refused: "${edrm[0]?.reason}"`, () => assert.ok(edrm.length === 1 && !edrm[0].can_download && /DRM/.test(edrm[0].reason)));
    // 2.15: one video reached two ways (the plain file that plays, and the MPD's
    // track at the same path, Threads style) is one entry: the MPD's, with every quality.
    const th = (await call('open_page', { url: `${site.url}embedded/threads/`, wait_seconds: 4 })).data.videos;
    check(`(d) Threads style: the plain file and the MPD's track at its path are one entry (${desc(th)})`, () =>
      assert.ok(th.length === 1 && th[0].kind === 'dash' && th[0].main && th[0].can_download && th[0].qualities.join() === '720p,360p')
    );
    for (const [label, sub, quality, expectHeight] of [
      ['(d) Threads style, asked for 360p', 'threads', '360p', 360],
      ['(a) MPD in JSON, best quality', 'meta', undefined, 720],
      ['(a) MPD in JSON, asked for 360p', 'meta', '360p', 360],
      ['(c) Bilibili dash, best quality', 'bili', undefined, 720],
    ]) {
      const v = (await call('open_page', { url: `${site.url}embedded/${sub}/`, wait_seconds: 4 })).data.videos[0];
      const started = await call('download_video', { video_id: v.id, quality });
      assert.ok(!started.isError, `${label}: ${started.data}`);
      const done = await call('download_status', { download_id: started.data.id, wait_seconds: 60 });
      assert.equal(done.data.state, 'done', `${label}: ${JSON.stringify(done.data)}`);
      const p = probe(done.data.file);
      check(`${label} downloaded: ${path.basename(done.data.file)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio}`, () => {
        assert.ok(Math.abs(p.duration - DURATION) < 0.5);
        assert.equal(p.video?.height, expectHeight);
        assert.ok(p.audio);
      });
    }

    // 2.13: the main video first, no ads, previews after it; an audio-only
    // variant last; parts that need the playlist's signed query.
    const offers = (await call('open_page', { url: `${site.url}offers/`, wait_seconds: 4 })).data.videos;
    const adsListed = offers.filter((v) => AD_HOSTS.includes(new URL(v.url).hostname) || v.url.includes('/offers/ads/'));
    check(`the ad-heavy page lists its main video first, then the 3 previews, no ad (${offers.map((v) => `${v.main ? 'main ' : ''}${new URL(v.url).pathname} ${v.duration_s} s`).join(', ')})`, () =>
      assert.ok(
        offers.length === 4 &&
          adsListed.length === 0 &&
          offers[0].main &&
          offers[0].url.endsWith('/offers/main.mp4') &&
          offers.slice(1).every((v) => !v.main && /\/offers\/previews\/p\d\.mp4$/.test(v.url))
      )
    );
    const ao = (await call('open_page', { url: `${site.url}audioonly/`, wait_seconds: 3 })).data.videos;
    check(`an HLS stream with an audio-only variant: the lowest quality is a video one, "audio only" last (${ao[0]?.qualities?.join(', ')})`, () =>
      assert.ok(ao.length === 1 && ao[0].qualities.join() === '720p,360p,audio only')
    );
    const aoDone = (await call('download_video', { video_id: ao[0].id, quality: 'audio only', wait_seconds: 60 })).data;
    const aoProbe = probe(aoDone.file);
    check(`"audio only" downloads the sound alone: ${path.basename(aoDone.file)}, ${aoProbe.duration.toFixed(1)} s, video: ${!!aoProbe.video}, audio: ${aoProbe.audio}`, () =>
      assert.ok(aoDone.state === 'done' && !aoProbe.video && aoProbe.audio && Math.abs(aoProbe.duration - DURATION) < 0.5)
    );
    // 2.15: a master with a query, its media playlists asked for bare (X, Reddit): one entry, not three.
    const cq = (await call('open_page', { url: `${site.url}childquery/`, wait_seconds: 3 })).data.videos;
    check(`a master with a query and its media playlists asked for bare are one entry (${cq.map((v) => `${v.kind} ${v.qualities?.join('/')} ${new URL(v.url).pathname}${new URL(v.url).search}`).join(', ')})`, () =>
      assert.ok(cq.length === 1 && cq[0].url.endsWith('alt/master.m3u8?tag=14') && cq[0].qualities.join() === '360p')
    );
    const unsigned = await fetch(`${site.url}signed/360_0.ts`);
    const signed = (await call('open_page', { url: `${site.url}signed/`, wait_seconds: 3 })).data.videos;
    const sDone = (await call('download_video', { video_id: signed[0]?.id, wait_seconds: 60 })).data;
    const sProbe = sDone.file ? probe(sDone.file) : {};
    check(`signed parts (a bare part gives ${unsigned.status}) download with the playlist's query: ${path.basename(sDone.file || '')}, ${sProbe.duration?.toFixed(1)} s, ${sProbe.video?.width}x${sProbe.video?.height}, audio: ${sProbe.audio}`, () =>
      assert.ok(unsigned.status === 403 && signed.length === 1 && sDone.state === 'done' && sProbe.video?.height === 360 && sProbe.audio && Math.abs(sProbe.duration - DURATION) < 0.5)
    );

    // 2.14: in the hidden window, a click at a point of the screenshot lands
    // there, also inside a cross-site iframe (the consent dialog).
    const consentUrl = `${site.url}consent/?frame=${encodeURIComponent(cdn.url + 'consent/frame.html')}`;
    const asked = (await call('open_page', { url: consentUrl, wait_seconds: 2 })).data;
    const screenshot = async (name) => {
      const png = Buffer.from((await call('screenshot')).data.data, 'base64');
      fs.writeFileSync(path.join(proof, '2.14', name), png);
      return png;
    };
    fs.mkdirSync(path.join(proof, '2.14'), { recursive: true });
    const reject = findColor(await screenshot('1-consent.png'), CONSENT_BUTTON);
    check(`the consent page lists no video while the dialog (from ${new URL(cdn.url).host}, the page on ${new URL(site.url).host}) covers it; "Reject all" is at ${reject?.x},${reject?.y} of a ${reject?.width}x${reject?.height} screenshot`, () =>
      assert.ok(asked.videos.length === 0 && asked.title === 'Consent: asked' && reject)
    );
    const rejected = (await call('click', { x: reject.x, y: reject.y, wait_seconds: 1 })).data;
    const play = findColor(await screenshot('2-rejected.png'), PLAY_BUTTON);
    check(`a click on "Reject all" (inside the cross-site iframe) closes the dialog: "${rejected.title}"`, () =>
      assert.ok(rejected.title === 'Consent: rejected' && rejected.videos.length === 0 && play)
    );
    const played = (await call('click', { x: play.x, y: play.y, wait_seconds: 2 })).data;
    await screenshot('3-playing.png');
    check(`then a click on Play gets the video listed: "${played.title}", ${played.videos.map((v) => `${v.kind} ${new URL(v.url).pathname} ${v.duration_s} s`).join(', ')} (.proof/2.14/)`, () =>
      assert.ok(played.title === 'Consent: playing' && played.videos.length === 1 && played.videos[0].url.endsWith('/consent/video.mp4') && played.videos[0].can_download)
    );

    const shot = await call('screenshot');
    const png = Buffer.from(shot.data.data, 'base64');
    fs.writeFileSync(path.join(proof, 'mcp-screenshot.png'), png);
    check(`screenshot returns a PNG of the page (${png.length} bytes, .proof/mcp-screenshot.png)`, () =>
      assert.ok(shot.data.type === 'image' && png.length > 5000)
    );
  } finally {
    await client.close();
    site.close();
    cdn.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`MCP test: ${r.length} checks passed`),
    (e) => {
      console.error('MCP test FAILED:', e.message);
      process.exit(1);
    }
  );
}
