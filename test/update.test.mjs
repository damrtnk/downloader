// 2.28: a new version shows in the app. The version rule and the check against
// a stand-in release server (no app); then the window, with the check pointed
// at that server (DOWNLOADER_UPDATE_URL): a newer version shows the note (light
// and dark), Download opens the release page ("[open-url]" on stderr with
// DOWNLOADER_NO_OPEN=1), close hides it, also after a restart, and the next
// newer version shows again; the same or an older version, a 404 and no server
// show nothing and write nothing to stderr; the Settings switch off sends no
// request; the agent (MCP) and the command line never send one. The server's
// own log of requests is the proof of what was asked.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';
import { cli } from './cli.test.mjs';
import { launch, windowShot } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { newer, latestRelease } from '../src/update.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.28');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const bump = (v, i) => v.split('.').map((n, j) => (j < i ? +n : j === i ? +n + 1 : 0)).join('.');

// GitHub's /releases/latest, stood in: a redirect to /releases/tag/v<version>,
// or a 404. Every request is logged.
function releaseServer() {
  const rel = { version: bump(VERSION, 1), status: 302, log: [] };
  rel.server = http.createServer((req, res) => {
    rel.log.push(req.url);
    if (req.url === '/releases/latest' && rel.status === 302) {
      res.writeHead(302, { location: `/releases/tag/v${rel.version}` });
      return res.end();
    }
    res.writeHead(rel.status === 302 ? 404 : rel.status, { 'content-type': 'text/plain' });
    res.end('Not Found');
  });
  return new Promise((r) =>
    rel.server.listen(0, '127.0.0.1', () => {
      rel.url = `http://127.0.0.1:${rel.server.address().port}/releases/latest`;
      r(rel);
    })
  );
}

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  // --- No app ---
  const cases = [
    ['0.2.0', '0.1.0', true],
    ['0.1.1', '0.1.0', true],
    ['1.0.0', '0.9.9', true],
    ['0.10.0', '0.9.0', true],
    ['0.1.0', '0.1.0', false],
    ['0.0.9', '0.1.0', false],
    ['0.2.0-beta', '0.1.0', false],
    ['0.2.0', null, true],
  ];
  check(`a version is newer only by its numbers (${cases.map(([a, b, w]) => `${a} ${w ? '>' : '≯'} ${b}`).join(', ')})`, () =>
    assert.deepEqual(cases.map(([a, b]) => newer(a, b)), cases.map((c) => c[2]))
  );
  const rel = await releaseServer();
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  const site = await serve(fixtures);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-update-'));
  fs.mkdirSync(shots, { recursive: true });
  let win = null;
  let agent = null;
  try {
    const got = await latestRelease(rel.url);
    rel.status = 404;
    const e404 = await latestRelease(rel.url).catch((e) => e.message);
    const closed = await latestRelease('http://127.0.0.1:2/releases/latest').catch((e) => e.cause?.code || e.message);
    rel.status = 302;
    check(`the check reads the version from the redirect, not following it (${got.version} at ${got.url.replace(/^http:\/\/[^/]+/, '')}); a 404 (${e404}) and no server (${closed}) are errors`, () => {
      assert.equal(got.version, bump(VERSION, 1));
      assert.equal(got.url, rel.url.replace('/releases/latest', `/releases/tag/v${got.version}`));
      assert.ok(!rel.log.includes(`/releases/tag/v${got.version}`));
      assert.match(e404, /404/);
      assert.equal(closed, 'ECONNREFUSED');
    });

    // --- The window ---
    const profile = path.join(tmp, 'profile');
    const env = { DOWNLOADER_UPDATE_URL: rel.url, DOWNLOADER_PROFILE: profile, DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_NO_OPEN: '1', DOWNLOADER_DEBUG: '' };
    const open = async (extra = {}) => {
      win = await launch({ ...env, ...extra }, undefined, { log: true });
      await win.ui.emulateMedia({ colorScheme: null });
      await win.ui.waitForSelector('#url');
    };
    const close = async () => {
      await quit(win);
      win = null;
    };
    const note = () => win.ui.evaluate(() => (document.querySelector('#update-note').hidden ? null : document.querySelector('#update-note .what').textContent));
    const shown = async (text) => {
      await win.ui.waitForFunction((t) => !document.querySelector('#update-note').hidden && document.querySelector('#update-note .what').textContent === t, text, { timeout: 15000 });
      return text;
    };
    // The check was answered (the server got it), then a moment for the window to show anything.
    const asked = async (before) => {
      for (let i = 0; i < 75 && rel.log.length === before; i++) await sleep(200);
      await sleep(1500);
      return rel.log.length - before;
    };
    const updateLines = () => win.log.filter((l) => /update|releases|127\.0\.0\.1:2\b/i.test(l));

    // A newer version: the note.
    let before = rel.log.length;
    await open();
    const first = await shown(`Downloader v${bump(VERSION, 1)} is out`);
    const requests = rel.log.length - before;
    await win.ui.evaluate((u) => window.api.navigate(u), site.url);
    await win.ui.waitForFunction(() => document.querySelectorAll('.item').length > 0, null, { timeout: 15000 });
    for (const theme of ['light', 'dark']) {
      await win.ui.evaluate((t) => window.api.setSettings({ theme: t }), theme);
      await win.ui.waitForFunction((t) => matchMedia('(prefers-color-scheme: dark)').matches === (t === 'dark'), theme);
      await sleep(400);
      await windowShot(win, site.url, path.join(shots, `note-${theme}.png`));
      await win.ui.locator('#update-note').screenshot({ path: path.join(shots, `note-${theme}-strip.png`) });
    }
    await win.ui.evaluate(() => window.api.setSettings({ theme: 'system' }));
    check(`a newer version (v${bump(VERSION, 1)}, running v${VERSION}) shows "${first}" after ${requests} request; screenshots .proof/2.28/note-light.png, note-dark.png`, () => assert.equal(requests, 1));

    // Download: the release page, in the system's browser.
    await win.ui.click('#update-note .get');
    for (let i = 0; i < 25 && !win.log.some((l) => l.startsWith('[open-url]')); i++) await sleep(200);
    const opened = win.log.find((l) => l.startsWith('[open-url]'));
    check(`"Download" opens the release page: ${opened?.replace(/127\.0\.0\.1:\d+/, '127.0.0.1:<port>')}`, () =>
      assert.equal(opened, `[open-url] ${rel.url.replace('/releases/latest', `/releases/tag/v${bump(VERSION, 1)}`)}`)
    );

    // Close: hidden, also after a restart (the server is asked, and still says the same).
    await win.ui.click('#update-note .x');
    await win.ui.waitForSelector('#update-note', { state: 'hidden' });
    const kept = JSON.parse(fs.readFileSync(path.join(profile, 'update.json'), 'utf8'));
    await close();
    before = rel.log.length;
    await open();
    const n1 = await asked(before);
    const after = await note();
    check(`close hides the note (update.json: ${JSON.stringify(kept)}); after a restart the server is asked (${n1}) and the note stays hidden`, () => {
      assert.equal(kept.dismissed, bump(VERSION, 1));
      assert.equal(n1, 1);
      assert.equal(after, null);
    });
    await close();

    // The next newer version shows again.
    rel.version = bump(VERSION, 0);
    await open();
    const next = await shown(`Downloader v${bump(VERSION, 0)} is out`);
    // The switch off hides it at once; on again it stays (asked once per start).
    await win.ui.click('#open-settings');
    await win.ui.waitForSelector('#settings:not([hidden])');
    const version = await win.ui.textContent('#version');
    await win.ui.click('label:has(#updates)');
    await win.ui.waitForSelector('#update-note', { state: 'hidden' });
    const saved = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')).updates;
    check(`the next newer version shows again: "${next}"; Settings says "${version}", and "Check for new versions" off hides the note (settings.json updates: ${saved})`, () => {
      assert.equal(version, `This is version ${VERSION}.`);
      assert.equal(saved, false);
    });
    await close();

    // The switch off: no request at all.
    before = rel.log.length;
    await open();
    await sleep(4000);
    const offRequests = rel.log.length - before;
    const offShown = await win.ui.evaluate(() => document.querySelector('#updates').checked);
    // Turned on again: it asks then.
    await win.ui.evaluate(() => window.api.setSettings({ updates: true }));
    const onAgain = await shown(`Downloader v${bump(VERSION, 0)} is out`);
    check(`with the switch off (shown off: ${!offShown}) the window sends no request in 4 s (${offRequests}); turned on, it asks and shows "${onAgain}"`, () => {
      assert.equal(offShown, false);
      assert.equal(offRequests, 0);
      assert.equal(rel.log.length - before, 1);
    });
    await close();

    // Nothing to show: the same version, an older one, a 404, no server.
    const quiet = [];
    for (const [label, set, url] of [
      [`the same version (v${VERSION})`, () => ((rel.version = VERSION), (rel.status = 302))],
      ['an older version (v0.0.1)', () => (rel.version = '0.0.1')],
      ['a 404', () => (rel.status = 404)],
      ['no server', () => {}, 'http://127.0.0.1:2/releases/latest'],
    ]) {
      set();
      before = rel.log.length;
      await open(url ? { DOWNLOADER_UPDATE_URL: url } : {});
      const n = url ? (await sleep(4000), 0) : await asked(before);
      quiet.push({ label, requests: n, note: await note(), state: (await win.ui.evaluate(() => window.api.state())).update, lines: updateLines() });
      await close();
    }
    check(`nothing shows and nothing reaches stderr for ${quiet.map((q) => `${q.label} (${q.requests} request${q.requests === 1 ? '' : 's'})`).join(', ')}`, () => {
      for (const q of quiet) {
        assert.equal(q.note, null, q.label);
        assert.equal(q.state, null, q.label);
        assert.deepEqual(q.lines, [], q.label);
      }
      assert.deepEqual(quiet.map((q) => q.requests), [1, 1, 1, 0]);
    });

    // With DOWNLOADER_DEBUG one line says what happened.
    rel.status = 404;
    await open({ DOWNLOADER_DEBUG: '1' });
    for (let i = 0; i < 50 && !win.log.some((l) => l.startsWith('[update]')); i++) await sleep(200);
    const debugLine = win.log.find((l) => l.startsWith('[update]'));
    await close();
    check(`with DOWNLOADER_DEBUG=1 a 404 is one debug line: ${debugLine}`, () => assert.equal(debugLine, '[update] no answer: answered 404'));

    // The agent and the command line never ask (the switch is on, the server says newer).
    rel.status = 302;
    rel.version = bump(VERSION, 0);
    before = rel.log.length;
    agent = await connect({ DOWNLOADER_UPDATE_URL: rel.url, DOWNLOADER_PROFILE: profile });
    const opened2 = await agent.call('open_page', { url: site.url });
    await sleep(3000);
    await agent.client.close();
    agent = null;
    const agentRequests = rel.log.length - before;
    const listed = await cli(['list', site.url, '--json'], { env: { DOWNLOADER_UPDATE_URL: rel.url, DOWNLOADER_PROFILE: profile } });
    check(`the agent (open_page: ${opened2.isError ? 'error' : 'ok'}) and the command line (list: exit ${listed.code}) send no request (${agentRequests} and ${rel.log.length - before - agentRequests})`, () => {
      assert.ok(!opened2.isError);
      assert.equal(listed.code, 0);
      assert.equal(rel.log.length - before, 0);
    });
  } finally {
    if (win) await quit(win);
    if (agent) await agent.client.close().catch(() => {});
    rel.server.closeAllConnections();
    rel.server.close();
    site.close();
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run()
    .then((r) => {
      console.log(`${r.length} checks passed.`);
      process.exit(0);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
