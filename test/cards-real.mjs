// The video cards on real pages (needs the internet; not in npm test): opens
// each page in the window, waits for its cards, and prints what the main card
// shows (thumbnail, site icon, length, file name); screenshots of the window
// in light and dark go to .proof/2.21/real-<n>-{light,dark}.png.
//   node test/cards-real.mjs                 the five pages of task 2.21 (from test/real-sites.json)
//   node test/cards-real.mjs <page-url> ...  any pages
// Add DOWNLOADER_APP=<app> for a built app.
// Like a person who scrolls to the video, it scrolls the page's biggest video
// into view after a few seconds (the hls.js demo has its player below the
// fold): a thumbnail is a picture of the video where the page shows it. It
// also declines a consent dialog if the page shows one ("Reject all",
// "Decline", also in a same-site iframe) and closes a sign-up pop-up, since
// a dialog over the video holds the thumbnail back, and presses play (sound
// off) on a video that waits for it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, windowShot, pageSession } from './gui.test.mjs';
import { quit } from './nav.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.21');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = JSON.parse(fs.readFileSync(path.join(root, 'test/real-sites.json'), 'utf8'));
const DEFAULT = ['YouTube (Blender Studio, Coffee Run)', 'hls.js demo (HLS)', 'dash.js sample (DASH)', 'w3schools (MP4 in a page)', 'Facebook (CNN)'];
const args = process.argv.slice(2);
const sites = args.length ? args.map((url) => list.find((s) => s.url === url) ?? { name: url, url }) : DEFAULT.map((n) => list.find((s) => s.name === n));
fs.mkdirSync(shots, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-cards-real-'));
const app = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile'), DOWNLOADER_NO_OPEN: '1' }, []);
const ui = app.ui;
await ui.emulateMedia({ colorScheme: null });
const main = () =>
  ui.evaluate(() => {
    const e = document.querySelector('#list .item');
    if (!e) return null;
    return {
      name: e.querySelector('.name')?.innerText,
      meta: e.querySelector('.meta')?.innerText,
      len: e.querySelector('.len')?.innerText || '',
      thumb: !!e.querySelector('img.shot')?.naturalWidth,
      icon: e.querySelector('.site img')?.naturalWidth ? 'yes' : e.querySelector('.site b, .site svg') ? 'letter' : 'no',
      site: e.querySelector('.site')?.title || '',
      cards: document.querySelectorAll('.item').length,
    };
  });
// What a person does to see the video: decline a consent dialog, scroll to the player.
const NUDGE = `(() => {
  // The page and its same-site iframes (a consent dialog often sits in one).
  const docs = [document, ...[...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument; } catch { return null; } }).filter(Boolean)];
  const all = (sel) => docs.flatMap((d) => [...d.querySelectorAll(sel)]);
  const no = all('button, [role=button], a').find((b) => /^\\s*(Reject all|Decline|Decline optional cookies)\\s*$/i.test(b.textContent || ''));
  if (no) no.click();
  // A sign-up pop-up over the video (Facebook): its close button.
  const close = all('[role=dialog] [aria-label=Close]')[0];
  if (!no && close) close.click();
  const v = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (v) v.scrollIntoView({ block: 'center' });
  // Press play, sound off, on a video that waits for it (w3schools, after the consent reload).
  if (v && v.paused && !no) { v.muted = true; v.play().catch(() => {}); }
  return !!v;
})()`;
async function nudge() {
  const at = await ui.evaluate(() => window.api.state().then((s) => s.url));
  const page = await pageSession(app.port, at);
  try {
    await Promise.race([page.evaluate(NUDGE), sleep(5000)]);
  } finally {
    page.close();
  }
}
const rows = [];
try {
  for (const [i, site] of sites.entries()) {
    console.log(`\n${site.name}  ${site.url}`);
    await ui.evaluate(() => window.api.setSettings({ theme: 'light' }));
    await ui.fill('#url', site.url);
    await ui.press('#url', 'Enter');
    // The page opens (the panel follows it), then up to 60 s for a card with a
    // thumbnail, its icon and its length.
    const prev = rows.length ? (await ui.evaluate(() => window.api.state().then((s) => s.url))) : null;
    for (let t = 0; t < 40 && prev && (await ui.evaluate(() => window.api.state().then((s) => s.url))) === prev; t++) await sleep(500);
    let m = null;
    const nudges = [5000, 12000, 20000, 30000, 40000];
    const start = Date.now();
    for (const end = start + 60000; Date.now() < end; ) {
      m = await main().catch(() => null);
      if (m && m.thumb && m.icon === 'yes' && m.len) break;
      if (nudges.length && Date.now() - start > nudges[0]) {
        nudges.shift();
        await nudge().catch(() => {});
      }
      await sleep(1000);
    }
    const url = await ui.evaluate(() => window.api.state().then((s) => s.url));
    const shotIn = (file) => Promise.race([windowShot(app, url, file), sleep(35000).then(() => { throw new Error('timed out'); })]);
    const n = String(i + 1).padStart(2, '0');
    await shotIn(path.join(shots, `real-${n}-light.png`)).catch((e) => console.log('  (no light screenshot:', e.message, ')'));
    await ui.evaluate(() => window.api.setSettings({ theme: 'dark' }));
    await ui.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await sleep(500);
    await shotIn(path.join(shots, `real-${n}-dark.png`)).catch((e) => console.log('  (no dark screenshot:', e.message, ')'));
    console.log(`  ${JSON.stringify(m)}`);
    rows.push({ site: site.name, cards: m?.cards ?? 0, thumbnail: m?.thumb ? 'yes' : 'no', icon: m?.icon || 'no', length: m?.len || '-', name: m?.name || '-' });
  }
} finally {
  await quit(app);
  fs.rmSync(tmp, { recursive: true, force: true });
}
const cols = ['site', 'cards', 'thumbnail', 'icon', 'length', 'name'];
console.log(`\nCards on real pages, ${new Date().toISOString().slice(0, 10)}:`);
console.log('\n| ' + cols.join(' | ') + ' |\n|' + cols.map(() => '---').join('|') + '|');
for (const r of rows) console.log('| ' + cols.map((c) => String(r[c]).replace(/\|/g, '/')).join(' | ') + ' |');
const ok = rows.filter((r) => r.thumbnail === 'yes' && r.icon !== 'no' && r.length !== '-' && r.name !== '-').length;
console.log(`\nComplete cards on ${ok} of ${rows.length} pages (icon "letter": the site has no icon of its own, so the card shows its first letter).`);
process.exit(0);
