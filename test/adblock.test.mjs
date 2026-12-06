// 2.19: the ad blocker. A news page with an ad script, an ad pixel and an ad
// box (adblock/, served as NEWS_HOST): with blocking on, no request reaches
// the ad hosts (the test server sees every request) and the box is hidden;
// with it off for the site, the ads load and that is remembered after a
// restart. The agent over MCP (set_ad_blocking), then the window's shield.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve, AD_HOSTS, NEWS_HOST, adHits } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';
import { launch, pageSession, waitForPage, windowShot } from './gui.test.mjs';
import { quit } from './nav.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.19');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BLOCKED = 'Ads: blocked, box: hidden';
const LOADED = 'Ads: loaded, box: shown';

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  fs.mkdirSync(shots, { recursive: true });
  const site = await serve(fixtures, { host: NEWS_HOST });
  const page = `${site.url}adblock/`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-adblock-'));
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  let agent = null;
  let win = null;
  try {
    // --- The agent (hidden window, over MCP) ---
    const profile = path.join(tmp, 'agent-profile');
    agent = await connect({ DOWNLOADER_PROFILE: profile });
    const { call } = agent;
    // The page's title tells what loaded; wait until it says one of the two states.
    const settle = async (want, seconds = 10) => {
      let r;
      for (let i = 0; i < seconds * 2; i++) {
        r = (await call('list_videos')).data;
        if (r.title === want) break;
        await sleep(500);
      }
      return r;
    };
    const agentShot = async (name) => fs.writeFileSync(path.join(shots, name), Buffer.from((await call('screenshot')).data.data, 'base64'));

    let r = (await call('open_page', { url: page, wait_seconds: 2 })).data;
    r = await settle(BLOCKED);
    check(`agent: blocking is on by default (ad_blocking: ${r.ad_blocking}): "${r.title}", no request reached the ad hosts (${adHits(site).length}), the page's video is listed (${r.videos.map((v) => new URL(v.url).pathname).join(', ')})`, () =>
      assert.ok(r.ad_blocking === true && r.title === BLOCKED && adHits(site).length === 0 && r.videos.length === 1 && r.videos[0].main && r.videos[0].url.endsWith('/adblock/news.mp4'))
    );
    await agentShot('agent-on.png');

    const off = (await call('set_ad_blocking', { on: false })).data;
    check(`agent: set_ad_blocking turns it off for the open page's site: ${JSON.stringify(off)}`, () => assert.ok(off.site === NEWS_HOST && off.on === false));
    r = await settle(LOADED);
    const hitHosts = [...new Set(adHits(site).map((h) => h.host.split(':')[0]))];
    check(`agent: the page reloads with the ads: "${r.title}" (ad_blocking: ${r.ad_blocking}; requests to ${hitHosts.join(', ')}); its video is still listed`, () =>
      assert.ok(r.ad_blocking === false && r.title === LOADED && hitHosts.length === 2 && r.videos.length === 1)
    );
    await agentShot('agent-off.png');

    // With the blocker off, the ads reach the app; the list still leaves them out (src/ads.js).
    const before = adHits(site).length;
    const offers = (await call('open_page', { url: `${site.url}offers/`, wait_seconds: 4 })).data.videos;
    const adRequests = adHits(site).length - before;
    check(`agent: with the blocker off the ad videos load (${adRequests} requests to ad hosts) and are still not listed (${offers.map((v) => new URL(v.url).pathname).join(', ')})`, () =>
      assert.ok(adRequests >= 4 && offers.length === 4 && offers.every((v) => !AD_HOSTS.includes(new URL(v.url).hostname)) && offers[0].url.endsWith('/offers/main.mp4'))
    );

    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    await sleep(1000);
    agent = await connect({ DOWNLOADER_PROFILE: profile });
    const call2 = agent.call;
    r = (await call2('open_page', { url: page, wait_seconds: 2 })).data;
    for (let i = 0; i < 20 && r.title !== LOADED; i++) {
      await sleep(500);
      r = (await call2('list_videos')).data;
    }
    check(`agent: after a restart it is still off for ${NEWS_HOST}: "${r.title}" (ad_blocking: ${r.ad_blocking})`, () => assert.ok(r.title === LOADED && r.ad_blocking === false));
    const on = (await call2('set_ad_blocking', { on: true, site: NEWS_HOST })).data;
    await sleep(1500); // the reload starts
    const hitsAfter = adHits(site).length;
    for (let i = 0; i < 20 && r.title !== BLOCKED; i++) {
      await sleep(500);
      r = (await call2('list_videos')).data;
    }
    await sleep(1000);
    check(`agent: set_ad_blocking on again (${JSON.stringify(on)}): "${r.title}", no new request to the ad hosts`, () =>
      assert.ok(on.on === true && on.off_sites.length === 0 && r.title === BLOCKED && adHits(site).length === hitsAfter)
    );
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    agent = null;

    // --- The window: the shield in the address bar ---
    const env = { DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'window-profile') };
    const title = async (want) => {
      let s;
      for (let i = 0; !s; i++) s = await pageSession(win.port, page).catch((e) => (i < 40 ? sleep(250) : Promise.reject(e)));
      try {
        return await s.waitFor(`document.title === ${JSON.stringify(want)} && document.title`, 15000).catch(() => s.evaluate('document.title'));
      } finally {
        s.close();
      }
    };
    const shield = async () => ({ pressed: await win.ui.getAttribute('#shield', 'aria-pressed'), label: await win.ui.getAttribute('#shield', 'title') });
    const waitShield = (pressed) => win.ui.waitForFunction((p) => document.querySelector('#shield').getAttribute('aria-pressed') === p, pressed, { timeout: 15000 });

    win = await launch(env);
    await win.ui.waitForSelector('#url');
    let hits0 = adHits(site).length;
    await win.ui.fill('#url', page);
    await win.ui.press('#url', 'Enter');
    await waitForPage(win.port, (u) => u === page);
    let t = await title(BLOCKED);
    await waitShield('true');
    let sh = await shield();
    check(`window: the shield is on by default ("${sh.label}"): "${t}", no request reached the ad hosts (${adHits(site).length - hits0})`, () =>
      assert.ok(sh.pressed === 'true' && t === BLOCKED && adHits(site).length === hits0)
    );
    await win.ui.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 15000 });
    await windowShot(win, page, path.join(shots, 'window-shield-on.png'));

    hits0 = adHits(site).length;
    await win.ui.click('#shield');
    await waitShield('false');
    t = await title(LOADED);
    sh = await shield();
    check(`window: a click on the shield turns it off for ${NEWS_HOST} and reloads the page ("${sh.label}"): "${t}", ${adHits(site).length - hits0} requests to the ad hosts`, () =>
      assert.ok(sh.pressed === 'false' && t === LOADED && adHits(site).length > hits0)
    );
    await win.ui.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 15000 });
    await windowShot(win, page, path.join(shots, 'window-shield-off.png'));
    await quit(win);

    win = await launch(env);
    await win.ui.waitForSelector('#url');
    await win.ui.fill('#url', page);
    await win.ui.press('#url', 'Enter');
    await waitForPage(win.port, (u) => u === page);
    t = await title(LOADED);
    await waitShield('false');
    check(`window: after a restart it is still off: "${t}"`, () => assert.equal(t, LOADED));
    await win.ui.click('#shield');
    await waitShield('true');
    t = await title(BLOCKED);
    await sleep(1000);
    hits0 = adHits(site).length;
    await win.ui.click('#reload');
    await sleep(2500);
    t = await title(BLOCKED);
    check(`window: another click turns it back on: "${t}", no request to the ad hosts after a reload (${adHits(site).length - hits0}); screenshots: .proof/2.19/`, () =>
      assert.ok(t === BLOCKED && adHits(site).length === hits0 && ['agent-on', 'agent-off', 'window-shield-on', 'window-shield-off'].every((f) => fs.existsSync(path.join(shots, `${f}.png`))))
    );
    await quit(win);
    win = null;
  } finally {
    await agent?.client.close();
    if (agent) fs.rmSync(agent.tmp, { recursive: true, force: true });
    if (win) await quit(win);
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Ad blocker test: ${r.length} checks passed`),
    (e) => {
      console.error('Ad blocker test FAILED:', e.message);
      process.exit(1);
    }
  );
}
