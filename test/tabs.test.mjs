// Tabs and several downloads at once, the way a person uses them: two tabs
// with two different pages, each listing its own videos; a download started in
// each tab, both running at the same time; a tab closed while its download
// runs; the shortcuts; a link that opens a new tab. The test site sends video
// slowly (RATE per connection), so the downloads last several seconds and are
// sampled while they run.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { build, serve, DURATION } from './fixtures.mjs';
import { launch, pageSession, waitForPage, windowShot } from './gui.test.mjs';
import { probe } from './mcp.test.mjs';
import { quit } from './nav.test.mjs';
import { processTree } from './safety.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof/2.10');

const RATE = 128 * 1024; // bytes per second, per connection
const STREAM_SECONDS = 12;

// Tab two's stream: one quality, 24 parts of half a second, so its progress
// moves part by part while it downloads.
function buildStream(dir) {
  if (fs.existsSync(path.join(dir, 'ready'))) return;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=25:duration=${STREAM_SECONDS}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${STREAM_SECONDS}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-force_key_frames', 'expr:gte(t,n_forced*0.5)', '-c:a', 'aac', '-b:a', '96k',
    '-f', 'hls', '-hls_time', '0.5', '-hls_playlist_type', 'vod', '-hls_segment_filename', path.join(dir, 'p_%d.ts'), path.join(dir, '360.m3u8')], { stdio: 'inherit' });
  fs.writeFileSync(path.join(dir, 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360\n360.m3u8\n');
  fs.writeFileSync(path.join(dir, 'ready'), '');
}

const ONE = 'Tab one: a video file';
const TWO = 'Tab two: a video stream';
const pages = {
  'one.html': `<!DOCTYPE html><title>${ONE}</title><body style="font-family:sans-serif;margin:40px;background:#eef4ff"><h1>${ONE}</h1>` +
    `<video src="../sample.mp4" width="480" muted autoplay controls></video></body>`,
  'two.html': `<!DOCTYPE html><title>${TWO}</title><body style="font-family:sans-serif;margin:40px;background:#fff6e8"><h1>${TWO}</h1>` +
    `<p>The page loads an HLS stream, like a player would.</p><script>fetch('stream/master.m3u8').then((r) => r.text());</script></body>`,
  // A pop-up that opens by itself is refused; a link the person clicks opens a new tab.
  'links.html': `<!DOCTYPE html><title>Links</title><body style="font-family:sans-serif;margin:40px"><h1>Links</h1>` +
    `<p><a id="link" href="new.html" target="_blank" style="font-size:24px">Open in a new tab</a></p>` +
    `<script>window.popupResult = String(window.open('one.html?popup'));</script></body>`,
  'new.html': `<!DOCTYPE html><title>pending</title><body style="font-family:sans-serif;margin:40px"><h1>Opened from a link</h1>` +
    `<script>document.title = 'Opened from a link, Node.js: ' + typeof require + '/' + typeof process;</script></body>`,
};

// The file decodes from start to end without an error (ffmpeg), and ffprobe reads it.
function playable(file) {
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  return { ...probe(file), errors: `${r.status === 0 ? '' : `exit ${r.status} `}${r.stderr.trim()}` };
}

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  fs.mkdirSync(path.join(fixtures, 'tabs'), { recursive: true });
  for (const [name, html] of Object.entries(pages)) fs.writeFileSync(path.join(fixtures, 'tabs', name), html);
  buildStream(path.join(fixtures, 'tabs/stream'));
  const site = await serve(fixtures, { slow: RATE });
  const url = (name) => `${site.url}tabs/${name}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-tabs-'));
  const app = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') });
  fs.mkdirSync(shots, { recursive: true });
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  try {
    const ui = app.ui;
    await ui.waitForSelector('#url');
    const until = (fn, arg, timeout = 20000) => ui.waitForFunction(fn, arg, { timeout });
    const state = () => ui.evaluate(() => window.api.state());
    const strip = () =>
      ui.evaluate(() => ({
        tabs: [...document.querySelectorAll('.tab')].map((t) => ({ id: Number(t.dataset.id), title: t.querySelector('.title').textContent, active: t.classList.contains('active') })),
        url: document.querySelector('#url').value,
        focus: document.activeElement?.id || null,
        items: [...document.querySelectorAll('.item')].map((i) => i.querySelector('.meta').textContent),
      }));
    const panelShows = (kind) => until((k) => [...document.querySelectorAll('.item .meta')].length === 1 && document.querySelector('.item .meta').textContent.startsWith(k), kind);
    const open = async (u) => {
      await ui.fill('#url', u);
      await ui.press('#url', 'Enter');
      await waitForPage(app.port, (x) => x === u);
    };

    let s = await strip();
    check(`the window starts with one tab (${JSON.stringify(s.tabs.map((t) => t.title))})`, () => assert.ok(s.tabs.length === 1 && s.tabs[0].active, JSON.stringify(s)));

    // A tab with no page yet shows the start page; its button leads to the agent card.
    const start = () => ui.evaluate(() => ({ shown: !document.querySelector('#start').hidden, text: document.querySelector('#start h1').textContent }));
    await until(() => !document.querySelector('#start').hidden);
    await ui.click('#start-agent');
    await until(() => !document.querySelector('#settings').hidden);
    const card = await ui.evaluate(() => document.querySelector('#card-agent').getBoundingClientRect().top < innerHeight - 100);
    await ui.click('#settings-back');
    check('an empty tab shows the start page; "Use it from your AI agent" opens the agent card in Settings', () => assert.ok(card));

    // Tab one: a page with a video file.
    await open(url('one.html'));
    await panelShows('File');
    const covered = await start();
    check('the start page is gone once a page opens', () => assert.ok(!covered.shown, JSON.stringify(covered)));
    await until((t) => document.querySelector('.tab.active .title')?.textContent === t, ONE);
    s = await strip();
    check(`tab one shows its page and its own video: "${s.items.join('", "')}"`, () => assert.ok(s.items.length === 1 && s.tabs[0].title === ONE, JSON.stringify(s)));

    // Ctrl+T, with the focus in the window's bar: a new empty tab, the address bar ready to type.
    await ui.click('#panel');
    await ui.keyboard.press('Control+t');
    await until(() => document.querySelectorAll('.tab').length === 2 && document.activeElement?.id === 'url');
    s = await strip();
    const blank = await ui.locator('#list').innerText();
    check(`Ctrl+T opens a second tab in front: empty address bar with the focus, panel "${blank}"`, () =>
      assert.ok(s.tabs[1].active && !s.tabs[0].active && s.url === '' && s.focus === 'url' && s.items.length === 0, JSON.stringify(s))
    );
    const fresh = await start();
    check(`the new tab shows the start page ("${fresh.text}")`, () => assert.ok(fresh.shown));
    await ui.screenshot({ path: path.join(shots, 'new-tab.png') });

    // Tab two: another page, with an HLS stream.
    await open(url('two.html'));
    await panelShows('Stream (HLS)');
    await until((t) => document.querySelector('.tab.active .title')?.textContent === t, TWO);
    s = await strip();
    check(`tab two lists only its own video: "${s.items.join('", "')}"`, () => assert.ok(s.items.length === 1 && s.tabs[1].title === TWO, JSON.stringify(s)));
    await windowShot(app, url('two.html'), path.join(shots, 'tab-two.png'));

    // Switching tabs switches the page, the address bar and the panel.
    await ui.locator('.tab', { hasText: ONE }).locator('.title').click();
    await panelShows('File');
    s = await strip();
    check(`a click on tab one brings back its page (${s.url}) and its video in the panel`, () => assert.ok(s.tabs[0].active && s.url === url('one.html'), JSON.stringify(s)));
    await windowShot(app, url('one.html'), path.join(shots, 'tab-one.png'));

    await ui.click('#panel');
    await ui.keyboard.press('Control+Tab');
    await panelShows('Stream (HLS)');
    s = await strip();
    check(`Ctrl+Tab switches to tab two (${s.url}), the panel too`, () => assert.ok(s.tabs[1].active && s.url === url('two.html'), JSON.stringify(s)));
    await ui.keyboard.press('Control+Shift+Tab');
    await panelShows('File');
    s = await strip();
    check('Ctrl+Shift+Tab switches back to tab one', () => assert.ok(s.tabs[0].active && s.url === url('one.html'), JSON.stringify(s)));

    // A download in each tab, at the same time. The site sends at RATE per
    // connection: the file (1.4 MB) takes about 11 s, the stream (24 parts of
    // about 130 KB, several fetched at once) about 6 s.
    const t0 = Date.now();
    await ui.click('.item button.download');
    await until(() => /Downloading/.test(document.querySelector('.item .dl')?.textContent || ''));
    await ui.locator('.tab', { hasText: TWO }).locator('.title').click();
    await panelShows('Stream (HLS)');
    await ui.click('.item button.download');
    await until(() => document.querySelectorAll('.item .dl').length === 1);
    const [fileDl, streamDl] = (await state()).downloads;
    const samples = [];
    const sample = async () => {
      const d = (await state()).downloads;
      const f = d.find((x) => x.id === fileDl.id);
      const st = d.find((x) => x.id === streamDl.id);
      const x = { t: (Date.now() - t0) / 1000, f: { state: f.state, mb: f.size_mb, p: f.progress }, s: { state: st.state, mb: st.size_mb, p: st.progress } };
      samples.push(x);
      return x;
    };
    const running = (y) => y.state === 'downloading';
    const fmt = (x) => `${x.t.toFixed(1)} s: file ${x.f.mb} MB${running(x.f) ? '' : ' ' + x.f.state}, stream ${x.s.mb} MB${running(x.s) ? '' : ' ' + x.s.state}`;
    // Bytes grow from one sample to the next (sizes are rounded to 0.1 MB, so
    // the file's exact progress counts too).
    const grew = (a, b) => b.mb > a.mb || (b.p > a.p && b.state === a.state);
    const pause = () => new Promise((r) => setTimeout(r, 400));

    // Sample both until each has grown at least three times while the other was still running.
    let fileSteps = 0;
    let streamSteps = 0;
    let midShot = false;
    let prev = await sample();
    for (const end = Date.now() + 30000; Date.now() < end && (fileSteps < 3 || streamSteps < 3); ) {
      await pause();
      const x = await sample();
      const both = running(prev.f) && running(prev.s) && running(x.f) && running(x.s);
      if (both && grew(prev.f, x.f)) fileSteps++;
      if (both && grew(prev.s, x.s)) streamSteps++;
      if (!midShot && both && x.f.mb > 0 && x.s.mb > 0 && fileSteps && streamSteps) {
        await until(() => !document.querySelector('#others').hidden && /Downloading… [1-9]/.test(document.querySelector('.other .dl')?.textContent || ''));
        await windowShot(app, url('two.html'), path.join(shots, 'both-downloading.png'));
        midShot = true;
      }
      prev = x;
    }
    const overlap = samples.filter((x) => running(x.f) && running(x.s) && x.f.mb > 0 && x.s.mb > 0);
    console.log(`    sampled every 0.4 s: ${samples.map(fmt).join(' | ')}`);
    check(`both downloads run at the same time: ${overlap.length} samples with both running and both above 0 MB (first ${overlap[0] && fmt(overlap[0])}; last ${overlap.at(-1) && fmt(overlap.at(-1))})`, () =>
      assert.ok(overlap.length >= 2, samples.map(fmt).join(' | '))
    );
    check(`each grows while the other runs: the file grew in ${fileSteps} sample steps, the stream in ${streamSteps}, both still unfinished`, () =>
      assert.ok(fileSteps >= 3 && streamSteps >= 3 && midShot, samples.map(fmt).join(' | '))
    );
    const two = await ui.evaluate(() => ({ item: document.querySelector('.item .dl').textContent, other: document.querySelector('.other').innerText }));
    check(`tab two shows its own progress ("${two.item}") and tab one's under "Other downloads" ("${two.other.replace(/\n/g, ' ')}")`, () =>
      assert.ok(/Downloading/.test(two.item) && /Downloading/.test(two.other), JSON.stringify(two))
    );

    // Close tab two (its × in the strip) while its stream is still downloading:
    // the stream keeps growing and finishes.
    const atClose2 = await sample();
    await ui.locator('.tab', { hasText: TWO }).locator('.close').click();
    await until(() => document.querySelectorAll('.tab').length === 1);
    s = await strip();
    check(`× closes tab two while its stream runs (${fmt(atClose2)}); tab one is in front again`, () =>
      assert.ok(running(atClose2.s) && s.tabs.length === 1 && s.tabs[0].title === ONE && s.tabs[0].active, JSON.stringify({ atClose2, s }))
    );
    await until((id) => [...document.querySelectorAll('.other')].some((o) => o.dataset.testid === `download-${id}`), streamDl.id);
    let after2 = null;
    for (const end = Date.now() + 30000; Date.now() < end && !after2; ) {
      await pause();
      const x = await sample();
      if (running(x.s) && x.s.mb > atClose2.s.mb + 0.1 && running(x.f)) after2 = x;
    }
    if (after2) await windowShot(app, url('one.html'), path.join(shots, 'tab-closed-download-goes-on.png'));
    check(`the closed tab's stream keeps going, listed under "Other downloads": ${atClose2.s.mb} MB at the close, ${after2?.s.mb} MB at ${after2?.t.toFixed(1)} s, still running`, () =>
      assert.ok(after2, samples.slice(-10).map(fmt).join(' | '))
    );

    // Close tab one too, the last tab, while its file is still downloading: an
    // empty tab is left, and the file keeps growing and finishes.
    const atClose1 = await sample();
    await ui.locator('.tab', { hasText: ONE }).locator('.close').click();
    await until(() => document.querySelectorAll('.tab').length === 1 && document.querySelector('.tab .title').textContent === 'New tab');
    let after1 = null;
    for (const end = Date.now() + 30000; Date.now() < end && !after1; ) {
      await pause();
      const x = await sample();
      if (running(x.f) && x.f.mb > atClose1.f.mb + 0.1) after1 = x;
    }
    await until(() => document.querySelectorAll('.other').length === 2);
    await ui.screenshot({ path: path.join(shots, 'all-tabs-closed-downloads-go-on.png') });
    check(`× on tab one, the last tab, while its file runs (${fmt(atClose1)}): an empty tab is left and the file keeps going (${after1 && fmt(after1)})`, () =>
      assert.ok(running(atClose1.f) && after1, samples.slice(-10).map(fmt).join(' | '))
    );

    let done;
    for (const end = Date.now() + 120000; Date.now() < end; ) {
      done = (await state()).downloads;
      if (done.every((d) => d.state !== 'downloading')) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const at = ((Date.now() - t0) / 1000).toFixed(1);
    check(`both downloads finish after their tabs closed (${done.map((d) => `${d.id} ${d.state}, ${d.size_mb} MB`).join('; ')}; ${at} s after the first click)`, () =>
      assert.ok(done.every((d) => d.state === 'done'), JSON.stringify(done))
    );
    await until(() => document.querySelectorAll('.other .dl.ok').length === 2);
    await ui.screenshot({ path: path.join(shots, 'both-saved.png') });
    for (const [d, seconds] of [[fileDl, DURATION], [streamDl, STREAM_SECONDS]]) {
      const file = done.find((x) => x.id === d.id).file;
      const p = playable(file);
      check(`${d.id === fileDl.id ? "tab one's file" : "tab two's stream"} plays: ${path.basename(file)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio ${p.audio}, ffmpeg decodes it with no error`, () =>
        assert.ok(Math.abs(p.duration - seconds) < 0.5 && p.video && p.audio && p.errors === '', JSON.stringify(p))
      );
    }

    // Tab one's page again, for the shortcuts below.
    await open(url('one.html'));
    await until((t) => document.querySelector('.tab.active .title')?.textContent === t, ONE);

    // Ctrl+W closes the tab in front; the last tab leaves an empty one.
    await ui.click('#panel');
    await ui.keyboard.press('Control+t');
    await until(() => document.querySelectorAll('.tab').length === 2);
    await ui.click('#panel');
    await ui.keyboard.press('Control+w');
    await until(() => document.querySelectorAll('.tab').length === 1);
    s = await strip();
    check(`Ctrl+W closes the tab in front: tab one is left ("${s.tabs[0].title}")`, () => assert.ok(s.tabs[0].title === ONE && s.tabs[0].active, JSON.stringify(s)));
    await ui.click('#panel');
    await ui.keyboard.press('Control+w');
    await until(() => document.querySelectorAll('.tab').length === 1 && document.querySelector('.tab .title').textContent === 'New tab' && document.activeElement?.id === 'url');
    s = await strip();
    const downloadsKept = (await state()).downloads.length;
    check(`Ctrl+W on the last tab leaves one empty tab, ready to type (${downloadsKept} finished downloads still listed)`, () =>
      assert.ok(s.tabs.length === 1 && s.url === '' && downloadsKept === 2, JSON.stringify(s))
    );
    await ui.screenshot({ path: path.join(shots, 'last-tab-closed.png') });

    // Links that open a new window: a pop-up by script is refused, a clicked link opens a new tab.
    await open(url('links.html'));
    const links = await pageSession(app.port, url('links.html'));
    const popup = await links.waitFor(`document.readyState === 'complete' && window.popupResult`);
    await new Promise((r) => setTimeout(r, 1000));
    s = await strip();
    check(`a page that opens a pop-up by itself gets none (window.open returned ${popup}; ${s.tabs.length} tab)`, () => assert.ok(s.tabs.length === 1 && popup === 'null', JSON.stringify(s)));
    const box = await links.evaluate(`(() => { const r = document.querySelector('#link').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await links.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    links.close();
    await until(() => document.querySelectorAll('.tab').length === 2);
    await waitForPage(app.port, (x) => x === url('new.html'));
    await until(() => /^Opened from a link/.test(document.querySelector('.tab.active .title')?.textContent || ''));
    s = await strip();
    const opened = s.tabs.find((t) => t.active);
    check(`a click on a link with target=_blank opens it in a new tab in front: "${opened.title}"`, () =>
      assert.ok(s.tabs.length === 2 && s.tabs[1].active && s.url === url('new.html') && opened.title.endsWith('undefined/undefined'), JSON.stringify(s))
    );
    await windowShot(app, url('new.html'), path.join(shots, 'link-new-tab.png'));

    // Every page process, the new tab's included, runs in Chromium's sandbox.
    if (process.platform === 'linux') {
      const read = (pid, f) => {
        try {
          return fs.readFileSync(`/proc/${pid}/${f}`, 'utf8');
        } catch {
          return '';
        }
      };
      const cmds = [...processTree(app.proc.pid)].map((pid) => ({ pid, cmd: read(pid, 'cmdline').replaceAll('\0', ' ') }));
      const renderers = cmds.filter((c) => / --type=renderer( |$)/.test(c.cmd));
      const sandboxed = renderers.filter((c) => /^Seccomp:\s+2$/m.test(read(c.pid, 'status')));
      const noSandbox = cmds.filter((c) => / --no-sandbox( |$)/.test(c.cmd));
      check(`with several tabs the sandbox stays on: ${sandboxed.length} of ${renderers.length} page processes under seccomp, ${noSandbox.length} with --no-sandbox`, () =>
        assert.ok(renderers.length >= 2 && sandboxed.length === renderers.length && noSandbox.length === 0)
      );
    }
    const names = ['new-tab', 'tab-two', 'tab-one', 'both-downloading', 'tab-closed-download-goes-on', 'all-tabs-closed-downloads-go-on', 'both-saved', 'last-tab-closed', 'link-new-tab'];
    check(`screenshots saved: .proof/2.10/${names.join('.png, ')}.png`, () => assert.ok(names.every((n) => fs.existsSync(path.join(shots, `${n}.png`)))));
  } finally {
    await quit(app);
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Tabs test: ${r.length} checks passed`),
    (e) => {
      console.error('Tabs test FAILED:', e.message);
      process.exit(1);
    }
  );
}
