// 2.26: pop-up and pop-under ads. Stand-in pages served as NEWS_HOST: one
// that opens a pop-up by itself (no click), one where a click anywhere opens
// another site (the pop-under trick), one with links to ad addresses (our ad
// host list, and a host only the lists' $popup rules name), and one with real
// links to another site (target=_blank, middle click, Ctrl+click). With the
// ad blocker on, the first three open nothing (window and agent) and the
// window's address bar shows "Pop-up blocked" with "Open it" and "Always allow
// on this site"; the real links still open tabs; with the shield off all of
// them open. First the decision itself, without the app.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve, HOST_RULES, NEWS_HOST, adHits } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';
import { launch, pageSession, waitForPage, windowShot } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { judgePopup, isAdPopup } from '../src/popups.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.26');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const OTHER = 'shop.example.org'; // another site, not an ad
const AD = 'syndication.exoclick.com'; // on our ad host list (src/adlist)
const RULE = 'droci.buzz'; // only in the lists' pop-up rules (src/adblock/popups.txt)
const SWITCHES = [`${HOST_RULES},MAP ${OTHER} 127.0.0.1,MAP ${RULE} 127.0.0.1`];

// Addresses on the test server under another host name (the page knows its port).
const at = (host, q) => `'http://${host}:' + location.port + '/popups/landing.html?${q}'`;
const style = 'font-family:sans-serif;margin:0;padding:20px';
const pages = {
  'auto.html': `<!DOCTYPE html><title>Auto</title><body style="${style}"><h1>Opens a pop-up by itself</h1>` +
    `<script>setTimeout(() => { window.opened = String(window.open(${at(OTHER, 'auto')})); document.title = 'Auto: tried'; }, 300);</script></body>`,
  'under.html': `<!DOCTYPE html><title>Under</title><body style="${style}"><h1>Click anywhere</h1>` +
    `<div id="area" style="position:absolute;left:0;top:100px;width:600px;height:300px;background:#e8eef8">A video player would be here</div>` +
    `<script>document.addEventListener('click', () => { window.open(${at(OTHER, 'under')}); window.focus(); document.title = 'Under: tried'; });</script></body>`,
  'ad.html': `<!DOCTYPE html><title>Ad</title><body style="${style}">` +
    `<a id="ad" target="_blank" style="position:absolute;left:20px;top:20px;font-size:24px">An ad (ad host list)</a>` +
    `<a id="rule" target="_blank" style="position:absolute;left:20px;top:80px;font-size:24px">An ad (pop-up rule)</a>` +
    `<script>ad.href = ${at(AD, 'ad')}; rule.href = ${at(RULE, 'rule')};</script></body>`,
  'links.html': `<!DOCTYPE html><title>Links</title><body style="${style}">` +
    `<a id="blank" target="_blank" style="position:absolute;left:20px;top:20px;font-size:24px">Another site, new tab</a>` +
    `<a id="plain" style="position:absolute;left:20px;top:80px;font-size:24px">Another site (middle or Ctrl+click)</a>` +
    `<script>blank.href = ${at(OTHER, 'blank')}; plain.href = ${at(OTHER, 'plain')};</script></body>`,
  'landing.html': `<!DOCTYPE html><title>Landing</title><body style="${style}"><h1>A landing page</h1><script>document.title = 'Landing ' + location.search.slice(1);</script></body>`,
};

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  // --- The decision, without the app ---
  const page = 'https://news.example.net/watch';
  const now = Date.now();
  const click = (extra) => ({ t: now - 200, type: 'click', href: null, form: null, ...extra });
  const j = (o) => judgePopup({ pageUrl: page, shield: true, allowed: false, click: null, now, ...o });
  const cases = [
    ['no click', j({ url: 'https://shop.example.org/x' }), false],
    ['a click 6 s ago', j({ url: 'https://shop.example.org/x', click: click({ t: now - 6000 }) }), false],
    ['a click anywhere, another site', j({ url: 'https://shop.example.org/x', click: click() }), false],
    ['a click on a link elsewhere, another site', j({ url: 'https://shop.example.org/x', click: click({ href: 'https://news.example.net/story' }) }), false],
    ['a click on a link there', j({ url: 'https://www.shop.example.org/x?y', click: click({ href: 'https://shop.example.org/x' }) }), true],
    ['a click on a link to an ad', j({ url: 'https://popads.net/x', click: click({ href: 'https://popads.net/x' }), ad: isAdPopup('https://popads.net/x', page) }), false],
    ['a click anywhere, the same site', j({ url: 'https://news.example.net/other', click: click() }), true],
    ['a form button whose form goes there', j({ url: 'https://shop.example.org/cart', click: click({ form: 'https://shop.example.org/cart' }) }), true],
    ['the same click again', j({ url: 'https://news.example.net/other', click: click(), used: now - 200 }), false],
    ['input the recorder missed, the same site', j({ url: 'https://news.example.net/other', input: now - 100 }), true],
    ['not a web page', j({ url: 'about:blank', click: click() }), false],
    ['the shield off, no click', j({ url: 'https://shop.example.org/x', shield: false }), true],
    ['pop-ups allowed on the site, no click', j({ url: 'https://shop.example.org/x', allowed: true }), true],
  ];
  check(`the decision: ${cases.map(([n, v]) => `${n}: ${v.allow ? 'opens' : `blocked (${v.reason})`}`).join('; ')}`, () => {
    for (const [n, v, want] of cases) assert.equal(v.allow, want, n);
  });
  const adRule = [`${AD} (${isAdPopup(`http://${AD}/x`, page)})`, `${RULE} (${isAdPopup(`http://${RULE}/x`, page)})`, `${OTHER} (${isAdPopup(`http://${OTHER}/x`, page)})`];
  check(`ad addresses for pop-ups: ${adRule.join(', ')}`, () => assert.ok(isAdPopup(`http://${AD}/x`, page) && isAdPopup(`http://${RULE}/x`, page) && !isAdPopup(`http://${OTHER}/x`, page)));

  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  fs.mkdirSync(path.join(fixtures, 'popups'), { recursive: true });
  for (const [name, html] of Object.entries(pages)) fs.writeFileSync(path.join(fixtures, 'popups', name), html);
  fs.mkdirSync(shots, { recursive: true });
  const site = await serve(fixtures, { host: NEWS_HOST });
  const url = (name) => `${site.url}popups/${name}`;
  const landings = () => site.hits.filter((h) => h.path === '/popups/landing.html').length;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-popups-'));
  let agent = null;
  let win = null;
  try {
    // --- The agent (hidden window, over MCP): it has one page, so a tab it may open opens in place ---
    agent = await connect({ DOWNLOADER_PROFILE: path.join(tmp, 'agent-profile') }, SWITCHES);
    const { call } = agent;
    const settle = async (want, seconds = 10) => {
      let r;
      for (let i = 0; i < seconds * 2; i++) {
        r = (await call('list_videos')).data;
        if (want(r)) break;
        await sleep(500);
      }
      return r;
    };
    let n0 = landings();
    let r = (await call('open_page', { url: url('auto.html'), wait_seconds: 1 })).data;
    r = await settle((x) => x.title === 'Auto: tried');
    await sleep(1000);
    r = (await call('list_videos')).data;
    check(`agent: a pop-up with no click opens nothing: still on ${new URL(r.url).pathname} ("${r.title}"), ${landings() - n0} requests for the landing page`, () =>
      assert.ok(r.url === url('auto.html') && r.title === 'Auto: tried' && landings() === n0)
    );

    await call('open_page', { url: url('under.html'), wait_seconds: 1 });
    n0 = landings();
    let c = (await call('click', { x: 300, y: 250, wait_seconds: 1.5 })).data;
    check(`agent: a click anywhere that opens another site opens nothing: still on ${new URL(c.url).pathname} ("${c.title}"), popup_blocked: ${c.popup_blocked}`, () =>
      assert.ok(c.url === url('under.html') && c.title === 'Under: tried' && c.popup_blocked?.includes(`${OTHER}:`) && landings() === n0)
    );

    await call('open_page', { url: url('ad.html'), wait_seconds: 1 });
    n0 = landings();
    let hits0 = adHits(site).length;
    c = (await call('click', { x: 60, y: 35, wait_seconds: 1.5 })).data;
    const c2 = (await call('click', { x: 60, y: 95, wait_seconds: 1.5 })).data;
    check(`agent: links to ad addresses open nothing: still on ${new URL(c2.url).pathname}, popup_blocked: ${c.popup_blocked}, ${c2.popup_blocked}; ${adHits(site).length - hits0} requests to the ad hosts`, () =>
      assert.ok(c.url === url('ad.html') && c2.url === url('ad.html') && c.popup_blocked?.includes(AD) && c2.popup_blocked?.includes(RULE) && landings() === n0 && adHits(site).length === hits0)
    );

    await call('open_page', { url: url('links.html'), wait_seconds: 1 });
    c = (await call('click', { x: 60, y: 35, wait_seconds: 1.5 })).data;
    c = await settle((x) => x.title === 'Landing blank');
    check(`agent: a link with target=_blank still opens, in place: "${c.title}" (${c.url})`, () => assert.ok(c.title === 'Landing blank' && new URL(c.url).hostname === OTHER));

    // The shield off for the site: all of them open.
    await call('open_page', { url: url('links.html'), wait_seconds: 0.5 });
    const off = (await call('set_ad_blocking', { on: false })).data;
    await sleep(1500);
    await call('open_page', { url: url('auto.html'), wait_seconds: 1 });
    const auto = await settle((x) => x.title === 'Landing auto');
    await call('open_page', { url: url('under.html'), wait_seconds: 1 });
    await call('click', { x: 300, y: 250, wait_seconds: 1 });
    const under = await settle((x) => x.title === 'Landing under');
    await call('open_page', { url: url('ad.html'), wait_seconds: 1 });
    await call('click', { x: 60, y: 35, wait_seconds: 1 });
    const ad = await settle((x) => x.title === 'Landing ad');
    check(`agent: with the shield off (${JSON.stringify(off)}) all of them open: "${auto.title}", "${under.title}", "${ad.title}"`, () =>
      assert.ok(off.on === false && auto.title === 'Landing auto' && under.title === 'Landing under' && ad.title === 'Landing ad' && new URL(ad.url).hostname === AD)
    );
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    agent = null;

    // --- The window ---
    const profile = path.join(tmp, 'window-profile');
    win = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: profile }, SWITCHES);
    const ui = win.ui;
    await ui.waitForSelector('#url');
    const until = (fn, arg, timeout = 15000) => ui.waitForFunction(fn, arg, { timeout });
    const strip = () =>
      ui.evaluate(() => ({
        tabs: [...document.querySelectorAll('.tab')].map((t) => ({ id: Number(t.dataset.id), title: t.querySelector('.title').textContent, active: t.classList.contains('active') })),
        note: document.querySelector('#popup-note').hidden ? null : document.querySelector('#popup-note').innerText.replace(/\s+/g, ' ').trim(),
        noteTitle: document.querySelector('#popup-note .what').title,
      }));
    const open = async (u) => {
      await ui.fill('#url', u);
      await ui.press('#url', 'Enter');
      await waitForPage(win.port, (x) => x === u);
    };
    const session = async (u) => {
      for (let i = 0; ; i++) {
        try {
          return await pageSession(win.port, u);
        } catch (e) {
          if (i > 40) throw e;
          await sleep(250);
        }
      }
    };
    // A click in the page, like a person's mouse (left, middle, or with Ctrl).
    const clickIn = async (s, selector, { button = 'left', modifiers = 0 } = {}) => {
      const box = await s.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + 30, y: r.y + r.height / 2 }; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button, buttons: type === 'mousePressed' ? (button === 'middle' ? 4 : 1) : 0, clickCount: 1, modifiers });
    };
    const closeOthers = async () => {
      const s = await strip();
      for (const t of s.tabs.slice(1)) await ui.evaluate((id) => window.api.closeTab(id), t.id);
      await until(() => document.querySelectorAll('.tab').length === 1);
      await ui.evaluate((id) => window.api.selectTab(id), s.tabs[0].id);
    };

    // No click.
    n0 = landings();
    await open(url('auto.html'));
    let s1 = await session(url('auto.html'));
    await s1.waitFor(`document.title === 'Auto: tried'`);
    await until(() => !document.querySelector('#popup-note').hidden);
    await sleep(800);
    let s = await strip();
    check(`window: a pop-up with no click opens no tab (${s.tabs.length} tab, ${landings() - n0} requests for it); the address bar says "${s.note}" (${s.noteTitle})`, () =>
      assert.ok(s.tabs.length === 1 && landings() === n0 && s.note === 'Pop-up blocked Open it Always allow on this site ×' && s.noteTitle.includes(`${OTHER}:`) && s.noteTitle.endsWith('?auto'))
    );
    s1.close();
    await windowShot(win, url('auto.html'), path.join(shots, 'note-light.png'));
    await ui.emulateMedia({ colorScheme: null }); // Playwright's own light scheme off: the app's theme shows
    await ui.evaluate(() => window.api.setSettings({ theme: 'dark' }));
    await until(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await sleep(300);
    await windowShot(win, url('auto.html'), path.join(shots, 'note-dark.png'));
    await ui.evaluate(() => window.api.setSettings({ theme: 'light' }));
    await until(() => !matchMedia('(prefers-color-scheme: dark)').matches);

    await ui.click('#popup-note .open');
    await until(() => document.querySelectorAll('.tab').length === 2 && document.querySelector('.tab.active .title')?.textContent === 'Landing auto');
    s = await strip();
    check(`window: "Open it" opens it in a new tab in front: ${JSON.stringify(s.tabs.map((t) => t.title))}; the note is gone`, () => assert.ok(s.tabs[1].active && s.note === null));
    await closeOthers();
    await until(() => document.querySelector('#popup-note').hidden);

    // A click anywhere that opens another site (pop-under).
    await open(url('under.html'));
    s1 = await session(url('under.html'));
    await s1.waitFor(`document.readyState === 'complete'`);
    const focusBefore = await s1.evaluate('document.hasFocus()');
    n0 = landings();
    await clickIn(s1, '#area');
    await s1.waitFor(`document.title === 'Under: tried'`);
    await until(() => !document.querySelector('#popup-note').hidden);
    await sleep(800);
    s = await strip();
    const focusAfter = await s1.evaluate('document.hasFocus()');
    check(`window: a click anywhere that opens another site opens no tab (${s.tabs.length} tab, ${landings() - n0} requests); the clicked page stays in front ("${s.tabs[0].title}", focus ${focusBefore} -> ${focusAfter}); note: "${s.note}"`, () =>
      assert.ok(s.tabs.length === 1 && s.tabs[0].active && s.tabs[0].title === 'Under: tried' && focusAfter === focusBefore && landings() === n0 && s.note && s.noteTitle.endsWith('?under'))
    );
    s1.close();

    // Links to ad addresses.
    await open(url('ad.html'));
    s1 = await session(url('ad.html'));
    await s1.waitFor(`document.readyState === 'complete'`);
    await until(() => document.querySelector('#popup-note').hidden);
    n0 = landings();
    hits0 = adHits(site).length;
    await clickIn(s1, '#ad');
    await until(() => !document.querySelector('#popup-note').hidden);
    const adNote = (await strip()).noteTitle;
    await clickIn(s1, '#rule');
    await until(() => document.querySelector('#popup-note .what').title.endsWith('?rule'));
    await sleep(800);
    s = await strip();
    check(`window: links to ad addresses open no tab (${s.tabs.length} tab; ${adHits(site).length - hits0} requests to the ad hosts, ${landings() - n0} for the landing page); notes: ${adNote}, ${s.noteTitle}`, () =>
      assert.ok(s.tabs.length === 1 && landings() === n0 && adHits(site).length === hits0 && adNote.includes(AD) && s.noteTitle.includes(RULE))
    );
    s1.close();

    // Real links to another site: target=_blank, middle click, Ctrl+click.
    await open(url('links.html'));
    s1 = await session(url('links.html'));
    await s1.waitFor(`document.readyState === 'complete'`);
    await clickIn(s1, '#blank');
    await until(() => document.querySelectorAll('.tab').length === 2 && document.querySelector('.tab.active .title')?.textContent === 'Landing blank');
    let first = (await strip()).tabs[0].id;
    await ui.evaluate((id) => window.api.selectTab(id), first);
    await until(() => document.querySelector('.tab.active .title')?.textContent === 'Links');
    await clickIn(s1, '#plain', { button: 'middle' });
    await until(() => document.querySelectorAll('.tab').length === 3 && [...document.querySelectorAll('.tab .title')].some((t) => t.textContent === 'Landing plain'));
    await clickIn(s1, '#plain', { modifiers: 2 }); // Ctrl
    await until(() => document.querySelectorAll('.tab').length === 4 && [...document.querySelectorAll('.tab .title')].filter((t) => t.textContent === 'Landing plain').length === 2);
    s = await strip();
    check(`window: real links still open tabs: target=_blank in front, a middle click and Ctrl+click behind it: ${JSON.stringify(s.tabs.map((t) => `${t.title}${t.active ? ' (front)' : ''}`))}; no note`, () =>
      assert.ok(s.tabs.length === 4 && s.tabs[0].active && s.tabs[0].title === 'Links' && s.note === null)
    );
    s1.close();
    await closeOthers();

    // The shield off: all of them open.
    await open(url('under.html'));
    await ui.click('#shield');
    await until(() => document.querySelector('#shield').getAttribute('aria-pressed') === 'false');
    await sleep(1000);
    await open(url('auto.html'));
    await until(() => document.querySelectorAll('.tab').length === 2 && document.querySelector('.tab.active .title')?.textContent === 'Landing auto');
    await closeOthers();
    await open(url('under.html'));
    s1 = await session(url('under.html'));
    await s1.waitFor(`document.readyState === 'complete'`);
    await clickIn(s1, '#area');
    await until(() => document.querySelectorAll('.tab').length === 2 && document.querySelector('.tab.active .title')?.textContent === 'Landing under');
    s1.close();
    await closeOthers();
    await open(url('ad.html'));
    s1 = await session(url('ad.html'));
    await s1.waitFor(`document.readyState === 'complete'`);
    await clickIn(s1, '#ad');
    await until(() => document.querySelectorAll('.tab').length === 2 && document.querySelector('.tab.active .title')?.textContent === 'Landing ad');
    s = await strip();
    s1.close();
    check(`window: with the shield off all three open a tab (the last: ${JSON.stringify(s.tabs.map((t) => t.title))}), no note`, () => assert.ok(s.note === null));
    await closeOthers();
    await ui.click('#shield');
    await until(() => document.querySelector('#shield').getAttribute('aria-pressed') === 'true');
    await sleep(1000);

    // "Always allow on this site": the pop-up opens now, and from then on.
    await open(url('auto.html'));
    await until(() => !document.querySelector('#popup-note').hidden);
    await ui.click('#popup-note .allow');
    await until(() => document.querySelectorAll('.tab').length === 2 && document.querySelector('.tab.active .title')?.textContent === 'Landing auto');
    const saved = JSON.parse(fs.readFileSync(path.join(profile, 'adblock.json'), 'utf8'));
    await closeOthers();
    await ui.click('#reload');
    await until(() => document.querySelectorAll('.tab').length === 2 && document.querySelector('.tab.active .title')?.textContent === 'Landing auto');
    s = await strip();
    check(`window: "Always allow on this site" opens it and saves the site (adblock.json popups: ${JSON.stringify(saved.popups)}); after a reload the pop-up opens by itself (${s.tabs.length} tabs); screenshots: .proof/2.26/note-light.png, note-dark.png`, () =>
      assert.ok(saved.popups?.[0] === NEWS_HOST && s.tabs.length === 2 && ['note-light', 'note-dark'].every((f) => fs.existsSync(path.join(shots, `${f}.png`))))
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
    (r) => console.log(`Pop-up test: ${r.length} checks passed`),
    (e) => {
      console.error('Pop-up test FAILED:', e.stack);
      process.exit(1);
    }
  );
}
