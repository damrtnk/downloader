// 2.21: the video cards. The rules for file names and folders (no app; a
// default name drops the links in a page title); frames taken from a video's
// own bytes, never from YouTube (no app); then the window: each card shows a
// thumbnail (a playing video, a poster, a video in an iframe; streams the page
// never shows get a frame of their own, DRM keeps the placeholder), the
// length, the site's icon and the file name (made safe);
// the pencil renames before downloading and the saved file takes the name; a
// picked quality shows in the name and in the file; the bottom bar opens the
// download folder and clears the list; light and dark screenshots. Then the
// agent: download_video with a name and a folder.
//
// "Open the download folder" would open the system's file manager; with
// DOWNLOADER_NO_OPEN=1 the app only writes "[open-folder] <folder>" to stderr.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve, POSTER_RGB } from './fixtures.mjs';
import { connect, probe } from './mcp.test.mjs';
import { launch, windowShot } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { safeName, userName, resolveFolder, withoutLinks } from '../src/names.js';
import { frameThumb } from '../src/frames.js';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.21');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  // --- Names and folders, no app ---
  const cases = [
    ['Launch: "day" one? <final>|cut*', 'Launch day one final cut'],
    ['a/b\\c', 'a b c'],
    ['tab\there\nnewline', 'tab here newline'],
    ['CON', '_CON'],
    ['con.mp4', '_con.mp4'],
    ['lpt9', '_lpt9'],
    ['COM1 ', '_COM1'],
    ['  trailing dots...  ', 'trailing dots'],
    ['..', 'video'],
    ['.hidden', 'hidden'],
    ['???', 'video'],
    ['Žluťoučký kůň 🐎', 'Žluťoučký kůň 🐎'],
  ];
  const got = cases.map(([n]) => safeName(n));
  check(`names any file system takes: ${cases.map(([n], i) => `${JSON.stringify(n)} → ${JSON.stringify(got[i])}`).join(', ')}`, () =>
    assert.deepEqual(got, cases.map((c) => c[1]))
  );
  // Default names: the links in a page title go, and what they leave behind.
  const titles = [
    ["She survived the holocaust — and years later, she's voting for Hillary Clinton http://cnn.it/2dVb4Lm | By CNN | Facebook", "She survived the holocaust — and years later, she's voting for Hillary Clinton By CNN Facebook"],
    ['Launch day https://example.com/watch?v=1&t=2 final cut', 'Launch day final cut'],
    ['Demo (see https://example.com/a) — part 2', 'Demo (see) — part 2'],
    ['Watch: www.example.com/demo - Trailer', 'Watch - Trailer'],
    ['Short link cnn.it/2dVb4Lm here', 'Short link here'],
    ['Cut off at the end http', 'Cut off at the end'],
    ['Cut off at the end - https:', 'Cut off at the end'],
    ['Title | https://x.example | Site', 'Title Site'],
    ['Version 1.2 at example.com today', 'Version 1.2 at example.com today'],
    ['https://example.com/only-a-link', ''],
  ];
  const cleaned = titles.map(([t]) => safeName(withoutLinks(t), ''));
  check(`default names drop the links in a page title: ${titles.map(([t], i) => `${JSON.stringify(t)} → ${JSON.stringify(cleaned[i])}`).join(', ')}`, () =>
    assert.deepEqual(cleaned, titles.map((c) => c[1]))
  );
  const long = safeName('動画'.repeat(200));
  const emoji = safeName('🐎'.repeat(100));
  check(`a long name is cut to 200 bytes, never inside a character (${Buffer.byteLength(long)} bytes of CJK, ${Buffer.byteLength(emoji)} bytes of emoji, ${[...emoji].length} whole horses)`, () =>
    assert.ok(Buffer.byteLength(long) <= 200 && /^(動画)+動?$/.test(long) && Buffer.byteLength(emoji) <= 200 && /^(🐎)+$/u.test(emoji))
  );
  const typed = [userName('clip.mp4', '.mp4'), userName('clip.MP4', '.mp4'), userName('clip.webm', '.mp4'), userName('   ', '.mp4')];
  check(`a typed name keeps no doubled extension: ${typed.map((t) => JSON.stringify(t)).join(', ')}`, () => assert.deepEqual(typed, ['clip', 'clip', 'clip.webm', '']));
  const base = path.join(os.tmpdir(), 'dl-base');
  const folders = [resolveFolder('clips/new', base), resolveFolder('/abs/x', base), resolveFolder('~/Videos', base)];
  let escape = null;
  try {
    resolveFolder('../outside', base);
  } catch (e) {
    escape = e.message;
  }
  check(`folders: "clips/new" inside the download folder, an absolute one as given, "~/" at home; "../outside" refused ("${escape}")`, () =>
    assert.ok(folders[0] === path.join(base, 'clips/new') && folders[1] === path.resolve('/abs/x') && folders[2] === path.join(os.homedir(), 'Videos') && /leaves the download folder/.test(escape || ''))
  );

  // --- Frames from the video itself (frames.js), no app ---
  // An MP4 with its header at the end (no faststart), bigger than the 2 MB read.
  const ftmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-frames-'));
  const tail = path.join(ftmp, 'tail.mp4');
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25:duration=8', '-c:v', 'libx264', '-b:v', '6M', tail]);
  const asked = [];
  const fileNet = {
    text: async (u) => (asked.push(u), fs.readFileSync(new URL(u), 'utf8')),
    some: async (u, range, max) => {
      asked.push(u);
      const b = fs.readFileSync(new URL(u));
      const at = range ? range[0] : 0;
      const end = Math.min(range ? range[1] + 1 : b.length, at + max);
      return { body: b.subarray(at, end), total: b.length };
    },
  };
  const tailFrame = await frameThumb({ kind: 'file', url: `file://${tail}` }, fileNet);
  const jpeg = Buffer.from(tailFrame.split(',')[1], 'base64');
  const jpegWidth = jpeg.readUInt16BE(jpeg.indexOf(Buffer.from([0xff, 0xc0])) + 7);
  check(`a frame from a file whose header sits at its end (${(fs.statSync(tail).size / 1048576).toFixed(1)} MB, only its start and its header read): a ${jpegWidth} px JPEG of ${(jpeg.length / 1024).toFixed(1)} KB`, () =>
    assert.ok(tailFrame.startsWith('data:image/jpeg;base64,') && jpegWidth === 256 && jpeg.length > 1000)
  );
  asked.length = 0;
  const gv = 'https://rr1---sn-x.googlevideo.com/videoplayback?itag=18';
  const refused = await Promise.all(
    [{ kind: 'youtube', url: 'https://www.youtube.com/watch?v=x' }, { kind: 'file', url: gv }, { kind: 'hls', url: gv, qualities: [{ streamUrl: gv, height: 360 }] }, { kind: 'dash', url: 'https://a.example/m.mpd', qualities: [{ height: 360, reps: [{ parts: [{ uri: gv, range: null }] }] }] }].map((v) =>
      frameThumb(v, fileNet).then(() => 'made', (e) => e.message)
    )
  );
  check(`never a frame from YouTube or googlevideo.com: ${refused.map((r) => `"${r}"`).join(', ')}; ${asked.length} requests`, () =>
    assert.ok(refused.every((r) => /never/.test(r)) && asked.length === 0)
  );
  fs.rmSync(ftmp, { recursive: true, force: true });

  // --- The window ---
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  fs.mkdirSync(shots, { recursive: true });
  const site = await serve(fixtures);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-cards-'));
  const downloads = path.join(tmp, 'Downloads here'); // made by "open the download folder"
  const cardsUrl = `${site.url}cards/`;
  let app = null;
  let agent = null;
  try {
    app = await launch({ DOWNLOADER_DIR: downloads, DOWNLOADER_PROFILE: path.join(tmp, 'profile'), DOWNLOADER_NO_OPEN: '1' }, undefined, { log: true });
    const ui = app.ui;
    await ui.emulateMedia({ colorScheme: null });
    await ui.waitForSelector('#url');

    // Before anything is downloaded: the folder doesn't exist; the button makes and opens it.
    const existedBefore = fs.existsSync(downloads);
    await ui.click('#open-folder');
    for (let i = 0; i < 50 && !app.log.some((l) => l.startsWith('[open-folder]')); i++) await sleep(100);
    const opened = app.log.find((l) => l.startsWith('[open-folder]'));
    check(`the folder button opens the download folder, made when missing ("${opened?.replace(tmp, '…')}"; existed before: ${existedBefore}, after: ${fs.existsSync(downloads)})`, () =>
      assert.ok(!existedBefore && opened === `[open-folder] ${downloads}` && fs.statSync(downloads).isDirectory())
    );
    const clearOff = await ui.isDisabled('#clear-list');

    await ui.fill('#url', cardsUrl);
    await ui.press('#url', 'Enter');
    await ui.waitForFunction(() => document.querySelectorAll('.item').length === 3, null, { timeout: 15000 });
    await ui.click('#more summary');
    // Each card: its picture, the site's icon, the length and the name.
    const cards = () =>
      ui.evaluate(() =>
        [...document.querySelectorAll('.item')].map((e) => ({
          id: e.dataset.testid,
          name: e.querySelector('.name')?.innerText,
          len: e.querySelector('.len')?.innerText,
          shot: !!e.querySelector('img.shot')?.naturalWidth,
          icon: e.querySelector('.site img')?.naturalWidth || 0,
          site: e.querySelector('.site')?.title,
        }))
      );
    for (let i = 0; i < 100; i++) {
      const c = await cards();
      if (c.length === 3 && c.every((x) => x.shot && x.icon)) break;
      await sleep(200);
    }
    const shown = await cards();
    check(`3 cards, each with a thumbnail, the site's icon (${shown[0].icon} px), the length and the name made safe: ${shown.map((c) => `"${c.name}" ${c.len}`).join(', ')}`, () =>
      assert.ok(shown.length === 3 && shown.every((c) => c.shot && c.icon === 32 && c.len === '0:06' && c.name === 'Launch day one final cut.mp4' && c.site === '127.0.0.1'), JSON.stringify(shown))
    );
    // What the thumbnails show: the poster (one solid color), and frames of the others.
    const pixels = await ui.evaluate(() =>
      [...document.querySelectorAll('.item')].map((e) => {
        const img = e.querySelector('img.shot');
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const colors = new Set();
        for (let i = 0; i < d.length; i += 4 * 97) colors.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
        const mid = g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
        return { id: e.dataset.testid, colors: colors.size, mid: [mid[0], mid[1], mid[2]], width: c.width };
      })
    );
    const st = await ui.evaluate(() => window.api.state());
    const urlOf = (testid) => st.videos.find((v) => `video-${v.id}` === testid)?.url || '';
    const poster = pixels.find((p) => urlOf(p.id).endsWith('/clip.mp4'));
    const frames = pixels.filter((p) => !urlOf(p.id).endsWith('/clip.mp4'));
    check(`the paused video's thumbnail is its poster (middle pixel ${poster?.mid.join(',')}, poster ${POSTER_RGB.join(',')}); the playing one and the one in the iframe show frames (${frames.map((f) => `${f.colors} colors`).join(', ')}); ${pixels[0].width} px wide`, () =>
      assert.ok(
        poster && poster.mid.every((c, i) => Math.abs(c - POSTER_RGB[i]) < 40) && poster.colors <= 3 && frames.length === 2 && frames.every((f) => f.colors > 10) && pixels.every((p) => p.width <= 256),
        JSON.stringify(pixels)
      )
    );
    await windowShot(app, cardsUrl, path.join(shots, 'cards-light.png'));

    // Rename the main video: the field starts on the name; refused characters go.
    const card = (testid) => ui.locator(`[data-testid="${testid}"]`);
    const mainId = shown[0].id;
    const posterId = poster.id;
    await card(mainId).locator('button.edit').click();
    const field = card(mainId).locator('input[data-rename]');
    const start = await field.inputValue();
    const focused = await field.evaluate((el) => document.activeElement === el);
    await field.fill('My clip: take 2/final?');
    await windowShot(app, cardsUrl, path.join(shots, 'cards-rename-light.png'));
    await field.press('Enter');
    await card(mainId).locator('.name', { hasText: 'My clip' }).waitFor();
    const renamed = await card(mainId).locator('.name').innerText();
    check(`the pencil opens the name for editing (starts as "${start}", focused: ${focused}); "My clip: take 2/final?" + Enter shows "${renamed}"`, () =>
      assert.ok(start === 'Launch day one final cut' && focused && renamed === 'My clip take 2 final.mp4')
    );
    // Escape keeps the old name; a reserved Windows name is made safe.
    await card(posterId).locator('button.edit').click();
    await card(posterId).locator('input[data-rename]').fill('nope');
    await card(posterId).locator('input[data-rename]').press('Escape');
    const kept = await card(posterId).locator('.name').innerText();
    await card(posterId).locator('button.edit').click();
    await card(posterId).locator('input[data-rename]').fill('con');
    await card(posterId).locator('input[data-rename]').press('Enter');
    await card(posterId).locator('.name', { hasText: '_con' }).waitFor();
    const reserved = await card(posterId).locator('.name').innerText();
    check(`Escape keeps the name ("${kept}"); "con", a name Windows refuses, becomes "${reserved}"`, () =>
      assert.ok(kept === 'Launch day one final cut.mp4' && reserved === '_con.mp4')
    );

    // Download both: the files take the names on the cards.
    await card(mainId).locator('button.download').click();
    await card(posterId).locator('button.download').click();
    await card(mainId).locator('.dl.ok').waitFor({ timeout: 60000 });
    await card(posterId).locator('.dl.ok').waitFor({ timeout: 60000 });
    const savedMain = (await card(mainId).locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
    const savedPoster = (await card(posterId).locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
    const [pm, pp] = [probe(savedMain), probe(savedPoster)];
    check(`the saved files take the names: ${path.relative(tmp, savedMain)} (${pm.duration.toFixed(1)} s), ${path.relative(tmp, savedPoster)} (${pp.duration.toFixed(1)} s)`, () =>
      assert.ok(
        savedMain === path.join(downloads, 'My clip take 2 final.mp4') && savedPoster === path.join(downloads, '_con.mp4') && Math.abs(pm.duration - 6) < 0.5 && Math.abs(pp.duration - 6) < 0.5
      )
    );
    await windowShot(app, cardsUrl, path.join(shots, 'cards-saved-light.png'));

    // Dark.
    await ui.evaluate(() => window.api.setSettings({ theme: 'dark' }));
    await ui.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await sleep(300);
    await windowShot(app, cardsUrl, path.join(shots, 'cards-saved-dark.png'));
    const bg = await ui.evaluate(() => getComputedStyle(document.querySelector('.item')).backgroundColor);
    check(`dark: the cards turn dark (card background ${bg})`, () => assert.equal(bg, 'rgb(38, 38, 43)'));

    // Clear the list: the cards and the finished downloads go; the files stay.
    const clearOn = await ui.isEnabled('#clear-list');
    await ui.click('#clear-list');
    await ui.waitForFunction(() => document.querySelectorAll('.item').length === 0);
    const after = await ui.evaluate(() => ({ downloads: 0, others: document.querySelector('#others').hidden, empty: document.querySelector('#list').innerText, off: document.querySelector('#clear-list').disabled }));
    after.downloads = (await ui.evaluate(() => window.api.state())).downloads.length;
    check(`the trash button (off with nothing listed: ${clearOff}, on now: ${clearOn}) clears the cards and finished downloads ("${after.empty}", ${after.downloads} downloads left, then off: ${after.off}); the files stay (${[savedMain, savedPoster].every((f) => fs.existsSync(f))})`, () =>
      assert.ok(clearOff && clearOn && after.downloads === 0 && after.others && after.off && [savedMain, savedPoster].every((f) => fs.existsSync(f)))
    );
    await windowShot(app, cardsUrl, path.join(shots, 'cleared-dark.png'));

    // A video under a consent-like dialog the page's own hit test sees through
    // (pointer-events: none, magenta): the card never pictures the dialog (a
    // picture of it would be almost all magenta; the test video's color bars
    // have one magenta bar of seven); it gets a frame of the video's own instead.
    const coveredUrl = `${site.url}cards/covered.html`;
    await ui.fill('#url', coveredUrl);
    await ui.press('#url', 'Enter');
    const coveredPic = async () =>
      ui.evaluate(() => {
        const img = document.querySelector('#list .item img.shot');
        if (document.querySelectorAll('#list .item').length !== 1 || !img?.naturalWidth) return null;
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const set = new Set();
        let magenta = 0;
        let n = 0;
        for (let i = 0; i < d.length; i += 4 * 7, n++) {
          set.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
          if (d[i] > 180 && d[i + 1] < 90 && d[i + 2] > 180) magenta++;
        }
        return { colors: set.size, magenta: Math.round((100 * magenta) / n), width: c.width };
      });
    const tc = Date.now();
    let cp = null;
    for (let i = 0; i < 100 && !cp; i++) {
      await sleep(200);
      cp = await coveredPic();
    }
    const coveredLog = app.log.filter((l) => /\[thumbs\]/.test(l));
    await windowShot(app, coveredUrl, path.join(shots, 'cards-covered-dark.png'));
    check(`a video under a dialog the page's hit test sees through: the card shows a frame of the video, not the dialog (${cp ? `${cp.colors} colors, ${cp.magenta} % magenta, ${cp.width} px wide` : 'no picture'}; within ${((Date.now() - tc) / 1000).toFixed(1)} s)`, () =>
      assert.ok(cp && cp.colors > 10 && cp.magenta < 40 && cp.width <= 256, JSON.stringify({ cp, coveredLog }))
    );

    // A stream with two qualities: a quality other than the default shows in the name, and the file has it.
    await ui.fill('#url', site.url);
    await ui.press('#url', 'Enter');
    await ui.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    await ui.click('#more summary');
    // The streams the page fetches but never shows: a frame of their own
    // (frames.js, from the first segment), not the placeholder; the two with
    // DRM keep it.
    const indexCards = () =>
      ui.evaluate(() =>
        [...document.querySelectorAll('.item')].map((e) => {
          const img = e.querySelector('img.shot');
          let colors = 0;
          if (img?.naturalWidth) {
            const c = document.createElement('canvas');
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
            const g = c.getContext('2d');
            g.drawImage(img, 0, 0);
            const d = g.getImageData(0, 0, c.width, c.height).data;
            const set = new Set();
            for (let i = 0; i < d.length; i += 4 * 97) set.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
            colors = set.size;
          }
          return { meta: e.querySelector('.meta')?.innerText || '', drm: /DRM/.test(e.innerText), colors, width: img?.naturalWidth || 0, ph: !!e.querySelector('.ph') };
        })
      );
    const t0 = Date.now();
    let ic = [];
    for (let i = 0; i < 100; i++) {
      ic = await indexCards();
      if (ic.filter((c) => !c.drm).every((c) => c.colors)) break;
      await sleep(200);
    }
    const tookFrames = ((Date.now() - t0) / 1000).toFixed(1);
    const plain = ic.filter((c) => !c.drm);
    const drm = ic.filter((c) => c.drm);
    check(`streams the page never shows get a frame of their own: ${plain.length} cards with a picture (${plain.map((c) => `${c.colors} colors`).join(', ')}; within ${tookFrames} s), the ${drm.length} with DRM keep the placeholder`, () =>
      assert.ok(plain.length === 6 && plain.every((c) => c.colors > 10 && c.width <= 256 && !c.ph) && drm.length === 2 && drm.every((c) => c.ph && !c.width), JSON.stringify(ic))
    );
    const hls = ui.locator('.item', { hasText: 'Stream (HLS) · 2 qualities' });
    const before = await hls.locator('.name').innerText();
    await hls.locator('select').selectOption('360p');
    const withQ = await hls.locator('.name').innerText();
    await windowShot(app, site.url, path.join(shots, 'cards-index-dark.png'));
    await hls.locator('button.download').click();
    await hls.locator('.dl.ok').waitFor({ timeout: 60000 });
    const savedQ = (await hls.locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
    check(`picking 360p (default 720p) shows "${before}" → "${withQ}", and the file is ${path.basename(savedQ)} (${probe(savedQ).video?.height}p)`, () =>
      assert.ok(before === 'Test videos.mp4' && withQ === 'Test videos 360p.mp4' && path.basename(savedQ) === withQ && probe(savedQ).video?.height === 360)
    );
    await ui.evaluate(() => window.api.setSettings({ theme: 'light' }));
    await ui.waitForFunction(() => !matchMedia('(prefers-color-scheme: dark)').matches);
    await sleep(300);
    await windowShot(app, site.url, path.join(shots, 'cards-index-light.png'));
    await quit(app);
    app = null;

    // --- The agent ---
    agent = await connect();
    const { call } = agent;
    const videos = (await call('open_page', { url: cardsUrl, wait_seconds: 3 })).data.videos;
    const main = videos[0];
    check(`agent: list_videos gives each video's file name ("${main?.name}", "${main?.ext}") and no pictures (${Object.keys(main || {}).filter((k) => /thumb|icon/.test(k)).length} picture fields)`, () =>
      assert.ok(main?.name === 'Launch day one final cut' && main.ext === '.mp4' && !Object.keys(main).some((k) => /thumb|icon/.test(k)))
    );
    let dl = (await call('download_video', { video_id: main.id, name: 'Agent: "copy"?', folder: 'clips/new', wait_seconds: 60 })).data;
    const want = path.join(agent.downloads, 'clips', 'new', 'Agent copy.mp4');
    check(`agent: name "Agent: \\"copy\\"?" and folder "clips/new" save ${path.relative(agent.tmp, dl.file)} (folder made: ${dl.folder_created}; ${probe(dl.file).duration.toFixed(1)} s)`, () =>
      assert.ok(dl.state === 'done' && dl.file === want && dl.name === 'Agent copy.mp4' && dl.folder === path.dirname(want) && dl.folder_created === true && Math.abs(probe(dl.file).duration - 6) < 0.5, JSON.stringify(dl))
    );
    const abs = path.join(agent.tmp, 'An absolute folder');
    dl = (await call('download_video', { video_id: main.id, name: 'LPT1', folder: abs, wait_seconds: 60 })).data;
    check(`agent: name "LPT1" into a new absolute folder saves ${path.relative(agent.tmp, dl.file)}`, () => assert.ok(dl.state === 'done' && dl.file === path.join(abs, '_LPT1.mp4') && dl.folder_created === true));
    const bad = await call('download_video', { video_id: main.id, folder: '../outside' });
    check(`agent: a folder that climbs out of the download folder is refused: "${bad.data}"`, () => assert.ok(bad.isError && /leaves the download folder/.test(bad.data) && !fs.existsSync(path.join(agent.tmp, 'outside'))));
    check('screenshots: .proof/2.21/cards-{light,rename-light,saved-light,saved-dark,covered-dark,index-dark,index-light}.png, cleared-dark.png', () =>
      assert.ok(['cards-light', 'cards-rename-light', 'cards-saved-light', 'cards-saved-dark', 'cleared-dark', 'cards-covered-dark', 'cards-index-dark', 'cards-index-light'].every((f) => fs.existsSync(path.join(shots, `${f}.png`))))
    );
  } finally {
    if (agent) {
      await agent.client.close().catch(() => {});
      fs.rmSync(agent.tmp, { recursive: true, force: true });
    }
    if (app) await quit(app);
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => {
      console.log(`\n${r.length} checks passed.`);
      process.exit(0);
    },
    (e) => {
      console.error(e);
      process.exit(1);
    }
  );
}
