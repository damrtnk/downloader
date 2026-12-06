// NEEDS THE INTERNET. Not part of npm test. Types search words into the
// window's address bar, waits for DuckDuckGo's real results, clicks the first
// one and checks that its page opens.
//   node test/search-real.mjs ["search words"]
// Works against a built app too (DOWNLOADER_APP=<app>). Screenshots: .proof/2.7/real-*.png

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, pageSession, waitForPage, windowShot } from './gui.test.mjs';
import { BUILT_APP } from './fixtures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof/2.7');
fs.mkdirSync(shots, { recursive: true });
const words = process.argv[2] || 'nasa launch video';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-search-'));
const app = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') });
let ok = false;
try {
  console.log(`Testing ${BUILT_APP ?? 'the app from the source'} against the real DuckDuckGo`);
  const page = app.ui;
  await page.waitForSelector('#url');
  await page.fill('#url', words);
  await page.press('#url', 'Enter');
  const results = await waitForPage(app.port, (u) => u.startsWith('https://duckduckgo.com/'));
  const ses = await pageSession(app.port, 'https://duckduckgo.com/');
  // The first organic result's link (DuckDuckGo marks them with data-testid).
  const first = await ses
    .waitFor(`(() => { const a = document.querySelector('a[data-testid="result-title-a"]'); return a ? { href: a.href, text: a.textContent.trim() } : null; })()`)
    .catch(() => null);
  const count = await ses.evaluate(`document.querySelectorAll('a[data-testid="result-title-a"]').length`);
  console.log(`  ✓ "${words}" + Enter opened ${results}: ${count} results, first "${first?.text}"`);
  if (!first) throw new Error('no results on the page');
  await windowShot(app, 'https://duckduckgo.com/', path.join(shots, 'real-search-results.png'));
  await ses.evaluate(`document.querySelector('a[data-testid="result-title-a"]').click(), true`);
  ses.close();
  const opened = await waitForPage(app.port, (u) => !u.startsWith('https://duckduckgo.com/') && u.startsWith('http'), 30000);
  await new Promise((r) => setTimeout(r, 4000)); // let it paint
  console.log(`  ✓ clicking the first result opened ${opened}`);
  await windowShot(app, opened, path.join(shots, 'real-result-opened.png'));
  console.log('  ✓ screenshots: .proof/2.7/real-search-results.png, .proof/2.7/real-result-opened.png');
  ok = true;
} catch (e) {
  console.error(`  ✗ ${e.message}`);
} finally {
  await app.browser.close().catch(() => {});
  await new Promise((r) => {
    if (app.proc.exitCode !== null) return r();
    app.proc.once('exit', r);
    app.proc.kill();
  });
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(ok ? 'Real search check passed' : 'Real search check FAILED');
process.exit(ok ? 0 : 1);
