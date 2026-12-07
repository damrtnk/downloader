// 2.20: Settings and appearance. The rule for the default quality (no app);
// then the window: each setting changed in the Settings view does what it
// says (folder, default quality, downloads at once, notification, ad blocking
// for new sites, dark and light), and all stay after a restart; then the agent
// over MCP, on the same settings file, saves to the same folder at the same
// default quality, and follows a change the window makes while both run.
//
// The folder picker is the system's own dialog, which a test cannot click: the
// folder goes in through window.api.setSettings({ folder }), the same
// settings.set() the dialog's answer goes to (main.js, settings-pick-folder).
// The notification is checked by the "[notify]" line the app writes to stderr
// right after Notification.show(), whatever the desktop does with it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve } from './fixtures.mjs';
import { connect, probe } from './mcp.test.mjs';
import { chromium } from 'playwright';
import { launch, pageSession, windowShot } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { pickDefault, clean, DEFAULTS } from '../src/settings.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.20');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  // --- The default quality, no app ---
  const q = (...labels) => labels.map((label) => ({ label }));
  const cases = [
    [q('720p', '360p'), '1080p', '720p'],
    [q('1080p', '720p', '360p'), '1080p', '1080p'],
    [q('720p', '360p'), '480p', '360p'],
    [q('2160p', '1440p'), '1080p', '1440p'],
    [q('1080p', '720p'), '480p', '720p'],
    [q('2160p', '1080p', 'audio only'), 'highest', '2160p'],
    [q('720p', '360p', 'audio only'), '480p', '360p'],
    [q('as played'), '720p', 'as played'],
    [q('1200 kbps', '600 kbps'), '720p', '1200 kbps'],
  ];
  const picks = cases.map(([qs, setting]) => pickDefault(qs, setting).label);
  check(`default quality: that one, else the nearest lower, else the lowest; "highest" the best (${cases.map(([qs, s], i) => `${qs.map((x) => x.label).join('/')} @${s} → ${picks[i]}`).join('; ')})`, () =>
    assert.deepEqual(picks, cases.map((c) => c[2]))
  );
  const bad = clean({ theme: 'pink', quality: '4k', parallel: 99, folder: 'relative/dir', notify: 'yes', extra: 1 });
  check(`a broken settings file falls back to the defaults (${JSON.stringify(bad)})`, () => assert.deepEqual(bad, DEFAULTS));

  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  fs.mkdirSync(shots, { recursive: true });
  // Slow parts, so a download runs long enough to see the next one wait.
  const site = await serve(fixtures, { slow: 600 * 1024 });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-settings-'));
  const settingsFile = path.join(tmp, 'shared', 'settings.json');
  const folder = path.join(tmp, 'Chosen folder');
  // DOWNLOADER_DIR stays unset, so the folder from Settings is used.
  const env = { DOWNLOADER_DIR: '', DOWNLOADER_SETTINGS: settingsFile, DOWNLOADER_PROFILE: path.join(tmp, 'window-profile') };
  let win = null;
  let agent = null;

  const open = async () => {
    win = await launch(env, undefined, { log: true });
    // Playwright puts its own light scheme on the pages it attaches to; the app's own must show.
    await win.ui.emulateMedia({ colorScheme: null });
    await win.ui.waitForSelector('#url');
  };
  const st = () => win.ui.evaluate(() => window.api.state());
  const saved = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const dark = () => win.ui.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
  // Playwright, while connected, also puts its light scheme on the page view
  // (which it does not even list), so the page is asked with it disconnected.
  const pageDark = async () => {
    await win.browser.close();
    const s = await pageSession(win.port, site.url);
    let darkPage;
    try {
      darkPage = await s.evaluate("matchMedia('(prefers-color-scheme: dark)').matches");
    } finally {
      s.close();
    }
    win.browser = await chromium.connectOverCDP(`http://127.0.0.1:${win.port}`);
    win.ui = win.browser.contexts().flatMap((c) => c.pages()).find((x) => x.url().startsWith('file:') && x.url().endsWith('/ui/index.html'));
    await win.ui.emulateMedia({ colorScheme: null });
    return darkPage;
  };
  const shot = async (name) => windowShot(win, site.url, path.join(shots, name));
  const openSettings = async () => {
    if ((await win.ui.getAttribute('#open-settings', 'aria-pressed')) !== 'true') await win.ui.click('#open-settings');
    await win.ui.waitForSelector('#settings:not([hidden])');
  };
  const back = async () => {
    await win.ui.click('#settings-back');
    await win.ui.waitForSelector('#videos:not([hidden])');
  };
  const shown = () =>
    win.ui.evaluate(() => ({
      theme: document.querySelector('#theme [aria-checked="true"]')?.dataset.theme,
      folder: document.querySelector('#folder').textContent,
      quality: document.querySelector('input[name="quality"]:checked')?.value,
      parallel: document.querySelector('#parallel').value,
      notify: document.querySelector('#notify').checked,
      adblock: document.querySelector('#adblock').checked,
      history: document.querySelector('#history').checked,
    }));

  try {
    // --- The window ---
    await open();
    await openSettings();
    const first = await shown();
    check(`Settings opens from the gear in the panel's bottom bar, with the defaults: ${JSON.stringify(first)}`, () =>
      assert.ok(first.theme === 'system' && first.quality === '1080p' && first.parallel === '3' && first.notify && first.adblock && first.history && first.folder.length > 1)
    );

    // Folder (the picker's answer goes through the same settings.set).
    await win.ui.evaluate((f) => window.api.setSettings({ folder: f }), folder);
    await win.ui.waitForFunction((f) => document.querySelector('#folder').textContent === f, folder);
    // The rest by clicking, like a person.
    await win.ui.click('input[name="quality"][value="480p"]');
    await win.ui.selectOption('#parallel', '1');
    await win.ui.click('#theme [data-theme="dark"]');
    await win.ui.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    const afterClicks = saved();
    check(`the folder, 480p, "1 at once" and Dark are saved to the shared file (${JSON.stringify(afterClicks)})`, () =>
      assert.ok(afterClicks.folder === folder && afterClicks.quality === '480p' && afterClicks.parallel === 1 && afterClicks.theme === 'dark')
    );
    await back();

    // A page with an HLS and a DASH stream, both 720p and 360p.
    await win.ui.fill('#url', site.url);
    await win.ui.press('#url', 'Enter');
    await win.ui.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    await win.ui.click('#more summary');
    // Locators made fresh each time: pageDark() reconnects Playwright.
    const hls = () => win.ui.locator('.item', { hasText: 'Stream (HLS) · 2 qualities' });
    const dash = () => win.ui.locator('.item', { hasText: 'Stream (DASH) · 2 qualities' }).first();
    const preset = [await hls().locator('select').inputValue(), await dash().locator('select').inputValue()];
    check(`with 480p the quality menus start at the nearest lower one: HLS ${preset[0]}, DASH ${preset[1]} (both have 720p and 360p)`, () => assert.deepEqual(preset, ['360p', '360p']));
    const [appIsDark, pageIsDark] = [await dark(), await pageDark()];
    check(`dark: the app and the page get prefers-color-scheme: dark (app ${appIsDark}, page ${pageIsDark})`, () => assert.ok(appIsDark && pageIsDark, `app ${appIsDark}, page ${pageIsDark}`));
    await sleep(1000);
    await shot('panel-dark.png');

    // Two downloads with "1 at once": the second waits until the first is done.
    await hls().locator('button.download').click();
    await dash().locator('button.download').click();
    const samples = [];
    for (const end = Date.now() + 90000; Date.now() < end; ) {
      const d = (await st()).downloads;
      samples.push(d.map((x) => x.state));
      if (d.length === 2 && d.every((x) => x.state === 'done' || x.state === 'failed')) break;
      if (samples.length === 3) await shot('panel-dark-queued.png');
      await sleep(100);
    }
    const downloads = (await st()).downloads;
    const both = samples.filter((s) => s.filter((x) => x === 'downloading').length > 1).length;
    const waited = samples.filter((s) => s[0] === 'downloading' && s[1] === 'queued').length;
    const firstDone = samples.findIndex((s) => s[0] === 'done');
    const secondStarted = samples.findIndex((s) => s[1] === 'downloading' || s[1] === 'done');
    check(`"1 at once": the second download waited (${waited} samples "queued" while the first ran), never both at once (${both}), and started after the first was done (sample ${secondStarted} ≥ ${firstDone}; ${samples.length} samples)`, () =>
      assert.ok(downloads.every((d) => d.state === 'done') && waited >= 3 && both === 0 && firstDone >= 0 && secondStarted >= firstDone, JSON.stringify(downloads))
    );
    const files = downloads.map((d) => d.file);
    const heights = files.map((f) => probe(f).video?.height);
    check(`both landed in the chosen folder at 360p: ${files.map((f) => path.relative(tmp, f)).join(', ')} (${heights.join(', ')})`, () =>
      assert.ok(files.every((f) => path.dirname(f) === folder) && heights.every((h) => h === 360))
    );
    await win.ui.waitForFunction(() => document.querySelectorAll('.dl.ok').length === 2);
    const notes = win.log.filter((l) => l.startsWith('[notify]'));
    check(`a notification is sent for each finished download: ${notes.map((l) => l.replace(tmp, '…')).join(' | ')}`, () =>
      assert.ok(files.every((f) => notes.includes(`[notify] Download finished: ${f}`)), win.log.join('\n'))
    );
    await shot('panel-dark-saved.png');

    // Settings in dark, then everything in light.
    await openSettings();
    await shot('settings-dark.png');
    await win.ui.evaluate(() => (document.querySelector('#panel-body').scrollTop = 10000));
    await shot('settings-dark-end.png');
    await win.ui.click('#theme [data-theme="light"]');
    await win.ui.waitForFunction(() => !matchMedia('(prefers-color-scheme: dark)').matches);
    const lightPage = await pageDark();
    await win.ui.evaluate(() => (document.querySelector('#panel-body').scrollTop = 0));
    await shot('settings-light.png');
    await win.ui.evaluate(() => (document.querySelector('#panel-body').scrollTop = 10000));
    await shot('settings-light-end.png');
    await back();
    await shot('panel-light.png');
    check(`light: the app and the page get prefers-color-scheme: light (page dark: ${lightPage})`, () => assert.equal(lightPage, false));

    // Ad blocking for new sites off, history off, notifications off, Dark again; then a restart.
    await openSettings();
    await win.ui.click('label:has(#adblock)');
    await win.ui.click('label:has(#history)');
    await win.ui.click('label:has(#notify)');
    await win.ui.click('#theme [data-theme="dark"]');
    await win.ui.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await back();
    await win.ui.waitForFunction(() => document.querySelector('#shield').getAttribute('aria-pressed') === 'false');
    const ab = (await st()).ad_blocking;
    check(`"Block ads on new sites" off: the open site, which has no choice of its own, has blocking off (${JSON.stringify(ab)}; the shield shows it)`, () => assert.ok(ab.on === false));
    const before = await shown();
    await quit(win);
    win = null;

    await open();
    await openSettings();
    const after = await shown();
    const darkAfter = await dark();
    check(`after a restart every setting is still there: ${JSON.stringify(after)} (dark: ${darkAfter})`, () =>
      assert.ok(JSON.stringify(after) === JSON.stringify(before) && after.theme === 'dark' && after.folder === folder && after.quality === '480p' && after.parallel === '1' && !after.notify && !after.adblock && !after.history && darkAfter)
    );
    await back();

    // With notifications off, a finished download sends none.
    await win.ui.fill('#url', site.url);
    await win.ui.press('#url', 'Enter');
    await win.ui.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    await win.ui.locator('#list .item button.download').click();
    await win.ui.waitForSelector('#list .dl.ok', { timeout: 60000 });
    const plain = (await st()).downloads[0];
    await sleep(500);
    check(`notifications off: the plain file is saved (${path.relative(tmp, plain.file)}) and no notification is sent (${win.log.filter((l) => l.startsWith('[notify]')).length} "[notify]" lines)`, () =>
      assert.ok(plain.state === 'done' && path.dirname(plain.file) === folder && !win.log.some((l) => l.startsWith('[notify]')))
    );

    // --- The agent, on the same settings file, while the window runs ---
    agent = await connect({ DOWNLOADER_DIR: '', DOWNLOADER_SETTINGS: settingsFile });
    const { call } = agent;
    let videos = (await call('open_page', { url: site.url, wait_seconds: 3 })).data.videos;
    const aHls = () => videos.find((v) => v.kind === 'hls' && v.qualities?.join() === '720p,360p');
    check(`agent: list_videos shows the shared default quality (HLS default_quality ${aHls()?.default_quality})`, () => assert.equal(aHls()?.default_quality, '360p'));
    let dl = (await call('download_video', { video_id: aHls().id, wait_seconds: 60 })).data;
    let h = probe(dl.file).video?.height;
    check(`agent: download_video with no quality and no folder saves to the window's folder at 360p (${path.relative(tmp, dl.file)}, ${h}p)`, () =>
      assert.ok(dl.state === 'done' && path.dirname(dl.file) === folder && h === 360)
    );

    // The window changes the default quality; the running agent follows.
    await openSettings();
    await win.ui.click('input[name="quality"][value="720p"]');
    for (let i = 0; i < 20 && aHls()?.default_quality !== '720p'; i++) {
      await sleep(250);
      videos = (await call('list_videos')).data.videos;
    }
    dl = (await call('download_video', { video_id: aHls().id, wait_seconds: 60 })).data;
    h = probe(dl.file).video?.height;
    check(`agent: after the window picks 720p, the running agent takes it (default_quality ${aHls()?.default_quality}; ${path.relative(tmp, dl.file)}, ${h}p)`, () =>
      assert.ok(dl.state === 'done' && path.dirname(dl.file) === folder && h === 720)
    );
    check('screenshots: .proof/2.20/panel-{dark,light}.png, panel-dark-queued.png, panel-dark-saved.png, settings-{dark,light}{,-end}.png', () =>
      assert.ok(['panel-dark.png', 'panel-light.png', 'settings-dark.png', 'settings-light.png'].every((f) => fs.existsSync(path.join(shots, f))))
    );
  } finally {
    if (agent) {
      await agent.client.close().catch(() => {});
      fs.rmSync(agent.tmp, { recursive: true, force: true });
    }
    if (win) await quit(win);
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}
