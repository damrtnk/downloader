// Drives the window the way a person does: type an address, see the found
// videos in the panel, press Download, see it saved.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';
import { build, serve, BUILT_APP, HOST_RULES, AD_HOSTS } from './fixtures.mjs';
import { probe } from './mcp.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proof = path.join(root, '.proof');

// The window's UI and the page view are separate surfaces: capture both and
// put the page under the top bar (and the bookmarks bar, when it shows), like
// on screen. The bundled ffmpeg joins them, so this works on every system (the
// release workflow uses it too).
export async function windowShot(app, pageUrl, file) {
  const a = path.join(os.tmpdir(), `ui-${process.pid}.png`);
  const b = path.join(os.tmpdir(), `page-${process.pid}.png`);
  await app.ui.screenshot({ path: a, scale: 'css' });
  fs.writeFileSync(b, await captureTarget(app.port, pageUrl));
  const top = Math.round(await app.ui.evaluate(() => document.querySelector('#panel').getBoundingClientRect().top));
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', a, '-i', b, '-filter_complex', `overlay=0:${top}`, '-frames:v', '1', file]);
  fs.rmSync(a);
  fs.rmSync(b);
}

// The page view lives in its own browser profile, which Playwright does not
// list, so it is captured straight over the DevTools protocol.
export async function captureTarget(port, urlPrefix) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  // After a cross-site navigation the list may still hold the page's old
  // target, which never answers: the newest match first, each with a time limit.
  const found = targets.filter((x) => x.type === 'page' && x.url.startsWith(urlPrefix)).reverse();
  if (!found.length) throw new Error(`no page target for ${urlPrefix}`);
  let last;
  for (const t of found) {
    try {
      return await shootTarget(t, 10000);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

async function shootTarget(t, timeout) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let timer;
  try {
    await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    const data = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('screenshot timed out')), timeout);
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id === 1) msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result.data);
      };
      ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
    });
    return Buffer.from(data, 'base64');
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}

// A DevTools session on the page view (found by URL), for what Playwright
// cannot reach there: reading the page, clicking in it, answering requests.
export async function pageSession(port, urlPrefix) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const t = targets.find((x) => x.type === 'page' && x.url.startsWith(urlPrefix));
  if (!t) throw new Error(`no page target for ${urlPrefix}`);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const waiting = new Map();
  const listeners = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) listeners.forEach((f) => f(msg));
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    on: (f) => listeners.push(f),
    // Runs an expression in the page; retries while the page is between loads.
    async evaluate(expression) {
      for (let i = 0; ; i++) {
        try {
          const r = await send('Runtime.evaluate', { expression, returnByValue: true });
          if (!r.exceptionDetails) return r.result.value;
          if (i >= 20) throw new Error(r.exceptionDetails.text);
        } catch (e) {
          if (i >= 20) throw e;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    // Waits until an expression in the page is truthy; returns its value.
    async waitFor(expression, timeout = 15000) {
      for (const end = Date.now() + timeout; Date.now() < end; ) {
        const v = await this.evaluate(expression);
        if (v) return v;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`timed out waiting for ${expression}`);
    },
    close: () => ws.close(),
  };
}

// Waits until the page view shows a URL that passes the test; returns it.
export async function waitForPage(port, test, timeout = 20000) {
  for (const end = Date.now() + timeout; Date.now() < end; ) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const t = targets.find((x) => x.type === 'page' && !x.url.startsWith('file:') && test(x.url));
    if (t) return t.url;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('the page view never showed the expected page');
}

// Starts the window app with the Chromium debugging port open, and connects
// Playwright to it over CDP (Playwright's own Electron launcher hangs on this app).
// switches: Chromium switches for the app (default: the ad hosts mapped to this machine).
// log: keep what the app writes to stderr in app.log (a list of lines).
// app: a built app to start instead of DOWNLOADER_APP (test/upgrade.mjs: two versions).
export async function launch(env, switches = [HOST_RULES], { log = false, app = BUILT_APP } = {}) {
  const port = 9300 + Math.floor(Math.random() * 500);
  const debug = `--remote-debugging-port=${port}`;
  // The ad-network host names of the test pages resolve to this machine.
  const [command, args] = app ? [app, [debug, ...switches]] : [path.join(root, 'node_modules/.bin/electron'), [root, debug, ...switches]];
  const proc = spawn(command, args, {
    // The check for a new version goes to a closed local port, so no test asks
    // GitHub (update.test.mjs runs a stand-in release server instead).
    env: { DOWNLOADER_UPDATE_URL: 'http://127.0.0.1:2/releases/latest', ...process.env, ...env },
    stdio: ['ignore', 'ignore', log ? 'pipe' : 'ignore'],
  });
  const lines = [];
  if (log) proc.stderr.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean)));
  let browser;
  for (let i = 0; i < 50 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 200));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
  }
  if (!browser) throw new Error('could not connect to the app');
  const find = async (test) => {
    for (let i = 0; i < 50; i++) {
      const p = browser.contexts().flatMap((c) => c.pages()).find((x) => test(x.url()));
      if (p) return p;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('page not found');
  };
  return { proc, browser, port, log: lines, ui: await find((u) => u.startsWith('file:') && u.endsWith('/ui/index.html')) };
}

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  const site = await serve(fixtures);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-gui-'));
  const app = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') });
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  try {
    const page = app.ui;
    await page.waitForSelector('#url');
    fs.mkdirSync(path.join(proof, '2.7'), { recursive: true });
    await page.locator('#bar').screenshot({ path: path.join(proof, '2.7/empty-bar.png') });
    await page.fill('#url', site.url);
    await page.press('#url', 'Enter');

    await page.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    // The page's main video is the plain MP4 it plays (its length read from the
    // page); the streams are folded under "7 more on this page".
    await page.waitForFunction(() => /^File · 6 s/.test(document.querySelector('#list .item .meta')?.textContent), null, { timeout: 15000 });
    const fold = await page.locator('#more summary').innerText();
    await page.click('#more summary');
    const items = await page.$$eval('.item', (els) =>
      els.map((e) => ({ text: e.innerText, disabled: e.querySelector('button.download').disabled }))
    );
    check(`the panel lists 8 videos (${items.filter((i) => !i.disabled).length} downloadable): the plain MP4 the page plays first, "${fold}"`, () =>
      assert.ok(items.length === 8 && /(^|\n)Test videos\.mp4\nFile · 6 s/.test(items[0].text) && fold === '7 more on this page')
    );
    const drms = items.filter((i) => /DRM/.test(i.text) && /Protected/.test(i.text));
    check(`both DRM videos show the reason and their button is disabled (${drms.length})`, () => assert.ok(drms.length === 2 && drms.every((d) => d.disabled), JSON.stringify(items)));

    await page.waitForTimeout(1500); // let the video play a bit for the screenshot
    await windowShot(app, site.url, path.join(proof, 'gui-found.png'));

    // Pick 360p in the quality menu of the HLS stream and press Download.
    const hlsItem = page.locator('.item', { hasText: 'Stream (HLS) · 2 qualities' });
    await hlsItem.locator('select').selectOption('360p');
    await page.waitForTimeout(500); // a panel refresh must keep the choice
    await hlsItem.locator('button.download').click();
    await hlsItem.locator('.dl.ok').waitFor({ timeout: 60000 });
    const saved = (await hlsItem.locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
    const p = probe(saved);
    check(`picking 360p and pressing Download saves that quality: ${path.basename(saved)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}`, () =>
      assert.equal(p.video?.height, 360)
    );
    await windowShot(app, site.url, path.join(proof, 'gui-downloaded.png'));
    check('screenshots saved: .proof/gui-found.png, .proof/gui-downloaded.png', () => assert.ok(fs.existsSync(path.join(proof, 'gui-downloaded.png'))));

    // 2.7: the address bar takes search words or an address. Requests to
    // DuckDuckGo and example.org are answered here by stand-in pages, so this
    // part needs no internet; test/search-real.mjs tries the real DuckDuckGo.
    const shots = path.join(proof, '2.7');
    const local = new URL(site.url);
    const pageSes = await pageSession(app.port, site.url);
    const answered = [];
    pageSes.on(async (msg) => {
      if (msg.method !== 'Fetch.requestPaused') return;
      const url = msg.params.request.url;
      answered.push(url);
      const q = new URL(url).searchParams.get('q');
      const html = url.startsWith('https://duckduckgo.com/')
        ? `<!DOCTYPE html><title>${q} at DuckDuckGo</title><body style="font-family:sans-serif"><p>Stand-in for DuckDuckGo's results for <b id="q">${q}</b></p>` +
          `<h3><a class="result" href="${site.url}?from=search">Test videos</a></h3><p>${site.url}?from=search</p></body>`
        : `<!DOCTYPE html><title>Example Domain (stand-in)</title><body style="font-family:sans-serif"><h1>Example Domain</h1><p>Stand-in page for ${url}</p></body>`;
      await pageSes.send('Fetch.fulfillRequest', {
        requestId: msg.params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from(html).toString('base64'),
      });
    });
    await pageSes.send('Fetch.enable', { patterns: [{ urlPattern: 'https://duckduckgo.com/*' }, { urlPattern: 'https://example.org/*' }] });
    const type = async (text) => {
      await page.fill('#url', text);
      await page.press('#url', 'Enter');
    };

    const placeholder = await page.getAttribute('#url', 'placeholder');
    check(`the address bar's placeholder says "${placeholder}"`, () => assert.equal(placeholder, 'Search or enter address'));
    await type('nasa launch video');
    const results = await waitForPage(app.port, (u) => u.startsWith('https://duckduckgo.com/'));
    const shown = await pageSes.waitFor("document.querySelector('#q')?.textContent");
    check(`"nasa launch video" + Enter opens ${results} (results for "${shown}")`, () =>
      assert.ok(results === 'https://duckduckgo.com/?q=nasa+launch+video' && shown === 'nasa launch video', `${results}, "${shown}"`)
    );
    await windowShot(app, results, path.join(shots, 'search-results.png'));

    await pageSes.waitFor("document.querySelector('a.result') && (document.querySelector('a.result').click(), true)");
    const opened = await waitForPage(app.port, (u) => u.startsWith(site.url));
    await page.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    check(`clicking a result opens that page (${opened}) and its 8 videos are listed`, () => assert.equal(opened, `${site.url}?from=search`));
    await windowShot(app, opened, path.join(shots, 'result-opened.png'));

    await type('example.org');
    const ex = await waitForPage(app.port, (u) => u.includes('example.org'));
    check(`"example.org" opens as an address: ${ex}`, () => assert.equal(ex, 'https://example.org/'));
    await windowShot(app, ex, path.join(shots, 'address-example-org.png'));

    await type(`localhost:${local.port}`);
    const lh = await waitForPage(app.port, (u) => u.startsWith('http://localhost'));
    await page.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    check(`"localhost:${local.port}" opens as an address: ${lh}, 8 videos listed`, () => assert.equal(lh, `http://localhost:${local.port}/`));
    await windowShot(app, lh, path.join(shots, 'address-localhost.png'));
    check(`stand-in pages answered only DuckDuckGo and example.org (${answered.length} requests)`, () =>
      assert.ok(answered.length >= 2 && answered.every((u) => /^https:\/\/(duckduckgo\.com|example\.org)\//.test(u)))
    );
    pageSes.close();
    check('screenshots saved: .proof/2.7/empty-bar.png, search-results.png, result-opened.png, address-example-org.png, address-localhost.png', () =>
      assert.ok(['empty-bar', 'search-results', 'result-opened', 'address-example-org', 'address-localhost'].every((f) => fs.existsSync(path.join(shots, `${f}.png`))))
    );

    // 2.11: a page playing Vimeo's own JSON manifest, its DRM twin, and a page
    // whose video parts match no known format.
    const shots211 = path.join(proof, '2.11');
    fs.mkdirSync(shots211, { recursive: true });
    await type(`${site.url}vimeo/`);
    const vimeoItem = page.locator('.item', { hasText: 'Stream (Vimeo)' });
    await vimeoItem.waitFor({ timeout: 15000 });
    await page.waitForTimeout(1000); // the player's parts come after the manifest: no extra line may show up
    const vItems = await page.$$eval('#list > *', (els) => els.map((e) => e.innerText));
    const vOptions = await vimeoItem.locator('select option').allInnerTexts();
    check(`the window lists the Vimeo JSON stream with both qualities: "${vItems.join(' | ').replace(/\s+/g, ' ')}" (${vOptions.join(', ')})`, () =>
      assert.ok(vItems.length === 1 && /Stream \(Vimeo\) · 2 qualities · 720p · 6 s/.test(vItems[0]) && vOptions.join() === '720p,360p')
    );
    await windowShot(app, `${site.url}vimeo/`, path.join(shots211, 'window-vimeo.png'));
    await vimeoItem.locator('select').selectOption('360p');
    await vimeoItem.locator('button.download').click();
    await vimeoItem.locator('.dl.ok').waitFor({ timeout: 60000 });
    const vSaved = (await vimeoItem.locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
    const vp = probe(vSaved);
    check(`Download at 360p saves it from the window: ${path.basename(vSaved)}, ${vp.duration.toFixed(1)} s, ${vp.video?.width}x${vp.video?.height}, audio: ${vp.audio}`, () =>
      assert.ok(vp.video?.height === 360 && vp.audio && Math.abs(vp.duration - 6) < 0.5)
    );
    await windowShot(app, `${site.url}vimeo/`, path.join(shots211, 'window-vimeo-saved.png'));

    await type(`${site.url}vimeodrm/`);
    const drmItem = page.locator('.item', { hasText: 'Stream (Vimeo)' });
    await drmItem.locator('.why').waitFor({ timeout: 15000 });
    const drmWhy = await drmItem.locator('.why').innerText();
    const drmDisabled = await drmItem.locator('button.download').isDisabled();
    check(`the Vimeo stream with DRM shows the reason, Download disabled: "${drmWhy}"`, () => assert.ok(/DRM/.test(drmWhy) && drmDisabled));
    await windowShot(app, `${site.url}vimeodrm/`, path.join(shots211, 'window-vimeo-drm.png'));

    await type(`${site.url}unknown/`);
    const line = page.locator('[data-testid="unsupported"]');
    await line.waitFor({ timeout: 15000 });
    const lineText = await line.innerText();
    const listText = await page.$$eval('#list > *', (els) => els.map((e) => e.innerText));
    check(`a page fetching parts of an unknown format shows one line: "${lineText}"`, () =>
      assert.ok(listText.length === 1 && lineText === "A video is playing, but its format isn't supported yet.")
    );
    await windowShot(app, `${site.url}unknown/`, path.join(shots211, 'window-unsupported.png'));
    check('screenshots saved: .proof/2.11/window-vimeo.png, window-vimeo-saved.png, window-vimeo-drm.png, window-unsupported.png', () =>
      assert.ok(['window-vimeo', 'window-vimeo-saved', 'window-vimeo-drm', 'window-unsupported'].every((f) => fs.existsSync(path.join(shots211, `${f}.png`))))
    );

    // 2.12: media files a player fetches by script, in pieces, with no manifest.
    const shots212 = path.join(proof, '2.12');
    fs.mkdirSync(shots212, { recursive: true });
    for (const [label, sub, count, pick, quality, expectHeight, expectOptions] of [
      ['(a) one MP4 in Range pieces (and a 3 s clip apart)', 'one', 2, '360p · 6 s', null, 360, null],
      ['(b) video and audio apart, range in the query', 'fb', 1, '720p · 6 s', '360p', 360, '720p,360p'],
      ['(c) a video and an audio .m4s in Range pieces', 'bili', 1, '360p · 6 s', null, 360, null],
    ]) {
      const pageUrl = `${site.url}pieces/${sub}/`;
      await type(pageUrl);
      await page.waitForFunction((n) => document.querySelectorAll('.item').length === n, count, { timeout: 15000 });
      await page.waitForTimeout(1000); // the player keeps fetching pieces: no extra entry may show up
      // The main entry, then the folded ones.
      const texts = await page.$$eval('#list > *, #morelist > *', (els) => els.map((e) => e.textContent.trim().replace(/\s+/g, ' ')));
      const item = page.locator('.item', { hasText: pick });
      const options = expectOptions ? await item.locator('select option').allInnerTexts() : [];
      check(`${label}: the window lists ${count === 1 ? 'one entry' : 'one entry per file'}: "${texts.join(' | ')}"`, () =>
        assert.ok(
          texts.length === count &&
            texts.every((t) => /File \(via the player\)/.test(t)) &&
            (!expectOptions || options.join() === expectOptions)
        )
      );
      await windowShot(app, pageUrl, path.join(shots212, `window-${sub}.png`));
      if (quality) await item.locator('select').selectOption(quality);
      await item.locator('button.download').click();
      await item.locator('.dl.ok').waitFor({ timeout: 60000 });
      const saved = (await item.locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
      const p = probe(saved);
      check(`${label}: Download${quality ? ` at ${quality}` : ''} saves ${path.basename(saved)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio}`, () =>
        assert.ok(p.video?.height === expectHeight && p.audio && Math.abs(p.duration - 6) < 0.5)
      );
      await windowShot(app, pageUrl, path.join(shots212, `window-${sub}-saved.png`));
    }
    check('screenshots saved: .proof/2.12/window-one.png, window-one-saved.png, window-fb.png, window-fb-saved.png, window-bili.png, window-bili-saved.png', () =>
      assert.ok(['one', 'fb', 'bili'].every((s) => ['', '-saved'].every((x) => fs.existsSync(path.join(shots212, `window-${s}${x}.png`)))))
    );

    // 2.18: streams named only in the page's data: one entry with every quality, with sound.
    const shots218 = path.join(proof, '2.18');
    fs.mkdirSync(shots218, { recursive: true });
    for (const [label, sub, quality, expectHeight] of [
      ['(a) a URL-encoded MPD in a JSON answer (360p pieces fetched first)', 'meta', '360p', 360],
      ['(c) a Bilibili-style dash object', 'bili', null, 720],
    ]) {
      const pageUrl = `${site.url}embedded/${sub}/`;
      await type(pageUrl);
      await page.waitForFunction(() => document.querySelectorAll('.item').length === 1 && /DASH/.test(document.querySelector('.item').textContent), null, { timeout: 15000 });
      await page.waitForTimeout(1500); // the player's pieces and the page's data both came: still one entry
      const texts = await page.$$eval('#list > *, #morelist > *', (els) => els.map((e) => e.textContent.trim().replace(/\s+/g, ' ')));
      const item = page.locator('.item').first();
      const options = await item.locator('select option').allInnerTexts();
      check(`${label}: the window lists one entry, "${texts.join(' | ')}", qualities ${options.join(', ')}`, () =>
        assert.ok(texts.length === 1 && /Stream \(DASH\)/.test(texts[0]) && options.join() === '720p,360p')
      );
      await windowShot(app, pageUrl, path.join(shots218, `window-${sub}.png`));
      if (quality) await item.locator('select').selectOption(quality);
      await item.locator('button.download').click();
      await item.locator('.dl.ok').waitFor({ timeout: 60000 });
      const saved = (await item.locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
      const p = probe(saved);
      check(`${label}: Download${quality ? ` at ${quality}` : ''} saves ${path.basename(saved)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio}`, () =>
        assert.ok(p.video?.height === expectHeight && p.audio && Math.abs(p.duration - 6) < 0.5)
      );
      await windowShot(app, pageUrl, path.join(shots218, `window-${sub}-saved.png`));
    }
    check('screenshots saved: .proof/2.18/window-meta.png, window-meta-saved.png, window-bili.png, window-bili-saved.png', () =>
      assert.ok(['meta', 'bili'].every((s) => ['', '-saved'].every((x) => fs.existsSync(path.join(shots218, `window-${s}${x}.png`)))))
    );

    // 2.13: the main video first, no ads, the previews folded; an audio-only variant last.
    const shots213 = path.join(proof, '2.13');
    fs.mkdirSync(shots213, { recursive: true });
    const offersUrl = `${site.url}offers/`;
    await type(offersUrl);
    await page.waitForFunction(() => document.querySelectorAll('.item').length === 4 && /more on this page/.test(document.querySelector('#more summary').textContent), null, { timeout: 15000 });
    await page.waitForTimeout(2500); // the page keeps playing: the order must hold and no ad may show up
    const panel = await page.evaluate(() => ({
      main: [...document.querySelectorAll('#list .item')].map((e) => e.innerText.replace(/\s+/g, ' ')),
      fold: document.querySelector('#more summary').textContent,
      open: document.querySelector('#more').open,
      folded: document.querySelectorAll('#morelist .item').length,
      ids: [...document.querySelectorAll('.item')].map((e) => e.dataset.testid),
    }));
    const listed = (await page.evaluate(() => window.api.state())).videos;
    check(`the ad-heavy page: the panel shows the main video ("${panel.main.join()}"), "${panel.fold}" closed, no ad (${listed.map((v) => new URL(v.url).pathname).join(', ')})`, () =>
      assert.ok(
        panel.main.length === 1 &&
          listed[0].url.endsWith('/offers/main.mp4') &&
          panel.fold === '3 more on this page' &&
          !panel.open &&
          panel.folded === 3 &&
          listed.length === 4 &&
          listed.every((v) => !AD_HOSTS.includes(new URL(v.url).hostname) && !v.url.includes('/offers/ads/'))
      )
    );
    await windowShot(app, offersUrl, path.join(shots213, 'window-offers.png'));
    await page.click('#more summary');
    const openTexts = await page.$$eval('#morelist .item .meta', (els) => els.map((e) => e.textContent));
    check(`opening the fold shows the 3 previews: "${openTexts.join('", "')}"`, () => assert.ok(openTexts.length === 3 && openTexts.every((t) => /^File · 2 s/.test(t))));
    await windowShot(app, offersUrl, path.join(shots213, 'window-offers-open.png'));

    await type(`${site.url}audioonly/`);
    const aoItem = page.locator('#list .item', { hasText: 'Stream (HLS)' });
    await aoItem.waitFor({ timeout: 15000 });
    const aoOptions = await aoItem.locator('select option').allInnerTexts();
    check(`an HLS stream with an audio-only variant: the menu reads ${aoOptions.join(', ')} (lowest video 360p, "audio only" last)`, () =>
      assert.equal(aoOptions.join(), '720p,360p,audio only')
    );
    await windowShot(app, `${site.url}audioonly/`, path.join(shots213, 'window-audio-only.png'));
    check('screenshots saved: .proof/2.13/window-offers.png, window-offers-open.png, window-audio-only.png', () =>
      assert.ok(['window-offers', 'window-offers-open', 'window-audio-only'].every((f) => fs.existsSync(path.join(shots213, `${f}.png`))))
    );
  } finally {
    await app.browser.close().catch(() => {});
    await new Promise((r) => {
      if (app.proc.exitCode !== null) return r();
      app.proc.once('exit', r);
      app.proc.kill();
    });
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`GUI test: ${r.length} checks passed`),
    (e) => {
      console.error('GUI test FAILED:', e.message);
      process.exit(1);
    }
  );
}
