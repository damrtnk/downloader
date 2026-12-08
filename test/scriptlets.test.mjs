// 2.27: the ad blocker's page scripts (scriptlets) run once per document,
// before the page's own scripts. A stand-in page served as www.youtube.com
// (the YouTube stand-in's HTTPS server) whose first inline script reports
// whether the lists' set-constant on ytInitialPlayerResponse.adPlacements was
// already in place, and that JSON.parse, wrapped by two of the lists'
// json-prune scriptlets, still answers toString (run as plain global scripts,
// their shared helpers looped into a RangeError and YouTube never started). A
// test filter file adds a scriptlet that throws (no-xhr-if
// with a broken pattern) and one that sets scriptletAfterThrow: the page sees
// the second, and the app's stderr has no "Script failed to execute",
// unhandled rejection or MaxListenersExceededWarning. With blocking off for
// the site, none run. The agent (hidden window, over MCP), then the window
// (address bar and F5).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './fixtures.mjs';
import { buildYoutube, serveYoutube, YT_SWITCHES } from './youtube-standin.mjs';
import { connect } from './mcp.test.mjs';
import { launch, pageSession, waitForPage } from './gui.test.mjs';
import { quit } from './nav.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IN_PLACE = 'Scriptlets: in place, after the throw';
const NONE = 'Scriptlets: not in place';
const BAD = /Script failed to execute|UnhandledPromiseRejection|MaxListenersExceeded|\[adblock\] scriptlets/;

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  buildYoutube(fixtures);
  const yt = await serveYoutube(fixtures);
  const page = yt.watchUrl.replace(/\/watch.*/, '/scriptlets');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-scriptlets-'));
  const filters = path.join(tmp, 'filters.txt');
  fs.writeFileSync(filters, 'youtube.com##+js(no-xhr-if, /(/)\nyoutube.com##+js(set-constant, scriptletAfterThrow, true)\n');
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  let agent = null;
  let win = null;
  try {
    // --- The agent ---
    agent = await connect({ DOWNLOADER_PROFILE: path.join(tmp, 'agent-profile'), DOWNLOADER_EXTRA_FILTERS: filters }, YT_SWITCHES, { log: true });
    const { call } = agent;
    const titleNow = async () => {
      let r;
      for (let i = 0; i < 20; i++) {
        r = (await call('list_videos')).data;
        if (r.title?.startsWith('Scriptlets:') && r.title !== 'Scriptlets: not run') break;
        await sleep(250);
      }
      return r;
    };
    await call('open_page', { url: page, wait_seconds: 1 });
    let r = await titleNow();
    await call('open_page', { url: page, wait_seconds: 1 });
    const again = await titleNow();
    check(`agent: the scriptlets are in place before the page's first script, also when it loads again ("${r.title}", then "${again.title}"; ad_blocking: ${r.ad_blocking})`, () =>
      assert.ok(r.title === IN_PLACE && again.title === IN_PLACE && r.ad_blocking === true)
    );
    await call('set_ad_blocking', { on: false });
    await sleep(1500);
    r = await titleNow();
    check(`agent: with blocking off for the site none run ("${r.title}", ad_blocking: ${r.ad_blocking})`, () => assert.ok(r.title === NONE && r.ad_blocking === false));
    await sleep(1000);
    const agentBad = agent.log.filter((l) => BAD.test(l));
    check(`agent: a scriptlet that throws leaves nothing in stderr (${agent.log.length} lines, ${agentBad.length} about scriptlets${agentBad.length ? `: ${agentBad[0]}` : ''})`, () => assert.equal(agentBad.length, 0));
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    agent = null;

    // --- The window: the address bar, then F5 ---
    win = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'window-profile'), DOWNLOADER_EXTRA_FILTERS: filters }, YT_SWITCHES, { log: true });
    await win.ui.waitForSelector('#url');
    await win.ui.fill('#url', page);
    await win.ui.press('#url', 'Enter');
    await waitForPage(win.port, (u) => u === page);
    const title = async () => {
      let s;
      for (let i = 0; !s; i++) s = await pageSession(win.port, page).catch((e) => (i < 40 ? sleep(250) : Promise.reject(e)));
      try {
        return await s.waitFor(`document.title.startsWith('Scriptlets:') && document.title !== 'Scriptlets: not run' && document.title`, 15000);
      } finally {
        s.close();
      }
    };
    const first = await title();
    const s = await pageSession(win.port, page);
    await s.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'F5', code: 'F5', windowsVirtualKeyCode: 116 });
    await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F5', code: 'F5', windowsVirtualKeyCode: 116 });
    s.close();
    await sleep(1500);
    const reloaded = await title();
    check(`window: the scriptlets are in place before the page's first script, also after F5 ("${first}", then "${reloaded}")`, () => assert.ok(first === IN_PLACE && reloaded === IN_PLACE));
    await win.ui.click('#shield');
    await win.ui.waitForFunction(() => document.querySelector('#shield').getAttribute('aria-pressed') === 'false', null, { timeout: 15000 });
    await sleep(1500);
    const off = await title();
    check(`window: with the shield off none run ("${off}")`, () => assert.equal(off, NONE));
    await sleep(1000);
    const winBad = win.log.filter((l) => BAD.test(l));
    check(`window: a scriptlet that throws leaves nothing in stderr (${win.log.length} lines, ${winBad.length} about scriptlets${winBad.length ? `: ${winBad[0]}` : ''})`, () => assert.equal(winBad.length, 0));
  } finally {
    if (agent) {
      await agent.client.close().catch(() => {});
      fs.rmSync(agent.tmp, { recursive: true, force: true });
    }
    if (win) await quit(win);
    yt.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`${r.length} checks passed`),
    (e) => {
      console.error(e);
      process.exit(1);
    }
  );
}
