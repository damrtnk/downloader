// Smoke test of a built app, run by the release workflow on Linux, Windows and
// macOS (and locally). Over MCP the app opens the local test site and downloads
// an MP4, an HLS and a DASH video, which must play. Then the window app opens
// the test site and a screenshot of its window is saved.
//
//   DOWNLOADER_APP=<built app> node test/smoke.mjs [--shot <file.png>]
//
// Without DOWNLOADER_APP it tests the app from the source (Linux and macOS).
// It needs no ffprobe: the bundled ffmpeg (ffmpeg-static) reads and decodes
// the files, so every runner has what it needs after `npm ci`.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { build, serve, DURATION, BUILT_APP } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';
import { launch, windowShot } from './gui.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shotArg = process.argv.indexOf('--shot');
const shot = path.resolve(shotArg > 0 ? process.argv[shotArg + 1] : path.join(root, '.proof', 'smoke', `window-${process.platform}.png`));

// Plays = ffmpeg decodes every frame without an error. Length, size and audio
// come from ffmpeg's description of the file.
function probe(file) {
  const decode = spawnSync(ffmpegPath, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  const info = spawnSync(ffmpegPath, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(info);
  const v = /Stream #.*Video: .*?, (\d{2,5})x(\d{2,5})/.exec(info);
  return {
    plays: decode.status === 0 && decode.stderr.trim() === '',
    errors: decode.stderr.trim().split('\n').slice(0, 3).join(' | '),
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : NaN,
    width: v ? Number(v[1]) : null,
    height: v ? Number(v[2]) : null,
    audio: /Stream #.*Audio:/.test(info),
  };
}

const results = [];
const check = (name, fn) => {
  fn();
  results.push(name);
  console.log(`  ✓ ${name}`);
};
const rm = (dir) => {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch {} // Windows can hold a file of a just-closed app a little longer.
};

async function agentPath(site) {
  const { client, call, tmp } = await connect();
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    check(`MCP answers and lists ${tools.length} tools`, () => assert.ok(tools.includes('open_page') && tools.includes('download_video')));

    const { videos } = (await call('open_page', { url: site.url, wait_seconds: 3 })).data;
    const pick = (test) => videos.find(test);
    check(`open_page finds the test site's videos (${videos.length})`, () => assert.equal(videos.length, 8));

    for (const [label, v, height] of [
      ['MP4', pick((x) => x.kind === 'file'), 360],
      ['HLS', pick((x) => x.url.endsWith('/hls/master.m3u8')), 720],
      ['DASH', pick((x) => x.url.endsWith('/dash/manifest.mpd')), 720],
    ]) {
      assert.ok(v?.can_download, `${label}: not found or not downloadable`);
      const started = await call('download_video', { video_id: v.id });
      assert.ok(!started.isError, `${label}: ${started.data}`);
      const done = await call('download_status', { download_id: started.data.id, wait_seconds: 120 });
      assert.equal(done.data.state, 'done', `${label}: ${JSON.stringify(done.data)}`);
      const p = probe(done.data.file);
      check(`${label} downloaded and plays: ${path.basename(done.data.file)}, ${p.duration.toFixed(1)} s, ${p.width}x${p.height}, audio: ${p.audio}`, () => {
        assert.ok(p.plays, `${label} does not decode: ${p.errors}`);
        assert.ok(Math.abs(p.duration - DURATION) < 0.5, `${label}: ${p.duration} s`);
        assert.equal(p.height, height);
        assert.ok(p.audio, `${label}: no audio`);
      });
    }
  } finally {
    await client.close();
    rm(tmp);
  }
}

async function windowPath(site) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-smoke-'));
  const app = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') });
  try {
    const page = app.ui;
    await page.waitForSelector('#url');
    await page.fill('#url', site.url);
    await page.press('#url', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 30000 });
    await page.waitForTimeout(1500); // let the video play a bit
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    await windowShot(app, site.url, shot);
    check(`the window lists the 8 videos; screenshot: ${path.relative(root, shot)} (${fs.statSync(shot).size} bytes)`, () =>
      assert.ok(fs.statSync(shot).size > 10000)
    );
  } finally {
    // Quit the app the clean way, then make sure it is gone.
    const exited = new Promise((r) => (app.proc.exitCode !== null ? r() : app.proc.once('exit', r)));
    await app.browser
      .newBrowserCDPSession()
      .then((s) => s.send('Browser.close'))
      .catch(() => {});
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    if (app.proc.exitCode === null) app.proc.kill();
    await exited;
    rm(tmp);
  }
}

console.log(`Smoke test on ${process.platform}-${process.arch}: ${BUILT_APP ?? 'the app from the source'}`);
const fixtures = path.join(root, 'test/.fixtures');
build(fixtures);
const site = await serve(fixtures);
try {
  console.log('\nAgent (MCP)');
  await agentPath(site);
  console.log('\nWindow');
  await windowPath(site);
} catch (e) {
  console.error(`  ✗ ${e.message}`);
  process.exit(1);
} finally {
  site.close();
}
console.log(`\nSmoke test: all ${results.length} checks passed.`);
process.exit(0);
