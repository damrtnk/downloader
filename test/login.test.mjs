// Log in through show_window (agent) and in the window (person), then get what
// only members can get; the login must survive a restart of the app. The built
// app keeps the login cookie encrypted on disk: its value must not be in the
// cookie database in plain text.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { build, serve, DURATION, BUILT_APP } from './fixtures.mjs';
import { connect, probe } from './mcp.test.mjs';
import { launch, pageSession, waitForPage } from './gui.test.mjs';
import { quit } from './nav.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The pages' cookies live in the profile's partition "persist:browser".
// Chromium keeps them in one SQLite file (plus a journal while it writes);
// on Windows it sits one folder deeper, in Network/.
const cookieDb = (profile) =>
  ['Partitions/browser/Network/Cookies', 'Partitions/browser/Cookies'].map((f) => path.join(profile, f)).find((f) => fs.existsSync(f)) ??
  path.join(profile, 'Partitions/browser/Cookies');

// How the login cookie is stored, read from the closed app's database: is its
// value anywhere in the files in plain text, and how is it encrypted? Chromium
// marks encrypted values with a prefix: v10 (Linux: a fixed key, used when the
// system has no key store; macOS: Keychain; Windows: DPAPI) or v11 (Linux: a
// key from the system's key store, e.g. GNOME keyring).
export function cookieOnDisk(profile, value) {
  const db = cookieDb(profile);
  const files = [db, `${db}-journal`, `${db}-wal`].filter((f) => fs.existsSync(f));
  const plain = files.filter((f) => fs.readFileSync(f).includes(Buffer.from(value)));
  const d = new DatabaseSync(db, { readOnly: true });
  const row = d.prepare("SELECT length(value) AS plain, length(encrypted_value) AS encrypted, CAST(substr(encrypted_value, 1, 3) AS TEXT) AS prefix FROM cookies WHERE name = 'member'").get();
  d.close();
  return { files: files.map((f) => path.basename(f)), plain: plain.map((f) => path.basename(f)), row };
}

// One line on how the login cookie is stored, and whether that is encrypted:
// a v10/v11 prefix, no plain value, and the value nowhere in the files.
export function describeCookie(profile, value) {
  const c = cookieOnDisk(profile, value);
  const how = `${c.row ? `value ${c.row.plain} bytes, encrypted ${c.row.encrypted} bytes (${c.row.prefix || 'none'})` : 'no member row'}; plain text in: ${c.plain.join(', ') || 'none'}`;
  const encrypted = !!c.row && c.row.plain === 0 && c.row.encrypted > 0 && /^v1\d$/.test(c.row.prefix) && c.plain.length === 0;
  return { how, encrypted, files: c.files.join(', ') };
}

export async function run() {
  build(path.join(root, 'test/.fixtures'));
  const site = await serve(path.join(root, 'test/.fixtures'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-login-'));
  const winTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-winlogin-'));
  const winProfile = path.join(winTmp, 'profile');
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  // Encryption is an Electron fuse, flipped only in the built app; the source
  // run keeps cookies in plain text, so there it only reports what it finds.
  const checkEncrypted = (who, prof) => {
    const { how, encrypted, files } = describeCookie(prof, site.loginCookie);
    if (!BUILT_APP) {
      console.log(`  - skip (${who}): cookie encryption is a fuse of the built app, so the source run can't show it; run npm run test:dist (found: ${how})`);
      return;
    }
    check(`${who}: the cookie database (${files}) holds the login cookie encrypted, not in plain text: ${how}`, () => assert.ok(encrypted, how));
  };
  const privatePage = `${site.url}private/`;
  let agent;
  let win;
  try {
    agent = await connect({ DOWNLOADER_PROFILE: profile });
    let r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`before the login the members page has no video (title "${r.data.title}", ${r.data.videos.length} videos)`, () => assert.equal(r.data.videos.length, 0));

    const tools = (await agent.client.listTools()).tools.map((t) => t.name);
    check('MCP has show_window and window_status', () => assert.ok(tools.includes('show_window') && tools.includes('window_status')));

    r = await agent.call('show_window', { url: `${site.url}login` });
    check(`show_window opens a visible window: ${JSON.stringify(r.data.opened)}`, () => assert.equal(r.data.opened, 'login window'));
    await sleep(1500); // the "user" logs in
    r = await agent.call('window_status', {});
    check('window_status says it is open', () => assert.equal(r.data.open, true));
    r = await agent.call('window_status', { close: true });
    check('the window closes', () => assert.equal(r.data.open, false));

    r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`after the login the members video is found (${r.data.videos.length})`, () => assert.equal(r.data.videos.length, 1));
    const dl = await agent.call('download_video', { video_id: r.data.videos[0].id, wait_seconds: 60 });
    const p = probe(dl.data.file);
    check(`and downloads: ${path.basename(dl.data.file)}, ${p.duration.toFixed(1)} s`, () => assert.ok(dl.data.state === 'done' && Math.abs(p.duration - DURATION) < 0.5));
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    await sleep(1000);

    // Restart the app on the same profile.
    agent = await connect({ DOWNLOADER_PROFILE: profile });
    r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`after a restart the login is remembered (${r.data.videos.length} video found)`, () => assert.equal(r.data.videos.length, 1));
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    agent = null;
    await sleep(1000);
    checkEncrypted('agent', profile);

    // A person logs in in the window, quits the app and starts it again.
    const env = { DOWNLOADER_DIR: path.join(winTmp, 'downloads'), DOWNLOADER_PROFILE: winProfile };
    const open = async (url) => {
      await win.ui.fill('#url', url);
      await win.ui.press('#url', 'Enter');
      await waitForPage(win.port, (u) => u === url);
    };
    const heading = async (url) => {
      // Right after a load the view can briefly list no URL; ask again.
      let s;
      for (let i = 0; !s; i++) s = await pageSession(win.port, url).catch((e) => (i < 40 ? sleep(250) : Promise.reject(e)));
      const h = await s.waitFor(`document.readyState === 'complete' && document.querySelector('h1')?.textContent`);
      s.close();
      return h;
    };
    win = await launch(env);
    await win.ui.waitForSelector('#url');
    await open(privatePage);
    let h = await heading(privatePage);
    check(`window: before the login the members page says "${h}"`, () => assert.equal(h, 'Log in first.'));
    await open(`${site.url}login`);
    h = await heading(`${site.url}login`);
    check(`window: the login page says "${h}"`, () => assert.equal(h, 'You are logged in.'));
    await quit(win);

    win = await launch(env);
    await win.ui.waitForSelector('#url');
    await open(privatePage);
    h = await heading(privatePage);
    await win.ui.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 15000 });
    check(`window: after a restart the login is remembered (the page says "${h}", the panel lists 1 video)`, () => assert.equal(h, 'Members only'));
    await quit(win);
    win = null;
    checkEncrypted('window', winProfile);
  } finally {
    await agent?.client.close();
    if (agent) fs.rmSync(agent.tmp, { recursive: true, force: true });
    if (win) await quit(win);
    site.close();
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(winTmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Login test: ${r.length} checks passed`),
    (e) => {
      console.error('Login test FAILED:', e.message);
      process.exit(1);
    }
  );
}
