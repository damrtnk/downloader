// 2.22: History. Without the app: the download history stays whole when
// several apps write it at once (four processes, no lost entry, never a broken
// file); the page history's rules (a search results page is a search, the
// same page twice a day is listed once, the switches, clearing the last hour,
// suggestions, the cap). Then the window and the agent on one settings folder:
// downloads from both show up in History (thumbnail, name, site, quality,
// size, date, "Agent") and in list_downloads; open, show in folder, remove,
// clear (asks first); a file deleted on disk shows as missing; pages and
// searches with title and time, the search box, a click opens, remove, clear
// the last hour and clear all; the address bar suggests from them; each switch
// off saves nothing new; all stays after a restart; the agent's browsing adds
// nothing to the pages. Screenshots in light and dark: .proof/2.22/.
//
// Opening a file or its folder would start the system's apps; with
// DOWNLOADER_NO_OPEN=1 the app only writes "[open-file] <path>" or
// "[show-file] <path>" to stderr.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { build, serve } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';
import { launch, windowShot, captureTarget, pageSession, waitForPage } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { DownloadHistory, PageHistory, MAX_PAGES } from '../src/history.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.22');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3600e3;

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-history-'));

  // --- The download history, four apps writing at once ---
  const shared = path.join(tmp, 'race', 'downloads.json');
  const writer = `import { DownloadHistory } from ${JSON.stringify(path.join(root, 'src/history.js'))};
    const h = new DownloadHistory(process.argv[1]);
    for (let i = 0; i < 40; i++) h.add({ file: '/x/' + process.argv[2] + '-' + i + '.mp4', name: process.argv[2] + '-' + i + '.mp4', by: process.argv[2] });
    process.exit(0);`;
  const t0 = Date.now();
  await Promise.all(
    ['a', 'b', 'c', 'd'].map(
      (who) =>
        new Promise((resolve, reject) => {
          const p = spawn(process.execPath, ['--input-type=module', '-e', writer, shared, who], { stdio: ['ignore', 'ignore', 'inherit'] });
          p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`writer ${who} exited ${code}`))));
        })
    )
  );
  const raced = JSON.parse(fs.readFileSync(shared, 'utf8'));
  const ids = new Set(raced.map((e) => e.id));
  const per = ['a', 'b', 'c', 'd'].map((w) => raced.filter((e) => e.by === w).length);
  check(`four apps adding 40 downloads each at the same time: ${raced.length} entries (${per.join('/')}), ${ids.size} different ids, the file reads whole, no lock left (${Date.now() - t0} ms)`, () =>
    assert.ok(raced.length === 160 && ids.size === 160 && per.every((n) => n === 40) && !fs.existsSync(`${shared}.lock`))
  );

  // --- The page history's rules ---
  const allow = { pages: true, searches: true };
  const pagesFile = path.join(tmp, 'rules', 'pages.json');
  const ph = new PageHistory(pagesFile, () => allow);
  ph.visit('https://example.com/a', 'A');
  ph.visit('https://duckduckgo.com/?q=cat+videos', 'cat videos at DuckDuckGo');
  ph.search('cat videos');
  ph.visit('https://example.com/b', '');
  ph.retitle('https://example.com/b', 'Page B');
  ph.visit('https://example.com/a', 'A again');
  ph.visit('about:blank', '');
  ph.visit('file:///etc/passwd', '');
  const kinds = ph.entries().entries.map((e) => (e.type === 'search' ? `search:${e.query}` : `${e.url}|${e.title}`));
  check(`a results page is a search, the same page or search twice a day is listed once at its latest time, only web pages: ${kinds.join(', ')}`, () =>
    assert.deepEqual(kinds, ['https://example.com/a|A again', 'https://example.com/b|Page B', 'search:cat videos'])
  );
  allow.pages = false;
  ph.visit('https://example.com/c', 'C');
  allow.searches = false;
  ph.search('dogs');
  ph.visit('https://duckduckgo.com/?q=dogs', '');
  allow.pages = allow.searches = true;
  check(`with "Remember pages" and "Remember searches" off nothing new is saved (${ph.entries().all} entries)`, () => assert.equal(ph.entries().all, 3));
  // Two older entries: 3 hours and 2 days ago.
  ph.list.push({ id: 'old1', type: 'page', url: 'https://example.com/old', title: 'Three hours ago', at: new Date(Date.now() - 3 * HOUR).toISOString() });
  ph.list.push({ id: 'old2', type: 'page', url: 'https://example.com/older', title: 'Two days ago', at: new Date(Date.now() - 48 * HOUR).toISOString() });
  const filtered = ph.entries({ filter: 'example older' }).entries.map((e) => e.title);
  const sug = ph.suggest('exa').map((e) => e.url);
  const sugSearch = ph.suggest('cat').map((e) => e.query || e.url);
  check(`the filter matches every word ("example older" → ${JSON.stringify(filtered)}); suggestions for "exa": ${sug.length} pages, newest first; for "cat": ${JSON.stringify(sugSearch)}`, () =>
    assert.ok(filtered.length === 1 && filtered[0] === 'Two days ago' && sug[0] === 'https://example.com/a' && sug.length === 4 && sugSearch[0] === 'cat videos')
  );
  const hourGone = ph.clear(HOUR);
  const left = ph.entries().entries.map((e) => e.id);
  check(`"Last hour" removes the ${hourGone} entries of the last hour and keeps the older ones (${left.join(', ')})`, () => assert.ok(hourGone === 3 && left.join() === 'old1,old2'));
  ph.clear(24 * HOUR);
  check(`"Last day" keeps the one from two days ago (${ph.entries().entries.map((e) => e.id).join()})`, () => assert.equal(ph.entries().entries.map((e) => e.id).join(), 'old2'));
  for (let i = 0; i < MAX_PAGES + 50; i++) ph.list.push({ id: `f${i}`, type: 'page', url: `https://site${i}.example/watch/${i}`, title: `Video number ${i}`, at: new Date(Date.now() - 60e3 - i * 1000).toISOString() });
  ph.visit('https://example.com/new', 'New');
  const s0 = performance.now();
  for (let i = 0; i < 20; i++) ph.suggest(['vid', 'site4', 'number 49', 'zzz'][i % 4]);
  const perKey = (performance.now() - s0) / 20;
  ph.save();
  const kb = fs.statSync(pagesFile).size / 1024;
  check(`the list stays small: at most ${MAX_PAGES} entries (${ph.list.length} after ${MAX_PAGES + 52}), ${kb.toFixed(0)} KB on disk; a suggestion over all of them takes ${perKey.toFixed(2)} ms`, () =>
    assert.ok(ph.list.length === MAX_PAGES && perKey < 15 && kb < 1500)
  );

  // --- The window and the agent ---
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  fs.mkdirSync(shots, { recursive: true });
  const site = await serve(fixtures);
  const cardsUrl = `${site.url}cards/`;
  const settingsFile = path.join(tmp, 'shared', 'settings.json');
  const historyFile = path.join(tmp, 'shared', 'downloads.json');
  const profile = path.join(tmp, 'window-profile');
  const winPages = path.join(profile, 'pages.json');
  const winDir = path.join(tmp, 'Window downloads');
  const agentDir = path.join(tmp, 'Agent downloads');
  const env = { DOWNLOADER_DIR: winDir, DOWNLOADER_SETTINGS: settingsFile, DOWNLOADER_PROFILE: profile, DOWNLOADER_NO_OPEN: '1' };
  // Pages opened earlier: 3 hours ago and 2 days ago.
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(
    winPages,
    JSON.stringify([
      { id: 'seed1', type: 'page', url: 'https://example.org/earlier', title: 'Earlier today (stand-in)', at: new Date(Date.now() - 3 * HOUR).toISOString() },
      { id: 'seed2', type: 'search', query: 'blender open movies', url: 'https://duckduckgo.com/?q=blender+open+movies', at: new Date(Date.now() - 48 * HOUR).toISOString() },
    ])
  );
  let win = null;
  let agent = null;
  let pageSes = null;
  const open = async () => {
    win = await launch(env, undefined, { log: true });
    await win.ui.emulateMedia({ colorScheme: null });
    await win.ui.waitForSelector('#url');
  };
  const ui = () => win.ui;
  const go = async (text) => {
    await ui().fill('#url', text);
    await ui().press('#url', 'Enter');
  };
  const theme = async (t) => {
    await ui().evaluate((x) => window.api.setSettings({ theme: x }), t);
    await ui().waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, t === 'dark');
    await sleep(300);
  };
  const openHistory = async (tab) => {
    if ((await ui().getAttribute('#open-history', 'aria-pressed')) !== 'true') await ui().click('#open-history');
    await ui().waitForSelector('#hist:not([hidden])');
    await ui().click(`#hist-tabs [data-tab="${tab}"]`);
    await ui().waitForSelector(`#hist-${tab}:not([hidden])`);
    await sleep(300);
  };
  const dlRows = () =>
    ui().evaluate(() =>
      [...document.querySelectorAll('#dl-list .hent')].map((e) => ({
        id: e.dataset.id,
        name: e.querySelector('.name').innerText,
        meta: [...e.querySelectorAll('.meta')].map((m) => m.innerText).join(' | '),
        thumb: !!e.querySelector('img.shot')?.naturalWidth,
        len: e.querySelector('.len')?.innerText || null,
        missing: e.classList.contains('missing'),
      }))
    );
  const pageRows = () =>
    ui().evaluate(() =>
      [...document.querySelectorAll('#pg-list .prow')].map((e) => ({ id: e.dataset.id, type: e.dataset.type, title: e.querySelector('.t').innerText, sub: e.querySelector('.u').innerText, time: e.querySelector('.time').innerText }))
    );
  const days = () => ui().evaluate(() => [...document.querySelectorAll('#pg-list .day')].map((d) => d.innerText));
  const waitFor = async (fn, what, timeout = 15000) => {
    for (const end = Date.now() + timeout; Date.now() < end; ) {
      const v = await fn();
      if (v) return v;
      await sleep(150);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const shot = (name, pageUrl) => windowShot(win, pageUrl, path.join(shots, name));
  const saved = () => JSON.parse(fs.readFileSync(historyFile, 'utf8'));
  const savedPages = () => JSON.parse(fs.readFileSync(winPages, 'utf8'));
  // DuckDuckGo answered by a stand-in, so no test needs the internet.
  const standIn = async (s) => {
    s.on(async (msg) => {
      if (msg.method !== 'Fetch.requestPaused') return;
      const u = new URL(msg.params.request.url);
      const q = u.searchParams.get('q') || '';
      const html =
        u.host === 'duckduckgo.com'
          ? `<!DOCTYPE html><title>${q} at DuckDuckGo</title><body style="font-family:sans-serif"><p>Stand-in for DuckDuckGo's results for <b>${q}</b></p></body>`
          : `<!DOCTYPE html><title>Elsewhere (stand-in)</title><body style="font-family:sans-serif"><h1>Stand-in page for ${u.href}</h1></body>`;
      await s.send('Fetch.fulfillRequest', { requestId: msg.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }], body: Buffer.from(html).toString('base64') }).catch(() => {});
    });
    await s.send('Fetch.enable', { patterns: [{ urlPattern: 'https://duckduckgo.com/*' }, { urlPattern: 'https://example.org/*' }] });
  };

  try {
    await open();
    // The window downloads two videos of the cards page (thumbnails from their cards).
    await go(cardsUrl);
    await ui().waitForFunction(() => document.querySelectorAll('.item').length === 3, null, { timeout: 15000 });
    await ui().click('#more summary');
    await waitFor(() => ui().evaluate(() => [...document.querySelectorAll('.item img.shot')].filter((i) => i.naturalWidth).length === 3), 'the cards\' thumbnails');
    const buttons = ui().locator('.item button.download');
    await buttons.nth(0).click();
    await ui().waitForSelector('#list .dl.ok', { timeout: 60000 });
    await buttons.nth(1).click();
    await waitFor(() => ui().evaluate(() => document.querySelectorAll('.dl.ok').length === 2), 'two saved downloads', 60000);

    // The agent, at the same time as the window, on the same settings folder.
    agent = await connect({ DOWNLOADER_DIR: agentDir, DOWNLOADER_SETTINGS: settingsFile });
    const videos = (await agent.call('open_page', { url: site.url, wait_seconds: 3 })).data.videos;
    const hls = videos.find((v) => v.kind === 'hls' && v.qualities?.join() === '720p,360p');
    const adl = (await agent.call('download_video', { video_id: hls.id, quality: '720p', name: 'Agent clip', wait_seconds: 60 })).data;
    let listed = (await agent.call('list_downloads')).data;
    for (let i = 0; i < 20 && !listed.downloads[0]?.duration_s; i++) {
      await sleep(250);
      listed = (await agent.call('list_downloads')).data;
    }
    const top = listed.downloads.map((d) => `${d.name} (${d.by}, ${d.quality ?? 'no quality'}, ${d.size_mb} MB, ${d.duration_s} s, exists ${d.exists})`);
    check(`list_downloads: newest first, the agent's and the window's, with paths: ${top.join('; ')}`, () =>
      assert.ok(
        listed.history_on === true &&
          listed.downloads.length === 3 &&
          listed.downloads[0].file === adl.file &&
          listed.downloads[0].by === 'agent' &&
          listed.downloads[0].quality === '720p' &&
          listed.downloads[0].duration_s === 6 &&
          listed.downloads.slice(1).every((d) => d.by === 'window' && path.dirname(d.file) === winDir && d.exists && d.site === new URL(site.url).host && d.page_url === cardsUrl) &&
          listed.downloads.every((d) => d.size_mb > 0 && Date.parse(d.finished_at) > Date.now() - 300e3),
        JSON.stringify(listed, null, 1)
      )
    );

    // The window's History shows all three (the agent's within a second or two).
    await openHistory('downloads');
    const rows = await waitFor(async () => {
      const r = await dlRows();
      return r.length === 3 && r.every((x) => x.thumb) && r;
    }, 'three history entries with thumbnails');
    check(`History in the window: ${rows.map((r) => `"${r.name}" [${r.meta}] ${r.len ?? ''}`).join('; ')}; each with a thumbnail`, () =>
      assert.ok(
        rows[0].name === 'Agent clip.mp4' && /Agent/.test(rows[0].meta) && /720p/.test(rows[0].meta) && /Today/.test(rows[0].meta) && rows.slice(1).every((r) => /^Launch day one final cut/.test(r.name) && !/Agent/.test(r.meta) && /MB/.test(r.meta)) && rows[0].len === '0:06',
        JSON.stringify(rows)
      )
    );
    await theme('light');
    await shot('history-downloads-light.png', site.url);
    await theme('dark');
    await shot('history-downloads-dark.png', site.url);

    // A click opens the file; the folder button shows it in its folder.
    const winFile = saved().find((e) => e.by === 'window').file;
    await ui().locator('.hent').nth(1).locator('.hmain').click();
    await ui().locator('.hent').nth(1).locator('[data-act="show"]').click();
    await waitFor(() => win.log.some((l) => l.startsWith('[show-file]')), 'show in folder');
    const opened = win.log.filter((l) => /^\[(open|show)-file\]/.test(l));
    const second = saved()[1].file;
    check(`a click opens the file, the folder button shows it in its folder: ${opened.map((l) => l.replace(tmp, '…')).join(' | ')}`, () =>
      assert.deepEqual(opened, [`[open-file] ${second}`, `[show-file] ${second}`])
    );

    // A file deleted on disk shows as missing (and can't be opened).
    fs.rmSync(winFile);
    await ui().click('#hist-back');
    await openHistory('downloads');
    const missing = await waitFor(async () => (await dlRows()).find((r) => r.missing), 'the missing entry');
    check(`a file deleted on disk shows as missing: "${missing.name}" [${missing.meta}]`, () => assert.ok(/Missing/.test(missing.meta) && missing.name.startsWith('Launch day')));
    await shot('history-missing-dark.png', site.url);

    // Remove one entry: gone from the list and the file; the file on disk stays.
    const agentEntry = rows[0];
    await ui().locator(`.hent[data-id="${agentEntry.id}"] [data-act="remove"]`).click();
    await waitFor(async () => (await dlRows()).length === 2, 'the removed entry to go');
    check(`remove takes one entry out (${saved().length} left in the shared file), the file stays on disk (${fs.existsSync(adl.file)})`, () =>
      assert.ok(saved().length === 2 && !saved().some((e) => e.id === agentEntry.id) && fs.existsSync(adl.file))
    );

    // --- Pages and searches ---
    await ui().click('#hist-back');
    pageSes = await pageSession(win.port, site.url);
    await standIn(pageSes);
    await go('nasa launch video');
    await waitForPage(win.port, (u) => u.startsWith('https://duckduckgo.com/'));
    await go(site.url);
    await ui().waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    await openHistory('pages');
    const pg = await waitFor(async () => {
      const r = await pageRows();
      return r.length === 5 && r;
    }, 'five pages and searches');
    const dayList = await days();
    check(`Pages: newest first, grouped by day (${dayList.join(', ')}), with title, address and time: ${pg.map((r) => `${r.type} "${r.title}" ${r.sub} ${r.time}`).join('; ')}`, () =>
      assert.ok(
        pg[0].title === 'Test videos' &&
          pg[1].type === 'search' &&
          pg[1].title === 'nasa launch video' &&
          pg[2].title === 'Launch: "day" one? <final>|cut*' &&
          pg[2].sub === `${new URL(site.url).host}/cards` &&
          pg[3].title === 'Earlier today (stand-in)' &&
          pg[4].title === 'blender open movies' &&
          pg.every((r) => /^\d{1,2}:\d\d [AP]M$/.test(r.time)) &&
          dayList[0] === 'Today' &&
          dayList.length >= 2,
        JSON.stringify({ pg, dayList })
      )
    );
    await theme('light');
    await shot('history-pages-light.png', site.url);
    await theme('dark');
    await shot('history-pages-dark.png', site.url);

    // The search box filters.
    await ui().fill('#pg-filter', 'launch');
    const found = await waitFor(async () => {
      const r = await pageRows();
      return r.length === 2 && r;
    }, 'the filter');
    check(`the search box filters: "launch" → ${found.map((r) => `"${r.title}"`).join(', ')}`, () => assert.ok(found[0].title === 'nasa launch video' && found[1].title.startsWith('Launch')));
    await shot('history-pages-filter-dark.png', site.url);

    // A click opens the page; a search runs again.
    await ui().locator('.prow', { hasText: 'nasa launch video' }).click();
    const again = await waitForPage(win.port, (u) => u.startsWith('https://duckduckgo.com/'));
    await ui().fill('#pg-filter', '');
    await ui().locator('.prow', { hasText: 'Launch:' }).click();
    const reopened = await waitForPage(win.port, (u) => u === cardsUrl);
    check(`a click opens the page (${reopened}); a search runs again (${again})`, () => assert.ok(again === 'https://duckduckgo.com/?q=nasa+launch+video' && reopened === cardsUrl));

    // Remove one.
    await waitFor(async () => (await pageRows())[0]?.title.startsWith('Launch:'), 'the reopened page on top');
    const before = await pageRows();
    const victim = before.find((r) => r.title === 'Test videos');
    await ui().locator(`.prow[data-id="${victim.id}"]`).hover();
    await ui().locator(`.prow[data-id="${victim.id}"] .x`).click();
    await waitFor(async () => (await pageRows()).length === before.length - 1, 'the removed page to go');
    await sleep(700); // written half a second after a change
    check(`remove takes one page out ("${victim.title}"; ${savedPages().length} left in pages.json)`, () => assert.ok(!savedPages().some((e) => e.id === victim.id) && savedPages().length === before.length - 1));

    // --- Suggestions in the address bar ---
    await ui().click('#hist-back');
    await go('example.org/elsewhere');
    await waitForPage(win.port, (u) => u === 'https://example.org/elsewhere');
    await ui().click('#url');
    await ui().fill('#url', '');
    await ui().type('#url', 'launch', { delay: 40 });
    const popupUrl = await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${win.port}/json/list`)).json();
      return targets.find((t) => t.url.endsWith('/ui/suggest.html'))?.url;
    }, 'the suggestions view');
    const pop = await pageSession(win.port, popupUrl);
    // Playwright puts its light scheme on every page it knows; the popup's own must show.
    await win.browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith('/ui/suggest.html'))?.emulateMedia({ colorScheme: null });
    const sugg = await pop.waitFor("document.querySelectorAll('.row').length >= 2 && [...document.querySelectorAll('.row')].map((r) => r.dataset.type + ': ' + r.querySelector('.t').innerText)");
    await ui().press('#url', 'ArrowDown');
    await pop.waitFor("document.querySelector('.row.sel') !== null");
    const suggShot = async (name) => {
      const r = await ui().evaluate(() => {
        const b = document.querySelector('#url').getBoundingClientRect();
        return { x: b.left, y: b.bottom };
      });
      const base = path.join(os.tmpdir(), `sugg-base-${process.pid}.png`);
      const pic = path.join(os.tmpdir(), `sugg-pop-${process.pid}.png`);
      await windowShot(win, (await (await fetch(`http://127.0.0.1:${win.port}/json/list`)).json()).find((t) => t.type === 'page' && /^https?:/.test(t.url)).url, base);
      fs.writeFileSync(pic, await captureTarget(win.port, popupUrl));
      execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', base, '-i', pic, '-filter_complex', `overlay=${Math.round(r.x) - 14}:${Math.round(r.y) - 10}`, '-frames:v', '1', path.join(shots, name)]);
      fs.rmSync(base);
      fs.rmSync(pic);
    };
    await suggShot('suggestions-dark.png');
    await theme('light');
    await pop.waitFor("!matchMedia('(prefers-color-scheme: dark)').matches");
    await suggShot('suggestions-light.png');
    await ui().press('#url', 'Enter');
    const fromSugg = await waitForPage(win.port, (u) => u === cardsUrl);
    pop.close();
    check(`typing "launch" in the address bar suggests from History (${sugg.join('; ')}); ↓ and Enter open the first (${fromSugg})`, () =>
      assert.ok(sugg[0].startsWith('page: Launch') && sugg.includes('search: nasa launch video') && sugg.length === 2, JSON.stringify(sugg))
    );

    // --- Clear the last hour (asks first; Cancel keeps everything), then all ---
    await openHistory('pages');
    const n0 = (await pageRows()).length;
    await ui().click('#pg-clear [data-span="hour"]');
    await ui().waitForSelector('#confirm:not([hidden])');
    const question = await ui().innerText('#confirm-title');
    await shot('confirm-light.png', site.url);
    await ui().click('#confirm-no');
    const n1 = (await pageRows()).length;
    await ui().click('#pg-clear [data-span="hour"]');
    await ui().click('#confirm-yes');
    const afterHour = await waitFor(async () => {
      const r = await pageRows();
      return r.length < n0 && r;
    }, 'the last hour to go');
    check(`"Last hour" asks first ("${question}"; Cancel keeps all ${n1} of ${n0}), then leaves the older ones: ${afterHour.map((r) => `"${r.title}"`).join(', ')}`, () =>
      assert.ok(n1 === n0 && afterHour.length === 2 && afterHour[0].title === 'Earlier today (stand-in)' && afterHour[1].title === 'blender open movies')
    );
    await theme('dark');
    await ui().click('#pg-clear [data-span="all"]');
    await ui().waitForSelector('#confirm:not([hidden])');
    await shot('confirm-dark.png', site.url);
    await ui().click('#confirm-yes');
    await waitFor(async () => (await pageRows()).length === 0, 'all pages to go');
    await sleep(700);
    check(`"Clear all" (asks first) empties the pages (${savedPages().length} in pages.json)`, () => assert.equal(savedPages().length, 0));

    // Clear all downloads (asks first): the files stay.
    await ui().click('#hist-tabs [data-tab="downloads"]');
    await ui().click('#dl-clear');
    await ui().waitForSelector('#confirm:not([hidden])');
    const dq = await ui().innerText('#confirm-text');
    await ui().click('#confirm-yes');
    await waitFor(async () => (await dlRows()).length === 0, 'the downloads to go');
    check(`"Clear all" downloads asks first ("${dq}"), then the list is empty (${saved().length}); the files stay (${fs.existsSync(adl.file)})`, () => assert.ok(saved().length === 0 && fs.existsSync(adl.file)));
    await shot('history-empty-dark.png', site.url);

    // Pages again, for the restart.
    await ui().click('#hist-back');
    await go(cardsUrl);
    await ui().waitForFunction(() => document.querySelector('.item button.download:not([disabled])'), null, { timeout: 30000 });
    await ui().locator('.item button.download').first().click();
    await waitFor(() => saved().length === 1, 'a download after the clear', 60000);
    await go('restart words');
    await waitForPage(win.port, (u) => u.startsWith('https://duckduckgo.com/?q=restart'));
    pageSes.close();
    pageSes = null;
    await quit(win);
    win = null;

    // --- After a restart ---
    await open();
    await openHistory('pages');
    const kept = await waitFor(async () => {
      const r = await pageRows();
      return r.length === 2 && r;
    }, 'the pages after a restart');
    await ui().click('#hist-tabs [data-tab="downloads"]');
    const keptDl = await waitFor(async () => {
      const r = await dlRows();
      return r.length === 1 && r[0].thumb && r;
    }, 'the download after a restart');
    check(`after a restart History still has the download ("${keptDl[0].name}") and the pages (${kept.map((r) => `${r.type} "${r.title}"`).join(', ')})`, () =>
      assert.ok(keptDl[0].name.startsWith('Launch day') && kept[0].type === 'search' && kept[0].title === 'restart words' && kept[1].title.startsWith('Launch'))
    );

    // --- The switches off: nothing new is saved ---
    await ui().click('#hist-back');
    await go(site.url);
    await ui().waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    pageSes = await pageSession(win.port, site.url);
    await standIn(pageSes);
    await ui().click('#open-settings');
    await ui().waitForSelector('#settings:not([hidden])');
    await ui().locator('#card-history').scrollIntoViewIfNeeded();
    await shot('settings-history-dark.png', site.url);
    for (const k of ['history', 'pages', 'searches']) await ui().click(`label:has(#${k})`);
    await waitFor(() => {
      const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      return s.history === false && s.pages === false && s.searches === false;
    }, 'the switches saved');
    await sleep(700); // the visit above is written half a second after it
    const pagesBefore = fs.readFileSync(winPages, 'utf8');
    await ui().click('#settings-back');
    await ui().locator('#list .item button.download').click();
    await ui().waitForSelector('#list .dl.ok', { timeout: 60000 });
    await go(cardsUrl);
    await ui().waitForFunction(() => document.querySelector('.item'), null, { timeout: 30000 });
    await go('switched off words');
    await waitForPage(win.port, (u) => u.startsWith('https://duckduckgo.com/?q=switched'));
    const aOff = (await agent.call('download_video', { video_id: hls.id, wait_seconds: 60 })).data;
    await sleep(1200);
    await ui().click('#open-history');
    await ui().waitForSelector('#hist:not([hidden])');
    const offNote = await ui().isVisible('#dl-off');
    check(`with the three switches off, a page, a search and two downloads (window and agent, ${aOff.state}) add nothing: ${saved().length} download, pages.json unchanged (${fs.readFileSync(winPages, 'utf8') === pagesBefore}); History says it is off (${offNote})`, () =>
      assert.ok(saved().length === 1 && fs.readFileSync(winPages, 'utf8') === pagesBefore && offNote && aOff.state === 'done')
    );
    await theme('light');
    await shot('history-off-light.png', 'https://duckduckgo.com/?q=switched');
    if (pageSes) pageSes.close();
    pageSes = null;
    await quit(win);
    win = null;
    await agent.client.close().catch(() => {});
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    agent = null;

    // --- The agent's browsing is not the person's ---
    // Even on the window's own profile folder, with every switch on.
    fs.writeFileSync(settingsFile, JSON.stringify({ history: true, pages: true, searches: true }));
    const pagesNow = fs.readFileSync(winPages, 'utf8');
    agent = await connect({ DOWNLOADER_DIR: agentDir, DOWNLOADER_SETTINGS: settingsFile, DOWNLOADER_PROFILE: profile });
    await agent.call('open_page', { url: cardsUrl, wait_seconds: 1 });
    await agent.call('open_page', { url: site.url, wait_seconds: 1 });
    await agent.client.close().catch(() => {});
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    agent = null;
    await sleep(500);
    check(`the agent opens two pages on the window's own profile with every switch on: pages.json unchanged (${fs.readFileSync(winPages, 'utf8') === pagesNow})`, () => assert.equal(fs.readFileSync(winPages, 'utf8'), pagesNow));
    check('screenshots: .proof/2.22/history-{downloads,pages}-{light,dark}.png, suggestions-{light,dark}.png, confirm-{light,dark}.png, history-missing-dark.png, history-pages-filter-dark.png, history-empty-dark.png, settings-history-dark.png, history-off-light.png', () =>
      assert.ok(['history-downloads-light', 'history-downloads-dark', 'history-pages-light', 'history-pages-dark', 'suggestions-light', 'suggestions-dark', 'confirm-light', 'confirm-dark'].every((f) => fs.existsSync(path.join(shots, `${f}.png`))))
    );
  } finally {
    pageSes?.close();
    if (agent) await agent.client.close().catch(() => {});
    if (win) await quit(win);
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().then(
    (r) => (console.log(`${r.length} checks passed`), process.exit(0)),
    (e) => (console.error(e), process.exit(1))
  );
}
