// YouTube (2.16), against the local stand-in (youtube-standin.mjs): the reader
// of UMP answers (no app), then the agent path over MCP and the window path.
// The app must list the watch page's video, download it by driving the
// player in a hidden page, keep only that video's segments (not the ad's),
// never ask the googlevideo.com stand-in for anything itself, and never list
// a pre-roll another site's player plays from googlevideo.com.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { build, serve, DURATION } from './fixtures.mjs';
import { connect, probe } from './mcp.test.mjs';
import { launch, windowShot, pageSession } from './gui.test.mjs';
import { buildYoutube, serveYoutube, YT_ID, AD_ID, YT_SWITCHES, umpPart, umpVarint, segmentParts, formatInitPb, POSTER_GREEN, OG_RED } from './youtube-standin.mjs';
import { readAnswer, umpParts } from '../src/ump.js';
import { youtubeId } from '../src/youtube.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proof = path.join(root, '.proof/2.16');

// ffmpeg decodes the whole file: no error line.
function decodes(file) {
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  return r.status === 0 && !r.stderr.trim() ? 'no error' : `exit ${r.status}: ${r.stderr.trim().slice(0, 200)}`;
}

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  buildYoutube(fixtures);
  fs.mkdirSync(proof, { recursive: true });
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  // --- The reader, no app ---
  const widths = [1, 2, 3, 4, 5].map((w) => umpParts(umpPart(20, Buffer.from('x'), w))[0]?.type);
  check(`UMP part types read in every varint width (1–5 bytes): ${widths.join(', ')}`, () => assert.deepEqual(widths, [20, 20, 20, 20, 20]));
  const big = Buffer.alloc(3000000, 7);
  const sizes = [5, 200, 20000, big.length].map((n) => umpParts(umpPart(21, big.subarray(0, n)))[0]?.data.length);
  check(`UMP part sizes read (1-, 2-, 3- and 4-byte lengths): ${sizes.join(', ')}`, () => assert.deepEqual(sizes, [5, 200, 20000, 3000000]));
  const answer = readAnswer(
    Buffer.concat([
      umpPart(42, formatInitPb({ videoId: YT_ID, itag: 136, lmt: 1700000000000136, endMs: 6000, endSegment: 3, mime: 'video/mp4; codecs="avc1"' })),
      ...segmentParts(7, { videoId: YT_ID, itag: 136, lmt: 1700000000000136, segment: 2, startMs: 2000, durationMs: 2000 }, Buffer.from('segment two')),
      umpPart(21, Buffer.from([9, 1, 2])), // media for a header never announced: dropped
      umpPart(20, Buffer.from([0x0a])).subarray(0, 3), // cut off at the end: dropped
    ])
  );
  const s = answer.segments[0];
  check(`an answer: format ${answer.formats[0]?.itag} (${answer.formats[0]?.endSegment} segments, ${answer.formats[0]?.endMs} ms, lmt ${answer.formats[0]?.lmt}); segment ${s?.segment} of ${s?.videoId} at ${s?.startMs} ms, "${s?.data}"`, () =>
    assert.ok(answer.formats[0]?.lmt === 1700000000000136 && answer.formats[0].endSegment === 3 && answer.segments.length === 1 && s.itag === 136 && s.segment === 2 && String(s.data) === 'segment two')
  );
  const ids = ['https://www.youtube.com/watch?v=PVGeM40dABA&t=3', 'https://m.youtube.com/watch?v=PVGeM40dABA', 'https://www.youtube.com/shorts/PVGeM40dABA', 'https://www.youtube.com/', 'https://www.youtube.com.evil.example/watch?v=PVGeM40dABA', 'https://www.youtube.com/watch?v=short'].map(youtubeId);
  check(`watch pages are told by their address: ${ids.map(String).join(', ')}`, () => assert.deepEqual(ids, ['PVGeM40dABA', 'PVGeM40dABA', 'PVGeM40dABA', null, null, null]));

  const site = await serve(fixtures);
  const yt = await serveYoutube(fixtures);
  const gvRequests = () => yt.requests.filter((r) => /googlevideo/.test(r.host));

  // --- The agent, over MCP ---
  const { client, call, tmp } = await connect({}, YT_SWITCHES);
  try {
    const opened = await call('open_page', { url: yt.watchUrl, wait_seconds: 3 });
    const videos = opened.data.videos;
    const v = videos[0];
    check(`the watch page lists one video: ${v?.kind}, ${v?.qualities?.join('/')}, plays ${v?.quality}, ${v?.duration_s} s, main (${videos.length} listed)`, () =>
      assert.ok(videos.length === 1 && v.kind === 'youtube' && v.main && v.can_download && v.qualities.join() === '720p,360p' && v.quality === '720p' && v.duration_s === DURATION)
    );
    const before = gvRequests().length;
    for (const [label, quality, height] of [['as the player plays it (720p)', undefined, 720], ['asked for 360p', '360p', 360]]) {
      const t0 = Date.now();
      const done = await call('download_video', { video_id: v.id, quality, wait_seconds: 120 });
      assert.equal(done.data.state, 'done', `${label}: ${JSON.stringify(done.data)}`);
      const p = probe(done.data.file);
      check(`download ${label}: ${p.duration.toFixed(2)} s, ${p.video?.width}x${p.video?.height}, audio ${p.audio}, ffmpeg: ${decodes(done.data.file)} (${((Date.now() - t0) / 1000).toFixed(1)} s; the ad's segment left out)`, () =>
        assert.ok(Math.abs(p.duration - DURATION) <= 0.5 && p.video?.height === height && p.audio && decodes(done.data.file) === 'no error')
      );
    }
    // 2.20: the default quality from Settings reaches YouTube's player too: 480p takes 360p, the nearest lower one.
    fs.writeFileSync(path.join(tmp, 'profile', 'settings.json'), JSON.stringify({ quality: '480p' }));
    const listed = (await call('list_videos')).data.videos[0];
    const d480 = await call('download_video', { video_id: v.id, wait_seconds: 120 });
    const p480 = d480.data.state === 'done' ? probe(d480.data.file) : null;
    check(`with 480p as the default quality in Settings, no quality given: default_quality ${listed?.default_quality}, saved ${p480?.video?.width}x${p480?.video?.height}`, () =>
      assert.ok(listed?.default_quality === '360p' && p480?.video?.height === 360, JSON.stringify(d480.data))
    );
    const during = gvRequests().slice(before);
    const notPlayer = during.filter((r) => r.method !== 'POST' || r.dest !== 'empty');
    check(`while downloading, every request to googlevideo.com came from the player (${during.length} POSTs by fetch, ${notPlayer.length} other)`, () => assert.ok(during.length >= 6 && !notPlayer.length, JSON.stringify(notPlayer)));
    const shot = await call('screenshot');
    fs.writeFileSync(path.join(proof, 'agent-standin.png'), Buffer.from(shot.data.data, 'base64'));

    // A pre-roll from googlevideo.com on another site, by a plain GET: never listed, never fetched by the app.
    const pre = gvRequests().length;
    const ima = await call('open_page', { url: `${site.url}ima/?gv=${encodeURIComponent(yt.preroll)}`, wait_seconds: 4 });
    const gets = gvRequests().slice(pre);
    check(`a page with a googlevideo.com pre-roll lists only its own stream (${ima.data.videos.map((x) => x.kind).join(', ')}); the pre-roll was played (${gets.filter((r) => r.dest === 'video').length} GETs by the <video>, ${gets.filter((r) => r.dest !== 'video').length} other)`, () =>
      assert.ok(ima.data.videos.length === 1 && ima.data.videos[0].kind === 'hls' && gets.length && gets.every((r) => r.method === 'GET' && r.dest === 'video'))
    );
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // --- A person, in the window ---
  const wtmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-yt-'));
  const app = await launch({ DOWNLOADER_DIR: path.join(wtmp, 'downloads'), DOWNLOADER_PROFILE: path.join(wtmp, 'profile') }, YT_SWITCHES);
  try {
    const page = app.ui;
    await page.waitForSelector('#url');
    const gvBefore = gvRequests().length;
    await page.fill('#url', yt.watchUrl);
    await page.press('#url', 'Enter');
    const item = page.locator('#list .item', { hasText: 'YouTube (via its player)' });
    await page.waitForFunction(() => /YouTube \(via its player\) · 2 qualities · 720p · 6 s/.test(document.querySelector('#list .item .meta')?.textContent || ''), null, { timeout: 20000 });
    const meta = await item.locator('.meta').innerText();
    const picked = await item.locator('select').inputValue();
    check(`the panel shows "${meta}", the menu on ${picked}`, () => assert.ok(picked === '720p'));
    // 2.21: the card's thumbnail is a picture of the page's player, never a
    // frame the app fetches itself: past the time a frame would be taken
    // (4 s), every request to googlevideo.com still came from the player.
    await page.waitForTimeout(7000);
    const ytCard = await page.evaluate(() => ({ shot: !!document.querySelector('#list .item img.shot')?.naturalWidth, ph: !!document.querySelector('#list .item .ph') }));
    const gvWindow = gvRequests().slice(gvBefore);
    const gvOther = gvWindow.filter((r) => r.method !== 'POST' || r.dest !== 'empty');
    check(`the YouTube card's thumbnail (${ytCard.shot ? 'a picture of the player' : 'none yet'}) sends nothing to googlevideo.com: ${gvWindow.length} requests there in 7 s, all POSTs by the player (${gvOther.length} other)`, () =>
      assert.ok(gvWindow.length >= 1 && !gvOther.length, JSON.stringify(gvOther))
    );
    await windowShot(app, yt.watchUrl, path.join(proof, 'window-found.png'));
    await item.locator('button.download').click();
    await item.locator('.dl').first().waitFor({ timeout: 10000 });
    const running = await item.locator('.dl').first().innerText();
    await windowShot(app, yt.watchUrl, path.join(proof, 'window-downloading.png'));
    await item.locator('.dl.ok').waitFor({ timeout: 120000 });
    const saved = (await item.locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
    const p = probe(saved);
    check(`Download in the window ("${running}" while it ran) saves ${path.basename(saved)}: ${p.duration.toFixed(2)} s, ${p.video?.width}x${p.video?.height}, audio ${p.audio}, ffmpeg: ${decodes(saved)}`, () =>
      assert.ok(Math.abs(p.duration - DURATION) <= 0.5 && p.video?.height === 720 && p.audio && decodes(saved) === 'no error')
    );
    await windowShot(app, yt.watchUrl, path.join(proof, 'window-downloaded.png'));
    // 360p from the menu: the hidden page sets the player's quality, which
    // YouTube keeps for every tab; the person's own setting is put back after.
    await item.locator('select').selectOption('360p');
    await item.locator('button.download').click();
    await page.waitForFunction(() => document.querySelectorAll('#list .item .dl.ok').length === 2, null, { timeout: 120000 });
    const saved360 = (await item.locator('.dl.ok').nth(1).innerText()).replace(/^Saved:\s*/, '');
    const watch = await pageSession(app.port, yt.watchUrl);
    const pref = await watch.evaluate("localStorage.getItem('yt-player-quality')");
    check(`360p from the menu saves ${probe(saved360).video?.height}p; the quality YouTube keeps for every tab is put back after (${pref})`, () =>
      assert.ok(probe(saved360).video?.height === 360 && pref === null)
    );
    watch.close();

    // 2.21: a consent dialog over the player (YouTube's EU one, which the
    // page's own hit test sees through while it opens): the card never shows
    // the dialog. Its picture is the video's picture on YouTube's image
    // server: the poster the page has loaded (read from the page, no request
    // of the app's own; its black bars cut off), else the og:image, fetched.
    // Nothing goes to googlevideo.com but the player's own POSTs.
    const ytPicture = async (url, shot) => {
      const imgBefore = yt.requests.length;
      const gvStart = gvRequests().length;
      await page.fill('#url', url);
      await page.press('#url', 'Enter');
      for (let i = 0; i < 100 && (await page.evaluate(() => window.api.state().then((s) => s.url))) !== url; i++) await page.waitForTimeout(200);
      let px = null;
      for (let i = 0; i < 100 && !px; i++) {
        await page.waitForTimeout(200);
        px = await page.evaluate(() => {
          const img = document.querySelector('#list .item img.shot');
          if (!img?.naturalWidth) return null;
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);
          const at = (x, y) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)];
          return { w: c.width, h: c.height, mid: at(c.width >> 1, c.height >> 1), top: at(c.width >> 1, 2), bottom: at(c.width >> 1, c.height - 3) };
        });
      }
      await windowShot(app, url, path.join(root, '.proof/2.21', shot));
      const imgs = yt.requests.slice(imgBefore).filter((r) => r.host === 'i.ytimg.com');
      const gvOther = gvRequests().slice(gvStart).filter((r) => r.method !== 'POST' || r.dest !== 'empty');
      return { px, imgs, gvOther, gvAll: gvRequests().length - gvStart };
    };
    const near = (a, b) => !!a && a.every((c, i) => Math.abs(c - b[i]) < 40);
    const show = (p) => (p ? `${p.w}x${p.h}, middle ${p.mid.join(',')}, top ${p.top.join(',')}, bottom ${p.bottom.join(',')}` : 'none');
    const loaded = await ytPicture(`${yt.watchUrl}&consent=1&poster=1`, 'youtube-consent-poster.png');
    check(`YouTube with a consent dialog over the player: the card shows the poster the page loaded, bars cut off (${show(loaded.px)}; poster ${POSTER_GREEN.join(',')}); i.ytimg.com got ${loaded.imgs.length} request (${loaded.imgs.map((r) => `${r.path} for the page's ${r.dest}`).join(', ')}); googlevideo.com: ${loaded.gvAll} requests, ${loaded.gvOther.length} not the player's`, () =>
      assert.ok(
        loaded.px && near(loaded.px.mid, POSTER_GREEN) && near(loaded.px.top, POSTER_GREEN) && near(loaded.px.bottom, POSTER_GREEN) && Math.abs(loaded.px.w / loaded.px.h - 16 / 9) < 0.05 &&
          loaded.imgs.length === 1 && loaded.imgs[0].path.endsWith('/hqdefault.jpg') && loaded.imgs[0].dest === 'image' && !loaded.gvOther.length,
        JSON.stringify(loaded)
      )
    );
    const named = await ytPicture(`${yt.watchUrl}&consent=1`, 'youtube-consent-named.png');
    check(`the same without a loaded poster: the card shows the og:image the page names (${show(named.px)}; og:image ${OG_RED.join(',')}), fetched once (${named.imgs.map((r) => `${r.method} ${r.path}`).join(', ')}); googlevideo.com: ${named.gvAll} requests, ${named.gvOther.length} not the player's`, () =>
      assert.ok(named.px && near(named.px.mid, OG_RED) && named.imgs.length === 1 && named.imgs[0].path.endsWith('/maxresdefault.jpg') && !named.gvOther.length, JSON.stringify(named))
    );
    check('screenshots saved: .proof/2.16/agent-standin.png, window-found.png, window-downloading.png, window-downloaded.png; .proof/2.21/youtube-consent-{poster,named}.png', () =>
      assert.ok(
        ['agent-standin', 'window-found', 'window-downloading', 'window-downloaded'].every((f) => fs.existsSync(path.join(proof, `${f}.png`))) &&
          ['youtube-consent-poster', 'youtube-consent-named'].every((f) => fs.existsSync(path.join(root, '.proof/2.21', `${f}.png`)))
      )
    );
  } finally {
    await app.browser.close().catch(() => {});
    await new Promise((r) => {
      if (app.proc.exitCode !== null) return r();
      app.proc.once('exit', r);
      app.proc.kill();
    });
    site.close();
    yt.close();
    fs.rmSync(wtmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`YouTube test: ${r.length} checks passed`),
    (e) => {
      console.error('YouTube test FAILED:', e.message);
      process.exit(1);
    }
  );
}
