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
import { build, serve, BUILT_APP } from './fixtures.mjs';
import { probe } from './mcp.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proof = path.join(root, '.proof');

// The window's UI and the page view are separate surfaces: capture both and
// put the page under the top bar, like on screen. The bundled ffmpeg joins
// them, so this works on every system (the release workflow uses it too).
export async function windowShot(app, pageUrl, file) {
  const a = path.join(os.tmpdir(), `ui-${process.pid}.png`);
  const b = path.join(os.tmpdir(), `page-${process.pid}.png`);
  await app.ui.screenshot({ path: a, scale: 'css' });
  fs.writeFileSync(b, await captureTarget(app.port, pageUrl));
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', a, '-i', b, '-filter_complex', 'overlay=0:48', '-frames:v', '1', file]);
  fs.rmSync(a);
  fs.rmSync(b);
}

// The page view lives in its own browser profile, which Playwright does not
// list, so it is captured straight over the DevTools protocol.
export async function captureTarget(port, urlPrefix) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const t = targets.find((x) => x.type === 'page' && x.url.startsWith(urlPrefix));
  if (!t) throw new Error(`no page target for ${urlPrefix}`);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  const data = await new Promise((resolve, reject) => {
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id === 1) msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result.data);
    };
    ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
  });
  ws.close();
  return Buffer.from(data, 'base64');
}

// Starts the window app with the Chromium debugging port open, and connects
// Playwright to it over CDP (Playwright's own Electron launcher hangs on this app).
export async function launch(env) {
  const port = 9300 + Math.floor(Math.random() * 500);
  const debug = `--remote-debugging-port=${port}`;
  const [command, args] = BUILT_APP ? [BUILT_APP, [debug]] : [path.join(root, 'node_modules/.bin/electron'), [root, debug]];
  const proc = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: 'ignore',
  });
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
  return { proc, browser, port, ui: await find((u) => u.startsWith('file:')) };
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
    await page.fill('#url', site.url);
    await page.press('#url', 'Enter');

    await page.waitForFunction(() => document.querySelectorAll('.item').length === 8, null, { timeout: 15000 });
    const items = await page.$$eval('.item', (els) =>
      els.map((e) => ({ text: e.innerText, disabled: e.querySelector('button').disabled }))
    );
    check(`the panel lists 8 videos (${items.filter((i) => !i.disabled).length} downloadable)`, () => assert.equal(items.length, 8));
    const drms = items.filter((i) => /DRM/.test(i.text) && /Protected/.test(i.text));
    check(`both DRM videos show the reason and their button is disabled (${drms.length})`, () => assert.ok(drms.length === 2 && drms.every((d) => d.disabled)));

    await page.waitForTimeout(1500); // let the video play a bit for the screenshot
    await windowShot(app, site.url, path.join(proof, 'gui-found.png'));

    // Pick 360p in the quality menu of the HLS stream and press Download.
    const hlsItem = page.locator('.item', { hasText: 'Stream (HLS) · 2 qualities' });
    await hlsItem.locator('select').selectOption('360p');
    await page.waitForTimeout(500); // a panel refresh must keep the choice
    await hlsItem.locator('button').click();
    await hlsItem.locator('.dl.ok').waitFor({ timeout: 60000 });
    const saved = (await hlsItem.locator('.dl.ok').innerText()).replace(/^Saved:\s*/, '');
    const p = probe(saved);
    check(`picking 360p and pressing Download saves that quality: ${path.basename(saved)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}`, () =>
      assert.equal(p.video?.height, 360)
    );
    await windowShot(app, site.url, path.join(proof, 'gui-downloaded.png'));
    check('screenshots saved: .proof/gui-found.png, .proof/gui-downloaded.png', () => assert.ok(fs.existsSync(path.join(proof, 'gui-downloaded.png'))));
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
