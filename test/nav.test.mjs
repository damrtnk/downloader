// Back, forward, reload and bookmarks in the window, the way a person uses
// them: buttons, keyboard shortcuts, the star and the bookmarks bar, and the
// bookmarks still there after the app restarts. Two small local pages, no internet.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './fixtures.mjs';
import { launch, pageSession, waitForPage, windowShot } from './gui.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof/2.8');
// The page starts under the tab strip (36 px, task 2.10) and the address bar (48 px).
const BAR = 36 + 48;

const TITLE_A = 'Page A';
const TITLE_B = 'Page B, with a long title that the bookmarks bar shortens to fit';
const page = (title, color) =>
  `<!DOCTYPE html><title>${title}</title><body style="font-family:sans-serif;margin:40px;background:${color}"><h1>${title}</h1>` +
  `<p>Load <b id="load"></b> (<span id="type"></span>)</p><script>` +
  `document.getElementById('load').textContent = window.loadId = Math.random().toString(36).slice(2, 8);` +
  `document.getElementById('type').textContent = performance.getEntriesByType('navigation')[0].type;</script></body>`;

// Quits the window app the way the system does (SIGTERM), so it shuts down cleanly.
export async function quit(app) {
  await app.browser.close().catch(() => {});
  await new Promise((r) => {
    if (app.proc.exitCode !== null) return r();
    app.proc.once('exit', r);
    app.proc.kill();
  });
}

export async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-nav-'));
  const pages = path.join(tmp, 'pages');
  fs.mkdirSync(pages);
  fs.writeFileSync(path.join(pages, 'a.html'), page(TITLE_A, '#eef4ff'));
  fs.writeFileSync(path.join(pages, 'b.html'), page(TITLE_B, '#fff6e8'));
  const site = await serve(pages);
  const A = `${site.url}a.html`;
  const B = `${site.url}b.html`;
  const profile = path.join(tmp, 'profile');
  const env = { DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: profile };
  const file = path.join(profile, 'bookmarks.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).map((b) => b.url);
  fs.mkdirSync(shots, { recursive: true });

  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  let app = await launch(env);
  try {
    let ui = app.ui;
    await ui.waitForSelector('#url');
    const buttons = () =>
      ui.evaluate(() => ({
        back: !document.querySelector('#back').disabled,
        forward: !document.querySelector('#forward').disabled,
        reload: !document.querySelector('#reload').disabled,
        star: document.querySelector('#star').getAttribute('aria-pressed') === 'true',
        marks: [...document.querySelectorAll('.mark')].map((m) => m.dataset.url),
      }));
    const until = (fn) => ui.waitForFunction(fn, null, { timeout: 15000 });
    const open = async (url) => {
      await ui.fill('#url', url);
      await ui.press('#url', 'Enter');
      await waitForPage(app.port, (u) => u === url);
    };

    let b = await buttons();
    check('before any page: Back, Forward and Reload are greyed out', () => assert.ok(!b.back && !b.forward && !b.reload, JSON.stringify(b)));

    await open(A);
    await until(() => !document.querySelector('#reload').disabled);
    b = await buttons();
    check('on the first page: Back and Forward are greyed out, Reload works', () => assert.ok(!b.back && !b.forward && b.reload, JSON.stringify(b)));
    await windowShot(app, A, path.join(shots, 'first-page.png'));

    const view = await pageSession(app.port, site.url);
    const shown = async (title) => view.waitFor(`document.readyState === 'complete' && document.title === ${JSON.stringify(title)} && window.loadId`);

    await open(B);
    await shown(TITLE_B);
    await until(() => !document.querySelector('#back').disabled);
    b = await buttons();
    check('after opening page B: Back works, Forward is greyed out', () => assert.ok(b.back && !b.forward, JSON.stringify(b)));

    await ui.click('#back');
    await waitForPage(app.port, (u) => u === A);
    await shown(TITLE_A);
    await until(() => !document.querySelector('#forward').disabled && document.querySelector('#back').disabled);
    check('Back shows page A again; Forward works, Back is greyed out', () => assert.ok(true));
    await windowShot(app, A, path.join(shots, 'back-shows-a.png'));

    await ui.click('#forward');
    await waitForPage(app.port, (u) => u === B);
    await shown(TITLE_B);
    await until(() => document.querySelector('#forward').disabled && !document.querySelector('#back').disabled);
    check('Forward shows page B again', () => assert.ok(true));

    const reloaded = async (how, act) => {
      const before = await view.evaluate('window.loadId');
      await act();
      const after = await view.waitFor(`window.loadId && window.loadId !== ${JSON.stringify(before)} && document.title === ${JSON.stringify(TITLE_B)} && [window.loadId, performance.getEntriesByType('navigation')[0].type]`);
      check(`${how} reloads page B (load ${before} → ${after[0]}, navigation type "${after[1]}")`, () => assert.equal(after[1], 'reload'));
    };
    await reloaded('the Reload button', () => ui.click('#reload'));
    await windowShot(app, B, path.join(shots, 'reloaded.png'));

    // The keyboard, with the focus in the window's bar.
    await ui.click('#panel');
    await ui.keyboard.press('Alt+ArrowLeft');
    await waitForPage(app.port, (u) => u === A);
    await shown(TITLE_A);
    await ui.keyboard.press('Alt+ArrowRight');
    await waitForPage(app.port, (u) => u === B);
    await shown(TITLE_B);
    check('Alt+Left goes back to A and Alt+Right forward to B', () => assert.ok(true));
    await reloaded('F5', () => ui.keyboard.press('F5'));
    await reloaded('Ctrl+R', () => ui.keyboard.press('Control+r'));
    // With the focus in the page, main.js catches the keys (before-input-event).
    // Keys sent over DevTools skip that step (Chromium marks them skip_in_browser),
    // so that path can't be driven from here; NOTES.md, task 2.8.

    // Bookmarks.
    const viewTop = async () => {
      const inner = await view.evaluate('window.innerHeight');
      return ui.evaluate((h) => ({ panelTop: document.querySelector('#panel').getBoundingClientRect().top, viewTop: window.innerHeight - h }), inner);
    };
    b = await buttons();
    let top = await viewTop();
    check(`no bookmarks yet: no bookmarks bar, the star is empty, the page starts at ${top.viewTop} px`, () =>
      assert.ok(b.marks.length === 0 && !b.star && top.viewTop === BAR && top.panelTop === BAR, JSON.stringify({ b, top }))
    );

    await ui.click('#star');
    await until(() => document.querySelectorAll('.mark').length === 1);
    b = await buttons();
    top = await viewTop();
    const label = await ui.locator('.mark .open').innerText();
    const cut = await ui.locator('.mark .open').evaluate((el) => el.scrollWidth > el.clientWidth);
    check(`the star on page B saves it: filled star, the bar shows "${label}" (shortened: ${cut}), bookmarks.json lists it`, () =>
      assert.ok(b.star && b.marks[0] === B && label === TITLE_B && cut && saved().join() === B, JSON.stringify({ b, label, cut }))
    );
    check(`the page view moves down under the bookmarks bar (page starts at ${top.viewTop} px, the bar ends at ${top.panelTop} px)`, () =>
      assert.ok(top.viewTop === BAR + 28 && top.panelTop === BAR + 28, JSON.stringify(top))
    );
    await windowShot(app, B, path.join(shots, 'bookmark-added.png'));

    await open(A);
    await shown(TITLE_A);
    await until(() => document.querySelector('#star').getAttribute('aria-pressed') === 'false');
    await ui.click('.mark .open');
    await waitForPage(app.port, (u) => u === B);
    await shown(TITLE_B);
    await until(() => document.querySelector('#star').getAttribute('aria-pressed') === 'true');
    check('on page A, a click on the bookmark opens page B (its star is filled)', () => assert.ok(true));
    await windowShot(app, B, path.join(shots, 'bookmark-opened.png'));

    await ui.click('#star');
    await until(() => document.querySelectorAll('.mark').length === 0 && document.querySelector('#star').getAttribute('aria-pressed') === 'false');
    top = await viewTop();
    check('the star again removes it: the bar is gone, bookmarks.json is empty, the page moves back up', () =>
      assert.ok(saved().length === 0 && top.viewTop === BAR, JSON.stringify(top))
    );
    await windowShot(app, B, path.join(shots, 'bookmark-removed.png'));

    // Save both pages, then remove A with its ×.
    await ui.click('#star');
    await open(A);
    await shown(TITLE_A);
    await until(() => document.querySelector('#star').getAttribute('aria-pressed') === 'false');
    await ui.click('#star');
    await until(() => document.querySelectorAll('.mark').length === 2);
    await windowShot(app, A, path.join(shots, 'two-bookmarks.png'));
    await ui.locator('.mark', { has: ui.locator(`.open:text-is("${TITLE_A}")`) }).locator('.x').click();
    await until(() => document.querySelectorAll('.mark').length === 1 && document.querySelector('#star').getAttribute('aria-pressed') === 'false');
    b = await buttons();
    check('each bookmark has a ×: removing A leaves only B, in the bar and in bookmarks.json', () =>
      assert.ok(b.marks.join() === B && saved().join() === B, JSON.stringify(b))
    );
    view.close();

    // The bar only opens saved http(s) pages, even if the UI asked for another one.
    const refused = await ui.evaluate(async (u) => {
      await window.api.openBookmark(u);
      return true;
    }, 'file:///etc/passwd');
    await new Promise((r) => setTimeout(r, 500));
    const still = await waitForPage(app.port, (u) => u === A, 2000);
    check('opening a URL that is not a saved bookmark does nothing (file:///etc/passwd)', () => assert.ok(refused && still === A));

    // Restart: the bookmark is still there.
    await quit(app);
    app = await launch(env);
    ui = app.ui;
    await ui.waitForSelector('#url');
    await until(() => document.querySelectorAll('.mark').length === 1);
    b = await buttons();
    check(`after a restart of the app the bookmark is still there (${b.marks.join()})`, () => assert.equal(b.marks.join(), B));
    await ui.screenshot({ path: path.join(shots, 'after-restart.png') });
    await ui.click('.mark .open');
    await waitForPage(app.port, (u) => u === B);
    const after = await pageSession(app.port, B);
    await after.waitFor(`document.readyState === 'complete' && document.title === ${JSON.stringify(TITLE_B)}`);
    await until(() => document.querySelector('#star').getAttribute('aria-pressed') === 'true');
    after.close();
    check('a click on it opens page B after the restart', () => assert.ok(true));
    await windowShot(app, B, path.join(shots, 'after-restart-opened.png'));
    const files = fs.readdirSync(profile).filter((f) => f.startsWith('bookmarks'));
    check(`the profile holds only bookmarks.json, no temporary file left (${files.join(', ')})`, () => assert.deepEqual(files, ['bookmarks.json']));
    check(
      'screenshots saved: .proof/2.8/first-page.png, back-shows-a.png, reloaded.png, bookmark-added.png, bookmark-opened.png, bookmark-removed.png, two-bookmarks.png, after-restart.png, after-restart-opened.png',
      () =>
        assert.ok(
          ['first-page', 'back-shows-a', 'reloaded', 'bookmark-added', 'bookmark-opened', 'bookmark-removed', 'two-bookmarks', 'after-restart', 'after-restart-opened'].every((f) =>
            fs.existsSync(path.join(shots, `${f}.png`))
          )
        )
    );
  } finally {
    await quit(app);
    site.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Back, forward, bookmarks: ${r.length} checks passed`),
    (e) => {
      console.error('Back, forward, bookmarks FAILED:', e.message);
      process.exit(1);
    }
  );
}
