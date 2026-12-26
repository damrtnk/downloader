// 2.27: the real youtube.com in the window, the way a person moves around it
// (needs the internet; not in npm test). Four rounds of five visits: search
// and click a result, click a recommended video, Back, Forward, Reload (F5).
// Each visit must play the main video (its currentTime advances while no ad
// shows; a Skip button is pressed like a person would); a visit where an ad
// shows counts as a pre-roll. At the end: how many played, how many had an
// ad, and the app's stderr lines with "Script failed to execute" or
// MaxListenersExceededWarning (the late scriptlets of before 2.27).
//
//   node test/youtube-visits.mjs [rounds]      (default 4 rounds = 20 visits)
//   DOWNLOADER_APP=<app> for a built app. Screenshots: .proof/2.27/visits/.
// The ad hosts are not mapped to this machine here (unlike the tests), so the
// ads YouTube sends are the real ones.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, pageSession } from './gui.test.mjs';
import { quit } from './nav.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.27', 'visits');
const rounds = Number(process.argv[2] || 4);
const QUERIES = ['blender open movie', 'nasa launch', 'lofi piano', 'how a cpu works', 'chess endgame'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const YT = 'https://www.youtube.com';

fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-visits-'));
const app = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') }, [], { log: true });
const ui = app.ui;
const session = async () => {
  for (let i = 0; ; i++) {
    try {
      return await pageSession(app.port, YT);
    } catch (e) {
      if (i > 40) throw e;
      await sleep(250);
    }
  }
};
// Every call gets a fresh DevTools session (a reload may drop the old one).
const inPage = async (expression) => {
  const s = await session();
  try {
    return await s.evaluate(expression);
  } finally {
    s.close();
  }
};
const mouse = async (x, y) => {
  const s = await session();
  try {
    for (const [type, extra] of [['mouseMoved', {}], ['mousePressed', { button: 'left', clickCount: 1 }], ['mouseReleased', { button: 'left', clickCount: 1 }]]) await s.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
  } finally {
    s.close();
  }
};
// Clicks the first visible element the expression finds (scrolled into view first).
const clickIn = async (find) => {
  const at = await inPage(`(() => { const a = ${find}; if (!a) return null; a.scrollIntoView({ block: 'center' }); return true; })()`);
  if (!at) return null;
  await sleep(600);
  const r = await inPage(`(() => { const a = ${find}; const b = a.getBoundingClientRect(); return { x: b.left + Math.min(40, b.width / 2), y: b.top + b.height / 2, href: a.href || a.closest('a')?.href || '' }; })()`);
  await mouse(r.x, r.y);
  return r.href;
};
const STATE = `(() => { const p = document.querySelector('#movie_player'); const v = p && p.querySelector('video'); return { url: location.href, doc: performance.timeOrigin, t: v ? v.currentTime : null, paused: v ? v.paused : null, ad: !!(p && p.classList.contains('ad-showing')), skip: !!document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern') }; })()`;

// One visit: watch the player up to 75 s; done when the main video's time has
// moved on by 3 s while no ad shows. arrived(state): the visit's page is the
// one showing (another video, or a new document after a reload).
async function watch(label, arrived) {
  let ad = false;
  let base = null;
  let last = null;
  const start = Date.now();
  while (Date.now() - start < 75000) {
    await sleep(1000);
    last = await inPage(STATE).catch(() => null);
    if (!last || !/\/watch\?v=/.test(last.url) || !arrived(last)) continue;
    if (last.ad) {
      ad = true;
      base = null;
      if (last.skip) await inPage(`document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern')?.click()`).catch(() => {});
      continue;
    }
    if (last.t == null) continue;
    // The player can still show the last page's time for a moment (a live stream's is hours): start again from a lower one.
    if (base == null || last.t < base) base = last.t;
    else if (last.t - base >= 3) return { label, plays: true, ad, url: last.url, t: last.t, secs: Math.round((Date.now() - start) / 1000) };
  }
  return { label, plays: false, ad, url: last?.url, t: last?.t, paused: last?.paused, secs: Math.round((Date.now() - start) / 1000) };
}

const visits = [];
const done = async (v) => {
  visits.push(v);
  const n = visits.length;
  console.log(`${String(n).padStart(2)} ${v.label.padEnd(12)} ${v.plays ? 'plays' : 'STUCK'} ${v.ad ? 'ad   ' : 'no ad'} ${String(v.secs).padStart(3)} s  t=${v.t?.toFixed(1)}  ${v.url ?? ''}`);
  const s = await session();
  const png = await s.send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
  s.close();
  if (png) fs.writeFileSync(path.join(shots, `${String(n).padStart(2, '0')}-${v.label}.png`), Buffer.from(png.data, 'base64'));
};

try {
  await ui.waitForSelector('#url');
  await ui.fill('#url', YT + '/');
  await ui.press('#url', 'Enter');
  await sleep(6000);
  // The EU consent page or dialog: "Reject all", like a person would.
  const consent = await inPage(`(() => { const b = [...document.querySelectorAll('button')].find((b) => /reject all/i.test(b.textContent)); if (b) { b.click(); return true; } return false; })()`).catch(() => false);
  if (consent) await sleep(4000);
  for (let r = 0; r < rounds; r++) {
    // 1. Search and click a result.
    if (!(await inPage('location.pathname')).startsWith('/results')) {
      const s = await session();
      await s.evaluate(`(() => { const i = document.querySelector('input[name=search_query]'); i.focus(); i.select(); })()`);
      for (const ch of QUERIES[r % QUERIES.length]) await s.send('Input.dispatchKeyEvent', { type: 'char', text: ch });
      await s.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      s.close();
    }
    const result = `[...document.querySelectorAll('ytd-video-renderer a#video-title, ytd-video-renderer a#thumbnail')].find((a) => a.href && a.href.includes('/watch?v=') && a.offsetParent)`;
    await (await session()).waitFor(`!!(${result})`, 20000).catch(() => {});
    await sleep(1500);
    let before = await inPage(STATE).catch(() => null);
    const vid = (u) => (u ? new URL(u).searchParams.get('v') : null);
    const other = (b) => (st) => vid(st.url) !== vid(b?.url);
    await clickIn(result);
    await done(await watch('search', other(before)));
    const first = visits.at(-1).url;
    // 2. A recommended video.
    const rec = `[...document.querySelectorAll('#secondary a[href*="/watch?v="], #related a[href*="/watch?v="]')].find((a) => a.offsetParent && !a.href.includes(new URLSearchParams(location.search).get('v')) && a.getBoundingClientRect().width > 60)`;
    await (await session()).waitFor(`!!(${rec})`, 20000).catch(() => {});
    before = await inPage(STATE).catch(() => null);
    await clickIn(rec);
    await done(await watch('recommended', other(before)));
    const second = visits.at(-1).url;
    // 3. Back, 4. Forward, 5. Reload: the window's own buttons.
    await ui.click('#back');
    await done(await watch('back', (st) => vid(st.url) === vid(first)));
    await ui.click('#forward');
    await done(await watch('forward', (st) => vid(st.url) === vid(second)));
    before = await inPage(STATE).catch(() => null);
    await ui.click('#reload');
    await done(await watch('reload', (st) => st.doc !== before?.doc));
    // Home, for the next round's search.
    await inPage(`document.querySelector('a#logo')?.click()`).catch(() => {});
    await sleep(3000);
  }
} catch (e) {
  console.log('ERROR', e.message);
} finally {
  await quit(app);
  fs.rmSync(tmp, { recursive: true, force: true });
}
const failed = app.log.filter((l) => /Script failed to execute/.test(l)).length;
const listeners = app.log.filter((l) => /MaxListenersExceeded/.test(l)).length;
console.log(`\n${new Date().toISOString().slice(0, 10)}: ${visits.filter((v) => v.plays).length} of ${visits.length} visits played; ${visits.filter((v) => v.ad).length} with an ad; stderr: ${failed} "Script failed to execute", ${listeners} MaxListenersExceededWarning`);
process.exit(visits.length === rounds * 5 && visits.every((v) => v.plays) && !failed && !listeners ? 0 : 1);
