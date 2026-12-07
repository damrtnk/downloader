// 2.25: stop, pause, resume and retry downloads, against a stand-in page that
// offers a 12 s plain file, an HLS stream and a DASH stream (0.5 s parts),
// served slowly so each download runs for several seconds. Over MCP and in
// the window: pause stops the traffic (the server sees no new request from
// the app), resume goes on from the next byte or part and the file decodes
// whole; cancel deletes what was fetched; a connection the server cuts is
// tried again; a paused download survives a restart; a waiting download can
// be cancelled or started now; YouTube's stand-in can be paused and cancelled.
// Screenshots of the card paused, failed with Retry and cancelled, light and
// dark: .proof/2.25/.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { build, serve } from './fixtures.mjs';
import { connect, probe } from './mcp.test.mjs';
import { launch } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { buildYoutube, serveYoutube, YT_SWITCHES } from './youtube-standin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof/2.25');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SECONDS = 12;
const VERSION = '2.25a';
const FILE_RATE = 400 * 1024; // the plain file, bytes per second (one connection)
const PART_RATE = 48 * 1024; // stream parts, per connection
const FILE = '/control/long.mp4';
const HLS = '/control/hls/';
const DASH = '/control/dash/';

function buildControl(dir) {
  const ready = path.join(dir, 'ready');
  if (fs.existsSync(ready) && fs.readFileSync(ready, 'utf8') === VERSION) return;
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of ['hls', 'dash']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const ff = (args) => execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
  const src = ['-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=25:duration=${SECONDS}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${SECONDS}`];
  const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-force_key_frames', 'expr:gte(t,n_forced*0.5)', '-c:a', 'aac', '-b:a', '96k'];
  ff([...src, ...enc, '-movflags', '+faststart', path.join(dir, 'long.mp4')]);
  ff([...src, ...enc, '-f', 'hls', '-hls_time', '0.5', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(dir, 'hls/p_%d.ts'), path.join(dir, 'hls/360.m3u8')]);
  fs.writeFileSync(path.join(dir, 'hls/master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360\n360.m3u8\n');
  ff([...src, '-map', '0:v', '-map', '1:a', ...enc, '-f', 'dash', '-seg_duration', '0.5', '-use_template', '1', '-use_timeline', '0', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', path.join(dir, 'dash/manifest.mpd')]);
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<!DOCTYPE html><title>Pause and resume</title><body style="font-family:sans-serif;margin:40px;background:#f2f7ee"><h1>Pause and resume</h1>
<p>A 12 s file, an HLS stream and a DASH stream.</p>
<video src="long.mp4" preload="metadata" muted width="480" controls></video>
<script>fetch('hls/master.m3u8').then((r) => r.text()); fetch('dash/manifest.mpd').then((r) => r.text());</script></body>`
  );
  fs.writeFileSync(ready, VERSION);
}

// The parts of each stream, in the order the app fetches them.
const hlsNames = (dir) => [fs.readFileSync(path.join(dir, 'hls/360.m3u8'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'))];
function dashNames(dir) {
  const count = Math.ceil(SECONDS / 0.5);
  return [0, 1].map((rep) => [`init-stream${rep}.m4s`, ...Array.from({ length: count }, (_, i) => `chunk-stream${rep}-${String(i + 1).padStart(5, '0')}.m4s`)]);
}

// ffmpeg decodes the whole file without an error line; its length.
function playable(file) {
  if (!fs.existsSync(file)) return { ok: false, why: 'no file' };
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  const p = probe(file);
  const ok = r.status === 0 && !r.stderr.trim() && Math.abs(p.duration - SECONDS) <= 0.5 && !!p.video && p.audio;
  return { ok, duration: p.duration, why: ok ? '' : `exit ${r.status} ${r.stderr.trim().slice(0, 200)} ${p.duration} s` };
}

// What an unfinished download has on disk: <file>.part, or the <file>.parts folder.
function partial(file) {
  let n = 0;
  if (fs.existsSync(`${file}.part`)) n += fs.statSync(`${file}.part`).size;
  if (fs.existsSync(`${file}.parts`)) for (const f of fs.readdirSync(`${file}.parts`)) n += fs.statSync(path.join(`${file}.parts`, f)).size;
  return n;
}
const written = (file) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(`${file}.parts`, 'progress.json'), 'utf8')).tracks.map((t) => t.written);
  } catch {
    return null;
  }
};
const leftovers = (file) => [file, `${file}.part`, `${file}.parts`].filter((f) => fs.existsSync(f));

async function until(fn, what, timeout = 30000) {
  for (const end = Date.now() + timeout; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  const cdir = path.join(fixtures, 'control');
  buildControl(cdir);
  buildYoutube(fixtures);
  fs.mkdirSync(shots, { recursive: true });
  const site = await serve(fixtures, { slow: (p) => (p === FILE ? FILE_RATE : p.startsWith(HLS) || p.startsWith(DASH) ? PART_RATE : false) });
  const page = `${site.url}control/`;
  // The app's own requests (a <video> element's carry Sec-Fetch-Dest: video).
  const appHits = (prefix, since = 0) => site.hits.filter((h) => h.path.startsWith(prefix) && h.dest !== 'video' && h.dest !== 'audio' && h.at >= since);
  // After a pause: half a second for requests already on their way, then 3 s with no new one and no new byte on disk.
  const quiet = async (prefix, file) => {
    await sleep(600);
    const n = appHits(prefix).length;
    const bytes = partial(file);
    await sleep(3000);
    return { requests: appHits(prefix).length - n, bytes: partial(file) - bytes, have: partial(file) };
  };
  // Parts fetched again after a resume, of those written before the pause.
  const refetched = (names, done, prefix, since) => {
    const first = new Set(names.flatMap((list, i) => list.slice(0, done[i] || 0)));
    return appHits(prefix, since).map((h) => path.basename(h.path)).filter((n) => first.has(n));
  };
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-control-'));
  let agent = null;
  let app = null;
  try {
    // ===== The agent, over MCP =====
    const env = { DOWNLOADER_DIR: path.join(tmp, 'agent-downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'agent-profile') };
    agent = await connect(env);
    let call = agent.call;
    const status = async (id) => (await call('download_status', { download_id: id })).data;
    const opened = await call('open_page', { url: page, wait_seconds: 3 });
    const find = (videos, end) => videos.find((v) => new URL(v.url).pathname.endsWith(end));
    let videos = opened.data.videos;
    const vf = find(videos, 'long.mp4');
    const vh = find(videos, 'hls/master.m3u8');
    const vd = find(videos, 'dash/manifest.mpd');
    check(`the stand-in lists the file, the HLS and the DASH stream (${videos.map((v) => `${v.kind} ${v.duration_s} s`).join(', ')})`, () => assert.ok(vf && vh && vd, JSON.stringify(videos)));

    const df = (await call('download_video', { video_id: vf.id })).data;
    const dh = (await call('download_video', { video_id: vh.id })).data;
    const dd = (await call('download_video', { video_id: vd.id })).data;
    await until(async () => (await status(df.id)).size_mb > 0.2 || partial(df.file) > 200000, 'the file to move');
    await until(() => (written(dh.file)?.[0] || 0) >= 2, 'two HLS parts');
    await until(() => (written(dd.file)?.[0] || 0) >= 3, 'three DASH video parts');
    const paused = [];
    for (const d of [df, dh, dd]) paused.push((await call('pause_download', { download_id: d.id })).data);
    const [qf, qh, qd] = await Promise.all([quiet(FILE, df.file), quiet(HLS, dh.file), quiet(DASH, dd.file)]);
    check(`pause_download: ${paused.map((p) => `${p.id} ${p.state}`).join(', ')}; in the next 3 s the server got ${qf.requests}/${qh.requests}/${qd.requests} requests (file/HLS/DASH), the partial files grew ${qf.bytes}/${qh.bytes}/${qd.bytes} bytes (they hold ${qf.have}/${qh.have}/${qd.have})`, () =>
      assert.ok(paused.every((p) => p.state === 'paused') && [qf, qh, qd].every((q) => q.requests === 0 && q.bytes === 0 && q.have > 0))
    );
    const statusAll = (await call('download_status')).data;
    check(`download_status lists them as paused (${statusAll.map((d) => `${d.id} ${d.state} ${Math.round(d.progress * 100)} %`).join(', ')})`, () =>
      assert.ok([df, dh, dd].every((d) => statusAll.find((x) => x.id === d.id)?.state === 'paused'))
    );

    // The plain file goes on from the next byte.
    const fileHad = fs.statSync(`${df.file}.part`).size;
    let t = Date.now();
    await call('resume_download', { download_id: df.id });
    let done = (await call('download_status', { download_id: df.id, wait_seconds: 60 })).data;
    const firstAfter = appHits(FILE, t)[0];
    let play = playable(df.file);
    check(`resume_download: the file goes on with "Range: ${firstAfter?.range}" (it had ${fileHad} bytes), ${done.state}, ${play.duration?.toFixed(2)} s, ffmpeg decodes it`, () =>
      assert.ok(done.state === 'done' && firstAfter?.range === `bytes=${fileHad}-` && play.ok && !leftovers(df.file).slice(1).length, play.why)
    );
    // The HLS stream goes on from the next part.
    const hlsDone = written(dh.file);
    t = Date.now();
    await call('resume_download', { download_id: dh.id });
    done = (await call('download_status', { download_id: dh.id, wait_seconds: 90 })).data;
    let again = refetched(hlsNames(cdir), hlsDone, HLS, t);
    play = playable(dh.file);
    check(`HLS goes on from part ${hlsDone[0] + 1}: none of the ${hlsDone[0]} parts it had is asked for again (${again.length}), ${done.state}, ${play.duration?.toFixed(2)} s, ffmpeg decodes it`, () =>
      assert.ok(done.state === 'done' && !again.length && play.ok && !fs.existsSync(`${dh.file}.parts`), `${again} ${play.why}`)
    );

    // A restart: the paused DASH download comes back paused, and finishes.
    const dashDone = written(dd.file);
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    await sleep(1000);
    agent = await connect(env);
    call = agent.call;
    const back = (await call('download_status')).data;
    const db = back.find((d) => d.id === dd.id);
    check(`after a restart download_status lists the DASH download paused (${back.map((d) => `${d.id} ${d.state} ${d.size_mb} MB`).join(', ')})`, () => assert.ok(db?.state === 'paused' && db.file === dd.file, JSON.stringify(back)));
    t = Date.now();
    await call('resume_download', { download_id: dd.id });
    done = (await call('download_status', { download_id: dd.id, wait_seconds: 90 })).data;
    again = refetched(dashNames(cdir), dashDone, DASH, t);
    play = playable(dd.file);
    check(`then resume_download goes on from parts ${dashDone.map((n) => n + 1).join('/')} (video/audio): ${again.length} asked for again, ${done.state}, ${play.duration?.toFixed(2)} s, ffmpeg decodes it`, () =>
      assert.ok(done.state === 'done' && !again.length && play.ok, `${again} ${play.why}`)
    );

    // Cancel: a running plain file and a running stream; nothing stays on disk.
    videos = (await call('open_page', { url: page, wait_seconds: 3 })).data.videos;
    const cf = (await call('download_video', { video_id: find(videos, 'long.mp4').id })).data;
    const ch = (await call('download_video', { video_id: find(videos, 'hls/master.m3u8').id })).data;
    await until(() => partial(cf.file) > 100000 && (written(ch.file)?.[0] || 0) >= 1, 'both to move');
    const cancelled = [(await call('cancel_download', { download_id: cf.id })).data, (await call('cancel_download', { download_id: ch.id })).data];
    await sleep(800);
    check(`cancel_download: ${cancelled.map((c) => c.state).join(', ')}; left on disk: ${[...leftovers(cf.file), ...leftovers(ch.file)].length} files (the partial file, the parts folder and the reserved name are gone)`, () =>
      assert.ok(cancelled.every((c) => c.state === 'cancelled') && !leftovers(cf.file).length && !leftovers(ch.file).length)
    );

    // A connection cut half-way, for the file and for one part of the stream: tried again, and they finish.
    let cuts = 0;
    site.fault = (url, _req, hit) => {
      if (hit.dest === 'video') return null;
      if (url.pathname === FILE && cuts === 0) return cuts++, { cut: 300000 };
      if (url.pathname === `${HLS}p_5.ts` && cuts === 1) return cuts++, { cut: 20000 };
      return null;
    };
    t = Date.now();
    const rf = (await call('download_video', { video_id: find(videos, 'long.mp4').id })).data;
    const rh = (await call('download_video', { video_id: find(videos, 'hls/master.m3u8').id })).data;
    const [ef, eh] = [(await call('download_status', { download_id: rf.id, wait_seconds: 90 })).data, (await call('download_status', { download_id: rh.id, wait_seconds: 90 })).data];
    site.fault = null;
    const fileTries = appHits(FILE, t).map((h) => h.range || 'whole');
    const partTries = appHits(`${HLS}p_5.ts`, t).length;
    const [pf, ph] = [playable(rf.file), playable(rh.file)];
    check(`a connection cut after 300 KB is tried again from there (requests: ${fileTries.join(', ')}), and one cut inside part 5 of the stream (${partTries} tries): ${ef.state}, ${eh.state}, both decode`, () =>
      assert.ok(cuts === 2 && ef.state === 'done' && eh.state === 'done' && fileTries.length === 2 && /^bytes=[1-9]\d*-$/.test(fileTries[1]) && partTries === 2 && pf.ok && ph.ok, `${pf.why} ${ph.why}`)
    );

    // Waiting downloads (one at a time): one is cancelled, one starts now.
    fs.writeFileSync(path.join(env.DOWNLOADER_PROFILE, 'settings.json'), JSON.stringify({ parallel: 1 }));
    await sleep(1500); // the settings file is watched
    const w1 = (await call('download_video', { video_id: find(videos, 'long.mp4').id })).data;
    const w2 = (await call('download_video', { video_id: find(videos, 'hls/master.m3u8').id })).data;
    const w3 = (await call('download_video', { video_id: find(videos, 'dash/manifest.mpd').id })).data;
    const wc = (await call('cancel_download', { download_id: w2.id })).data;
    await sleep(500);
    const ws = (await call('resume_download', { download_id: w3.id })).data;
    const both = [(await status(w1.id)).state, (await status(w3.id)).state];
    check(`with one download at a time: ${w2.id} was ${w2.state}, cancel_download makes it ${wc.state} (nothing left: ${!leftovers(w2.file).length}); ${w3.id} was ${w3.state}, resume_download starts it now (${ws.state}, running next to ${w1.id}: ${both.join(', ')})`, () =>
      assert.ok(w2.state === 'queued' && w3.state === 'queued' && wc.state === 'cancelled' && !leftovers(w2.file).length && ws.state === 'downloading' && both.join() === 'downloading,downloading')
    );
    for (const d of [w1, w3]) await call('cancel_download', { download_id: d.id });
    fs.rmSync(path.join(env.DOWNLOADER_PROFILE, 'settings.json'));
    await agent.client.close();
    agent = null;

    // ===== YouTube's stand-in, over MCP =====
    const yt = await serveYoutube(fixtures);
    // The stand-in sends its 6 s video in three answers within about a second, so a
    // download could be done before a pause or cancel reaches it; the last answer waits 4 s.
    yt.slowLastAnswer(4000);
    try {
      agent = await connect({ DOWNLOADER_DIR: path.join(tmp, 'yt-downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'yt-profile') }, YT_SWITCHES);
      call = agent.call;
      const posts = (since) => yt.requests.filter((r) => /googlevideo/.test(r.host) && r.method === 'POST' && r.at >= since).length;
      let v = (await call('open_page', { url: yt.watchUrl, wait_seconds: 3 })).data.videos[0];
      const y1 = (await call('download_video', { video_id: v.id })).data;
      // The tab leaves the watch page, so only the hidden page's player asks googlevideo.com.
      await call('open_page', { url: 'about:blank', wait_seconds: 0 });
      await until(async () => (await call('download_status', { download_id: y1.id })).data.progress > 0, 'the YouTube download to move', 20000);
      const yp = (await call('pause_download', { download_id: y1.id })).data;
      await sleep(1500);
      const quietFrom = Date.now();
      await sleep(3000);
      const yq = posts(quietFrom);
      check(`YouTube: pause_download makes it ${yp.state}, and its player stops: ${yq} requests to googlevideo.com in 3 s`, () => assert.ok(yp.state === 'paused' && yq === 0));
      await call('resume_download', { download_id: y1.id });
      const yd = (await call('download_status', { download_id: y1.id, wait_seconds: 120 })).data;
      const yplay = yd.state === 'done' ? probe(yd.file) : null;
      const status1 = (await call('download_status')).data.find((d) => d.id === y1.id);
      check(`YouTube: resume_download starts the capture over and says so ("${yd.note}"), ${yd.state}, ${yplay?.duration.toFixed(2)} s`, () =>
        assert.ok(yd.state === 'done' && /started over/.test(yd.note || '') && Math.abs(yplay?.duration - 6) <= 0.5 && status1?.state === 'done', JSON.stringify(yd))
      );
      v = (await call('open_page', { url: yt.watchUrl, wait_seconds: 3 })).data.videos[0];
      const y2 = (await call('download_video', { video_id: v.id })).data;
      await until(async () => (await call('download_status', { download_id: y2.id })).data.progress > 0, 'the second YouTube download to move', 20000);
      const yHad = partial(y2.file);
      const yc = (await call('cancel_download', { download_id: y2.id })).data;
      if (yc?.state !== 'cancelled') console.log(`    cancel_download answered: ${JSON.stringify(yc)}`);
      // The files go once the capture has closed its hidden page (it first puts back the player's quality, up to 2 s).
      const t0 = Date.now();
      await until(() => !leftovers(y2.file).length, 'the cancelled YouTube files to go', 10000).catch(() => {});
      const gone = ((Date.now() - t0) / 1000).toFixed(1);
      check(`YouTube: cancel_download (${(yHad / 1024).toFixed(0)} KB of parts on disk) makes it ${yc.state}; nothing left on disk after ${gone} s (${leftovers(y2.file).length})`, () => assert.ok(yc.state === 'cancelled' && !leftovers(y2.file).length, `${yc?.state ?? yc}; left: ${leftovers(y2.file).join(', ')}`));
    } finally {
      await agent?.client.close().catch(() => {});
      agent = null;
      yt.close();
    }

    // ===== A person, in the window =====
    const wenv = { DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') };
    const start = async () => {
      app = await launch(wenv);
      await app.ui.emulateMedia({ colorScheme: null });
      await app.ui.waitForSelector('#url');
      return app.ui;
    };
    let ui = await start();
    const state = () => ui.evaluate(() => window.api.state());
    const dlOf = async (id) => (await state()).downloads.find((d) => d.id === id);
    const openPage = async () => {
      await ui.fill('#url', page);
      await ui.press('#url', 'Enter');
      const s = await until(async () => {
        const s = await state();
        return s.videos.length === 3 && s.videos.every((v) => v.duration_s) && s;
      }, 'three videos in the panel');
      await ui.evaluate(() => (document.querySelector('#more').open = true));
      return { file: find(s.videos, 'long.mp4'), hls: find(s.videos, 'hls/master.m3u8'), dash: find(s.videos, 'dash/manifest.mpd') };
    };
    const card = (v) => ui.locator(`[data-testid="video-${v.id}"]`);
    const press = (v, ctl) => card(v).locator(`button[data-ctl="${ctl}"]`).first().click();
    const download = async (v) => {
      const before = (await state()).downloads.length;
      await card(v).locator('button.download').click();
      return until(async () => {
        const s = await state();
        return s.downloads.length > before && s.downloads.at(-1);
      }, 'the download to start');
    };
    const shoot = async (name) => {
      for (const theme of ['light', 'dark']) {
        await ui.evaluate((t) => window.api.setSettings({ theme: t }), theme);
        await ui.waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, theme === 'dark');
        await sleep(300);
        // A page screenshot of the panel's box: an element screenshot first waits for the
        // element to hold still over animation frames, which timed out once (30 s) in 5 runs.
        await ui.screenshot({ path: path.join(shots, `${name}-${theme}.png`), clip: await ui.locator('#panel').boundingBox() });
      }
      await ui.evaluate(() => window.api.setSettings({ theme: 'system' }));
    };

    let vs = await openPage();
    const gf = await download(vs.file);
    const gh = await download(vs.hls);
    const gd = await download(vs.dash);
    await until(() => partial(gf.file) > 200000 && (written(gh.file)?.[0] || 0) >= 2 && (written(gd.file)?.[0] || 0) >= 3, 'the three to move');
    for (const v of [vs.file, vs.hls, vs.dash]) await press(v, 'pause');
    await until(async () => (await state()).downloads.filter((d) => d.state === 'paused').length === 3, 'three paused');
    const [wf, wh, wd] = await Promise.all([quiet(FILE, gf.file), quiet(HLS, gh.file), quiet(DASH, gd.file)]);
    const pausedLine = await card(vs.file).locator('.dl').innerText();
    await card(vs.file).scrollIntoViewIfNeeded();
    await shoot('paused');
    check(`window: Pause on the three cards ("${pausedLine.replace(/\s+/g, ' ')}"): in the next 3 s ${wf.requests}/${wh.requests}/${wd.requests} requests, the partial files grew ${wf.bytes}/${wh.bytes}/${wd.bytes} bytes (screenshots paused-{light,dark}.png)`, () =>
      assert.ok([wf, wh, wd].every((q) => q.requests === 0 && q.bytes === 0 && q.have > 0) && /^Paused at \d+ %/.test(pausedLine) && /Resume/.test(pausedLine) && /Cancel/.test(pausedLine))
    );
    // Resume on the cards: the file and the DASH stream.
    const had = fs.statSync(`${gf.file}.part`).size;
    const dashHad = written(gd.file);
    t = Date.now();
    await press(vs.file, 'resume');
    await press(vs.dash, 'resume');
    await card(vs.file).locator('.dl.ok').waitFor({ timeout: 60000 });
    await card(vs.dash).locator('.dl.ok').waitFor({ timeout: 90000 });
    const wfirst = appHits(FILE, t)[0];
    again = refetched(dashNames(cdir), dashHad, DASH, t);
    const [p1, p2] = [playable(gf.file), playable(gd.file)];
    check(`window: Resume finishes them: the file with "Range: ${wfirst?.range}" (had ${had} bytes), DASH with ${again.length} of its parts asked for again; both decode (${p1.duration?.toFixed(2)} s, ${p2.duration?.toFixed(2)} s)`, () =>
      assert.ok(wfirst?.range === `bytes=${had}-` && !again.length && p1.ok && p2.ok, `${p1.why} ${p2.why}`)
    );

    // A restart with the HLS download paused: it shows paused, and resumes from History.
    const hlsHad = written(gh.file);
    await quit(app);
    ui = await start();
    const otherLine = await until(async () => {
      const s = await ui.evaluate(() => (!document.querySelector('#others').hidden ? document.querySelector('#otherlist').innerText : ''));
      return /Paused at/.test(s) && s;
    }, 'the paused download after the restart');
    await ui.click('#open-history');
    const runRow = ui.locator(`[data-testid="run-${gh.id}"]`);
    await runRow.waitFor({ timeout: 10000 });
    const runText = await runRow.innerText();
    t = Date.now();
    await runRow.locator('button[data-ctl="resume"]').click();
    await until(async () => (await dlOf(gh.id))?.state === 'downloading', 'the HLS download to run', 10000);
    const runningText = await runRow.innerText();
    await until(async () => (await dlOf(gh.id))?.state === 'done', 'the HLS download to finish', 90000);
    again = refetched(hlsNames(cdir), hlsHad, HLS, t);
    const p3 = playable(gh.file);
    await ui.click('#hist-back');
    check(`window: after a restart the HLS download shows "${otherLine.replace(/\s+/g, ' ').trim()}", History lists it in progress with Resume ("${runText.replace(/\s+/g, ' ')}"); Resume there runs it ("${runningText.replace(/\s+/g, ' ').slice(0, 40)}…") and it finishes with ${again.length} parts asked for again, ${p3.duration?.toFixed(2)} s`, () =>
      assert.ok(/Resume/.test(runText) && /Pause/.test(runningText) && !again.length && p3.ok, p3.why)
    );

    // Failed with Retry: the connection drops after 300 KB, then the server answers 503 to every try.
    vs = await openPage();
    let tries = 0;
    site.fault = (url, _req, hit) => (hit.dest !== 'video' && url.pathname === FILE ? (tries++ === 0 ? { cut: 300000 } : { status: 503 }) : null);
    const gx = await download(vs.file);
    await card(vs.file).locator('.dl.err').waitFor({ timeout: 30000 });
    const failedLine = await card(vs.file).locator('.dl').innerText();
    const kept = partial(gx.file);
    await shoot('failed');
    site.fault = null;
    t = Date.now();
    await press(vs.file, 'resume');
    await card(vs.file).locator('.dl.ok').waitFor({ timeout: 60000 });
    const retryHit = appHits(FILE, t)[0];
    const p4 = playable(gx.file);
    check(`window: a dropped connection, then 503s: tried ${tries} times, then "${failedLine.replace(/\s+/g, ' ')}" (kept ${kept} bytes; failed-{light,dark}.png); Retry goes on with "Range: ${retryHit?.range}" and the file decodes (${p4.duration?.toFixed(2)} s)`, () =>
      assert.ok(tries === 4 && /^Failed:/.test(failedLine) && /Retry/.test(failedLine) && kept > 0 && retryHit?.range === `bytes=${kept}-` && p4.ok, p4.why)
    );

    // Cancel on the card: nothing stays on disk.
    const gc = await download(vs.hls);
    await until(() => (written(gc.file)?.[0] || 0) >= 1, 'the stream to move');
    await press(vs.hls, 'cancel');
    await card(vs.hls).locator('.dl[data-state="cancelled"]').waitFor({ timeout: 10000 });
    await sleep(800);
    const cancelLine = await card(vs.hls).locator('.dl[data-state="cancelled"]').innerText();
    await card(vs.hls).scrollIntoViewIfNeeded();
    await shoot('cancelled');
    check(`window: Cancel on a running stream: "${cancelLine}"; left on disk: ${leftovers(gc.file).length} (cancelled-{light,dark}.png)`, () => assert.ok(!leftovers(gc.file).length));

    // Waiting downloads: Cancel and Start now on their cards.
    await ui.evaluate(() => window.api.setSettings({ parallel: 1 }));
    const q1 = await download(vs.file);
    const q2 = await download(vs.dash);
    await card(vs.dash).locator('.dl[data-state="queued"]').waitFor({ timeout: 10000 });
    const waitLine = await card(vs.dash).locator('.dl[data-state="queued"]').innerText();
    await press(vs.dash, 'cancel');
    await until(async () => (await dlOf(q2.id))?.state === 'cancelled', 'the waiting download to be cancelled', 10000);
    await sleep(300);
    const q2Left = leftovers(q2.file).length; // before the next download may take the freed name
    const q3 = await download(vs.hls);
    await card(vs.hls).locator('.dl[data-state="queued"]').waitFor({ timeout: 10000 });
    await press(vs.hls, 'resume');
    const ran = await until(async () => {
      const s = await state();
      const a = s.downloads.find((d) => d.id === q1.id)?.state;
      const b = s.downloads.find((d) => d.id === q3.id)?.state;
      return a === 'downloading' && b === 'downloading' && `${a}, ${b}`;
    }, 'both to run', 10000);
    await sleep(800);
    check(`window, one at a time: a waiting card says "${waitLine.replace(/\s+/g, ' ')}"; Cancel leaves nothing (${q2Left}); Start now runs another next to the first (${ran})`, () =>
      assert.ok(/Start now/.test(waitLine) && /Cancel/.test(waitLine) && !q2Left)
    );
    for (const d of [q1, q3]) await ui.evaluate((id) => window.api.controlDownload(id, 'cancel'), d.id);
    check('screenshots: .proof/2.25/{paused,failed,cancelled}-{light,dark}.png', () =>
      assert.ok(['paused', 'failed', 'cancelled'].every((n) => ['light', 'dark'].every((t) => fs.existsSync(path.join(shots, `${n}-${t}.png`)))))
    );
  } finally {
    site.fault = null;
    await agent?.client.close().catch(() => {});
    if (app) await quit(app);
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}
