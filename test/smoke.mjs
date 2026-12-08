// Smoke test of a built app, run by the release workflow on Linux, Windows and
// macOS (and locally). Over MCP the app opens the local test site and downloads
// an MP4, an HLS and a DASH video, which must play. Then the window app opens
// the test site and a screenshot of its window is saved. Last, the agent logs
// in, the app restarts, the login still works, and the built app keeps the
// login cookie encrypted on disk (the system's key store: DPAPI, Keychain,
// GNOME keyring, or Chromium's fixed key where there is none, e.g. a CI runner).
//
//   DOWNLOADER_APP=<built app> node test/smoke.mjs [--shot <file.png>]
//
// Without DOWNLOADER_APP it tests the app from the source (Linux and macOS).
// It needs no ffprobe: the bundled ffmpeg (ffmpeg-static) reads and decodes
// the files, so every runner has what it needs after `npm ci`.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { build, serve, DURATION, BUILT_APP } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';
import { launch, windowShot } from './gui.test.mjs';
import { describeCookie } from './login.test.mjs';
import { cli } from './cli.test.mjs';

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

// The first start as an MCP server, by hand: answers initialize, or the test
// prints what the app wrote and how it ended (an agent sees none of it).
async function firstStart() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-smoke-start-'));
  const [command, args] = BUILT_APP ? [BUILT_APP, ['--mcp']] : [path.join(root, 'bin/downloader-mcp'), []];
  const p = spawn(command, args, {
    env: { ...process.env, DOWNLOADER_PROFILE: path.join(tmp, 'profile'), DOWNLOADER_DIR: path.join(tmp, 'downloads'), ELECTRON_ENABLE_LOGGING: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  const exited = new Promise((r) => p.on('exit', (code, sig) => r(`exit ${code ?? sig}`)));
  p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } })}\n`);
  const started = Date.now();
  while (!out.includes('"id":1') && p.exitCode === null && p.signalCode === null && Date.now() - started < 60000) await new Promise((r) => setTimeout(r, 200));
  const answered = out.includes('"id":1');
  const ms = Date.now() - started;
  p.stdin.end();
  const how = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 10000))]);
  if (p.exitCode === null) p.kill();
  rm(tmp);
  if (!answered) {
    console.error(`  stdout: ${out.slice(-3000)}\n  stderr: ${err.slice(-6000)}`);
    throw new Error(`--mcp did not answer initialize (${how} after ${ms} ms)`);
  }
  check(`--mcp answers initialize over stdio in ${(ms / 1000).toFixed(1)} s, then ${how} when stdin closes`, () => {});
}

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

// The command line, as an agent runs it: stdout is a pipe, one JSON line.
// On Windows the app is a GUI program; this checks its output reaches a pipe.
async function commandLine(site) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-smoke-cli-'));
  const env = { DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') };
  const json = (r) => {
    try {
      return r.lines.length === 1 ? JSON.parse(r.lines[0]) : null;
    } catch {
      return null;
    }
  };
  try {
    let r = await cli(['list', site.url, '--json'], { env });
    const listed = json(r);
    check(`list prints one JSON line and exits ${r.code}: ${listed?.videos?.length} videos`, () =>
      assert.ok(r.code === 0 && listed?.ok && listed.videos.length === 8, `exit ${r.code}, stdout: ${r.out.slice(0, 300)} stderr: ${r.err.slice(0, 300)}`)
    );
    r = await cli(['get', site.url, '--json', `--dir=${path.join(tmp, 'clips')}`], { env });
    const got = json(r);
    if (!got?.ok) {
      // Once more with every log on, to see where it stopped.
      const again = await cli(['get', site.url, '--json', `--dir=${path.join(tmp, 'clips2')}`], { env: { ...env, DOWNLOADER_DEBUG: '1', ELECTRON_ENABLE_LOGGING: '1' } });
      console.error(`  get failed after ${r.ms} ms; again with logs: exit ${again.code} after ${again.ms} ms\n  stdout: ${again.out.slice(-2000)}\n  stderr: ${again.err.slice(-8000)}`);
    }
    check(`get downloads the main video and exits ${r.code}: ${got?.file && path.basename(got.file)} (${got?.size_mb} MB)`, () => {
      assert.ok(r.code === 0 && got?.ok && fs.existsSync(got.file), `exit ${r.code}, stdout: ${r.out.slice(0, 300)} stderr: ${r.err.slice(0, 300)}`);
      assert.ok(probe(got.file).plays);
    });
    r = await cli(['get', '--json'], { env });
    check(`get with no address exits ${r.code}`, () => assert.equal(r.code, 2));
    // Why the docs write --dir=<folder>: a separate word after the address.
    r = await cli(['get', site.url, '--json', '--dir', path.join(tmp, 'apart')], { env });
    console.log(`  - get <page-url> --dir <folder> (value apart): exit ${r.code}${r.code === 0 ? '' : `, stdout ${JSON.stringify(r.out.slice(0, 80))}`}`);
  } finally {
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
    // Settings, "Use from an agent" fills in this copy's command.
    const setup = await page.evaluate(() => window.api.agentSetup());
    console.log(`  - the Settings card's command: ${setup?.command}`);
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

async function loginPath(site) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-smoke-login-'));
  const env = { DOWNLOADER_PROFILE: path.join(tmp, 'profile') };
  const privatePage = `${site.url}private/`;
  let agent;
  try {
    agent = await connect(env);
    await agent.call('show_window', { url: `${site.url}login` });
    await new Promise((r) => setTimeout(r, 1500));
    await agent.call('window_status', { close: true });
    let r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`after a login the members video is found (${r.data.videos.length})`, () => assert.equal(r.data.videos.length, 1));
    await agent.client.close();
    rm(agent.tmp);
    agent = await connect(env);
    r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`after a restart the login is remembered (${r.data.videos.length})`, () => assert.equal(r.data.videos.length, 1));
    await agent.client.close();
    rm(agent.tmp);
    agent = null;
    await new Promise((r) => setTimeout(r, 1000));
    const { how, encrypted, files } = describeCookie(env.DOWNLOADER_PROFILE, site.loginCookie);
    if (BUILT_APP) check(`the cookie database (${files}) holds the login encrypted: ${how}`, () => assert.ok(encrypted, how));
    else console.log(`  - skip: cookie encryption is a fuse of the built app (found: ${how})`);
  } finally {
    await agent?.client.close();
    if (agent) rm(agent.tmp);
    rm(tmp);
  }
}

// A step that hangs (e.g. a Keychain prompt on macOS) fails after a few
// minutes, with a screenshot of the whole screen on macOS, next to --shot.
async function bounded(name, minutes, fn) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (process.platform === 'darwin') {
        const screen = path.join(path.dirname(shot), 'screen-macos.png');
        fs.mkdirSync(path.dirname(screen), { recursive: true });
        spawnSync('screencapture', ['-x', screen]);
        console.error(`  screenshot of the screen: ${path.relative(root, screen)}`);
      }
      reject(new Error(`${name}: no answer after ${minutes} min`));
    }, minutes * 60 * 1000);
  });
  try {
    await Promise.race([fn(), limit]);
  } finally {
    clearTimeout(timer);
  }
}

console.log(`Smoke test on ${process.platform}-${process.arch}: ${BUILT_APP ?? 'the app from the source'}`);
const fixtures = path.join(root, 'test/.fixtures');
build(fixtures);
const site = await serve(fixtures);
try {
  console.log('\nAgent (MCP)');
  await firstStart();
  await agentPath(site);
  console.log('\nCommand line');
  await commandLine(site);
  console.log('\nWindow');
  await windowPath(site);
  console.log('\nLogin, kept encrypted');
  await bounded('the login', 5, () => loginPath(site));
} catch (e) {
  console.error(`  ✗ ${e.message}`);
  process.exit(1);
} finally {
  site.close();
}
console.log(`\nSmoke test: all ${results.length} checks passed.`);
process.exit(0);
