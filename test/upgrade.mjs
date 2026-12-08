// Data survives an upgrade (2.28): an older built app fills a throwaway
// profile the way a person would, then the newer built app opens the same
// profile and must show all of it: a bookmark, the pages, a download in
// History, a setting, a site with the ad blocker off, and a login (its cookie).
//
//   node test/upgrade.mjs <old-app> [new-app]
//
// old-app: e.g. the v0.1.0 AppImage from the GitHub Release; new-app: default
// dist/downloader-linux-x64.AppImage (npm run dist). Uses the local test site
// and a profile in the system's temp folder, never the real ~/.config/downloader.
// Screenshots: .proof/2.28/upgrade-{old,new}.png.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve } from './fixtures.mjs';
import { launch, pageSession, waitForPage, windowShot } from './gui.test.mjs';
import { quit } from './nav.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.28');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [oldApp, newApp = path.join(root, 'dist/downloader-linux-x64.AppImage')] = process.argv.slice(2).map((p) => path.resolve(p));
if (!oldApp || !fs.existsSync(oldApp) || !fs.existsSync(newApp)) {
  console.error('Usage: node test/upgrade.mjs <old-app> [new-app]   (both must exist)');
  process.exit(2);
}

const fixtures = path.join(root, 'test/.fixtures');
build(fixtures);
fs.mkdirSync(shots, { recursive: true });
// One server for both apps: the same address and the same login cookie.
const site = await serve(fixtures);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-upgrade-'));
const env = { DOWNLOADER_PROFILE: path.join(tmp, 'profile'), DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_NO_OPEN: '1' };
const privatePage = `${site.url}private/`;
let win = null;
let failed = false;

const open = async (url) => {
  await win.ui.evaluate((u) => window.api.navigate(u), url);
  await waitForPage(win.port, (u) => u === url);
};
const heading = async (url) => {
  let s;
  for (let i = 0; !s; i++) s = await pageSession(win.port, url).catch((e) => (i < 40 ? sleep(250) : Promise.reject(e)));
  const h = await s.waitFor(`document.readyState === 'complete' && document.querySelector('h1')?.textContent`);
  s.close();
  return h;
};
const version = (app) => app;

// What the window shows from the profile, asked through its own UI's api.
// The members page first (the login), so both apps' page lists include it.
const read = async () => {
  await open(privatePage);
  const member = await heading(privatePage);
  await open(site.url);
  const st = await win.ui.evaluate(() => window.api.state());
  const pages = await win.ui.evaluate(() => window.api.historyPages(''));
  const downloads = await win.ui.evaluate(() => window.api.historyDownloads());
  return {
    bookmarks: st.bookmarks.map((b) => b.url),
    pages: pages.entries.filter((e) => e.url).map((e) => e.url),
    downloads: downloads.entries.map((e) => `${e.name}${e.thumb ? ' (thumbnail)' : ''}`),
    quality: st.settings.quality,
    theme: st.settings.theme,
    adblock_here: (await win.ui.evaluate(() => window.api.state())).ad_blocking,
    login: member,
  };
};

try {
  // --- The old app fills the profile ---
  win = await launch(env, undefined, { app: oldApp });
  await win.ui.waitForSelector('#url');
  await open(site.url);
  await win.ui.evaluate(() => window.api.toggleBookmark());
  await win.ui.waitForFunction(() => document.querySelector('#star').getAttribute('aria-pressed') === 'true');
  await win.ui.waitForFunction(() => document.querySelectorAll('.item').length > 0, null, { timeout: 15000 });
  await win.ui.locator('#list .item button.download').first().click();
  await win.ui.waitForFunction(async () => (await window.api.historyDownloads()).entries.length === 1, null, { timeout: 60000, polling: 500 });
  await win.ui.evaluate(() => window.api.setSettings({ quality: '720p', theme: 'dark' }));
  await win.ui.evaluate(() => window.api.toggleAdBlocking());
  await win.ui.waitForFunction(async () => !(await window.api.state()).ad_blocking.on, null, { polling: 300 });
  await open(`${site.url}login`);
  await heading(`${site.url}login`);
  const before = await read();
  await windowShot(win, site.url, path.join(shots, 'upgrade-old.png'));
  await quit(win);
  win = null;
  console.log(`${version(oldApp)} filled ${env.DOWNLOADER_PROFILE}:\n  ${JSON.stringify(before)}`);
  console.log(`  files: ${fs.readdirSync(env.DOWNLOADER_PROFILE).filter((f) => /\.json$/.test(f)).sort().join(', ')}`);

  // --- The new app on the same profile ---
  win = await launch(env, undefined, { app: newApp });
  await win.ui.waitForSelector('#url');
  const after = await read();
  await windowShot(win, site.url, path.join(shots, 'upgrade-new.png'));
  await quit(win);
  win = null;
  console.log(`${version(newApp)} on the same profile:\n  ${JSON.stringify(after)}`);

  const checks = [
    ['a bookmark', () => assert.ok(after.bookmarks.includes(site.url))],
    ['the pages', () => assert.ok(after.pages.includes(site.url) && after.pages.includes(`${site.url}login`))],
    ['a download in History', () => assert.equal(after.downloads.length, 1)],
    ['a setting (720p, dark)', () => assert.ok(after.quality === '720p' && after.theme === 'dark')],
    ['a site with the shield off', () => assert.equal(after.adblock_here.on, false)],
    ['the login cookie', () => assert.equal(after.login, 'Members only')],
    ['everything the old app showed', () => assert.deepEqual(after, before)],
  ];
  for (const [name, fn] of checks) {
    try {
      fn();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      failed = true;
      console.log(`  ✗ ${name}: ${e.message.split('\n')[0]}`);
    }
  }
  console.log(failed ? 'Upgrade check FAILED' : `Upgrade check passed: ${version(newApp)} shows everything ${version(oldApp)} saved.`);
} catch (e) {
  failed = true;
  console.error('Upgrade check FAILED:', e.message);
} finally {
  if (win) await quit(win);
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
