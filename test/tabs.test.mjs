// Tabs and several downloads at once, the way a person uses them: two tabs
// with two different pages, each listing its own videos; a download started in
// each tab, both running at the same time; a tab closed while its download
// runs; the shortcuts; a link that opens a new tab. The test site sends video
// files slowly (about 320 KB/s), so downloads last a few seconds.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

const ONE = 'Tab one: a video file';
const TWO = 'Tab two: a video stream';
const pages = {
  'one.html': `<!DOCTYPE html><title>${ONE}</title><body style="font-family:sans-serif;margin:40px;background:#eef4ff"><h1>${ONE}</h1>` +
    `<video src="../sample.mp4" width="480" muted autoplay controls></video></body>`,
  'two.html': `<!DOCTYPE html><title>${TWO}</title><body style="font-family:sans-serif;margin:40px;background:#fff6e8"><h1>${TWO}</h1>` +
    `<p>The page loads an HLS stream, like a player would.</p><script>fetch('../hls/master.m3u8').then((r) => r.text());</script></body>`,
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
  const site = await serve(fixtures, { slow: true });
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

    // Tab one: a page with a video file.
    await open(url('one.html'));
    await panelShows('File');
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

    // A download in each tab, at the same time.
    await ui.click('.item button');
    await until(() => /Downloading/.test(document.querySelector('.item .dl')?.textContent || ''));
    await ui.locator('.tab', { hasText: TWO }).locator('.title').click();
    await panelShows('Stream (HLS)');
    await ui.click('.item button');
    let both = null;
    const seen = [];
    for (const end = Date.now() + 20000; Date.now() < end && !both; ) {
      const d = (await state()).downloads;
      seen.push(d.map((x) => `${x.id} ${x.state} ${Math.round(x.progress * 100)}%`).join(', '));
      // Both running, and the file midway. (A stream's progress moves a part at a
      // time; this stream's three parts arrive together at its end.)
      if (d.length === 2 && d.every((x) => x.state === 'downloading') && d[0].progress > 0) both = d;
      else await new Promise((r) => setTimeout(r, 100));
    }
    check(`both downloads run at the same time (${both?.map((d) => `${d.id} ${Math.round(d.progress * 100)} %, ${d.size_mb} MB`).join('; ')})`, () =>
      assert.ok(both, seen.join(' | '))
    );
    await until(() => !document.querySelector('#others').hidden && /Downloading… [1-9]/.test(document.querySelector('.other .dl')?.textContent || '') && /Downloading/.test(document.querySelector('.item .dl')?.textContent || ''));
    const two = await ui.evaluate(() => ({ item: document.querySelector('.item .dl').textContent, other: document.querySelector('.other').innerText }));
    check(`tab two shows its own progress ("${two.item}") and tab one's under "Other downloads" ("${two.other.replace(/\n/g, ' ')}")`, () => assert.ok(true));
    await windowShot(app, url('two.html'), path.join(shots, 'both-downloading.png'));

    // Close tab two (its × in the strip) while its stream is still downloading.
    const [fileDl, streamDl] = both;
    const before = (await state()).downloads.find((d) => d.id === streamDl.id);
    await ui.locator('.tab', { hasText: TWO }).locator('.close').click();
    await until(() => document.querySelectorAll('.tab').length === 1);
    s = await strip();
    const after = (await state()).downloads.find((d) => d.id === streamDl.id);
    check(`× closes tab two while its download runs (${Math.round(before.progress * 100)} % then); tab one is in front again`, () =>
      assert.ok(before.state === 'downloading' && s.tabs.length === 1 && s.tabs[0].title === ONE && s.tabs[0].active, JSON.stringify({ before, s }))
    );
    await until((id) => [...document.querySelectorAll('.other')].some((o) => o.dataset.testid === `download-${id}`), streamDl.id);
    await windowShot(app, url('one.html'), path.join(shots, 'tab-closed-download-goes-on.png'));
    check(`the closed tab's download goes on, listed under "Other downloads" (${after.state}, ${Math.round(after.progress * 100)} %)`, () =>
      assert.ok(['downloading', 'done'].includes(after.state), JSON.stringify(after))
    );

    const deadline = Date.now() + 120000;
    let done;
    while (Date.now() < deadline) {
      done = (await state()).downloads;
      if (done.every((d) => d.state !== 'downloading')) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    check(`both downloads finish (${done.map((d) => `${d.id} ${d.state}`).join(', ')})`, () => assert.ok(done.every((d) => d.state === 'done'), JSON.stringify(done)));
    await until(() => document.querySelectorAll('.dl.ok').length === 2);
    await windowShot(app, url('one.html'), path.join(shots, 'both-saved.png'));
    for (const d of [fileDl, streamDl]) {
      const file = done.find((x) => x.id === d.id).file;
      const p = playable(file);
      check(`${d.id === fileDl.id ? "tab one's file" : "tab two's stream"} plays: ${path.basename(file)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio ${p.audio}, ffmpeg decodes it with no error`, () =>
        assert.ok(Math.abs(p.duration - DURATION) < 0.5 && p.video && p.audio && p.errors === '', JSON.stringify(p))
      );
    }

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
    const names = ['new-tab', 'tab-two', 'tab-one', 'both-downloading', 'tab-closed-download-goes-on', 'both-saved', 'last-tab-closed', 'link-new-tab'];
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
