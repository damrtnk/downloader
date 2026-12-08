// The AppImage's launcher for agents (src/launcher.cjs). Without the app: where
// it lives, when a copy takes it over, and the script itself run against fake
// AppImages (shell scripts that print their name and arguments): rename, move,
// the newest of several, none left. Against a built AppImage (npm run
// test:dist) the same with the real one: started once, the launcher answers
// tools/list over MCP; moved, it is found; a newer copy saved as
// "downloader-linux-x64(1).AppImage" takes the launcher over (its version faked
// with DOWNLOADER_LAUNCHER_VERSION: there is one build to test), an older one
// doesn't; none left, a clear error. Every HOME and XDG folder is a temp folder.
// The Settings card's line with the launcher is checked in cli.test.mjs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { BUILT_APP } from './fixtures.mjs';
import launcher from '../src/launcher.cjs';

const { launcherPath, runningAppImage, script, readRecord, compareVersions, takeOver, ensure } = launcher;

// An environment with every home folder in tmp and nothing of this machine's.
function homeEnv(tmp, extra = {}) {
  const env = { ...process.env };
  for (const k of ['DOWNLOADER_LAUNCHER', 'DOWNLOADER_LAUNCHER_VERSION', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'APPIMAGE', 'APPDIR', 'DOWNLOADER_DEBUG']) delete env[k];
  return { ...env, HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: path.join(tmp, 'home', '.config'), DOWNLOADER_PROFILE: path.join(tmp, 'profile'), DOWNLOADER_DIR: path.join(tmp, 'dl'), ...extra };
}
const exec = (cmd, args, env) => spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 120000 });

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-launcher-test-'));

  // --- Where it lives, when a copy takes it over (no app) ---
  check('the launcher is ~/.local/share/downloader/downloader, or under $XDG_DATA_HOME, or $DOWNLOADER_LAUNCHER', () => {
    assert.equal(launcherPath({ HOME: '/h' }), '/h/.local/share/downloader/downloader');
    assert.equal(launcherPath({ HOME: '/h', XDG_DATA_HOME: '/x/data' }), '/x/data/downloader/downloader');
    assert.equal(launcherPath({ HOME: '/h', XDG_DATA_HOME: 'relative' }), '/h/.local/share/downloader/downloader');
    assert.equal(launcherPath({ HOME: '/h', DOWNLOADER_LAUNCHER: '/t/l' }), '/t/l');
  });
  check('only an app running from an AppImage counts as one (APPIMAGE and its mount APPDIR)', () => {
    if (process.platform !== 'linux') return;
    assert.equal(runningAppImage({}, '/usr/bin/x'), null);
    assert.equal(runningAppImage({ APPIMAGE: '/d/a.AppImage', APPDIR: '/tmp/.mount_a' }, '/usr/bin/electron'), null);
    assert.equal(runningAppImage({ APPIMAGE: '/d/a.AppImage', APPDIR: '/tmp/.mount_a' }, '/tmp/.mount_a/downloader'), '/d/a.AppImage');
  });
  check('versions compare by number (0.1.10 > 0.1.9, 0.2.0 > 0.1.9, 0.1.1 = 0.1.1)', () => {
    assert.equal(compareVersions('0.1.10', '0.1.9'), 1);
    assert.equal(compareVersions('0.1.9', '0.2.0'), -1);
    assert.equal(compareVersions('0.1.1', '0.1.1'), 0);
    assert.equal(compareVersions('1.0.0-beta', '1.0.0'), 0);
  });
  const here = (p) => p === '/a/old.AppImage';
  check('a copy takes it over when it is missing, its AppImage is gone, or the version is the same or newer; an older one does not', () => {
    assert.equal(takeOver(null, '0.1.1', here), 'missing');
    assert.equal(takeOver({ appimage: '/a/gone.AppImage', version: '0.9.0' }, '0.1.1', here), 'recorded AppImage gone');
    assert.equal(takeOver({ appimage: '/a/old.AppImage', version: '0.1.1' }, '0.1.1', here), 'same or newer version');
    assert.equal(takeOver({ appimage: '/a/old.AppImage', version: '0.1.1' }, '0.1.2', here), 'same or newer version');
    assert.equal(takeOver({ appimage: '/a/old.AppImage', version: '0.1.2' }, '0.1.1', here), null);
  });

  // --- The script, with fake AppImages ---
  const env = homeEnv(tmp);
  const home = env.HOME;
  const dl = path.join(home, 'Downloads');
  const apps = path.join(home, 'Applications');
  fs.mkdirSync(dl, { recursive: true });
  fs.mkdirSync(apps, { recursive: true });
  const file = path.join(tmp, 'data', 'downloader', 'downloader');
  const fake = (p, mode = 0o755) => fs.writeFileSync(p, `#!/bin/sh\necho "ran $(basename "$0") $*"\n`, { mode });
  const first = path.join(dl, 'downloader-linux-x64.AppImage');
  fake(first);
  let r = ensure({ appimage: first, version: '0.1.1', file });
  const mode = (fs.statSync(file).mode & 0o777).toString(8);
  check(`written when missing (${r.wrote}), mode ${mode}, records the AppImage and its version`, () => {
    assert.equal(r.wrote, 'missing');
    assert.equal(mode, '755');
    assert.deepEqual(readRecord(fs.readFileSync(file, 'utf8')), { appimage: first, version: '0.1.1' });
    assert.ok(!fs.readdirSync(path.dirname(file)).some((f) => f.includes('.tmp-')));
  });
  r = exec(file, ['--mcp', 'two words'], env);
  check(`it runs the recorded AppImage with every argument: "${r.stdout.trim()}"`, () => assert.ok(r.status === 0 && r.stdout.trim() === 'ran downloader-linux-x64.AppImage --mcp two words' && r.stderr === ''));

  const renamed = path.join(dl, 'downloader-linux-x64 (2).AppImage');
  fs.renameSync(first, renamed);
  r = exec(file, ['help'], env);
  check(`renamed in its folder: found, one line on stderr: "${r.stderr.trim()}"`, () => {
    assert.ok(r.status === 0 && r.stdout.trim() === 'ran downloader-linux-x64 (2).AppImage help');
    assert.equal(r.stderr.trim(), `downloader: ${first} is gone; using ${renamed}`);
  });

  // Moved to ~/Applications, plus an older one in ~ and one saved without the
  // executable bit (a browser's download): the newest wins and is made executable.
  const older = path.join(home, 'downloader-linux-x64.AppImage');
  fake(older);
  fs.utimesSync(older, new Date(Date.now() - 86400e3), new Date(Date.now() - 86400e3));
  const moved = path.join(apps, 'downloader-linux-x64(1).AppImage');
  fs.renameSync(renamed, moved);
  fs.chmodSync(moved, 0o644);
  r = exec(file, ['list', 'x'], env);
  check(`moved to ~/Applications, not executable, an older one in ~: runs the newest and makes it executable ("${r.stdout.trim()}")`, () => {
    assert.ok(r.status === 0 && r.stdout.trim() === 'ran downloader-linux-x64(1).AppImage list x');
    assert.ok(fs.statSync(moved).mode & 0o100);
  });
  r = ensure({ appimage: moved, version: '0.1.1', file });
  check('that copy then records itself (its AppImage was gone)', () => assert.ok(r.wrote === 'recorded AppImage gone' && readRecord(fs.readFileSync(file, 'utf8')).appimage === moved));
  const before = fs.readFileSync(file, 'utf8');
  r = ensure({ appimage: older, version: '0.1.0', file });
  check('an older copy started later leaves it alone', () => assert.ok(r.wrote === false && fs.readFileSync(file, 'utf8') === before));
  r = ensure({ appimage: older, version: '0.1.1', file });
  check('a copy of the same version takes it over', () => assert.ok(r.wrote === 'same or newer version' && readRecord(fs.readFileSync(file, 'utf8')).appimage === older));
  r = ensure({ appimage: older, version: '0.1.1', file: path.join(older, 'sub', 'downloader') }); // its folder would be under a file
  check(`a launcher that can't be written doesn't throw (${r.error?.slice(0, 40)}…)`, () => assert.ok(r.wrote === false && r.error));
  check('a path with a quote is written safely', () => {
    const odd = path.join(tmp, "it's here", 'downloader-linux-x64.AppImage');
    fs.mkdirSync(path.dirname(odd));
    fake(odd);
    const f2 = path.join(tmp, 'odd', 'downloader');
    ensure({ appimage: odd, version: '0.1.1', file: f2 });
    const o = exec(f2, ['a'], env);
    assert.equal(o.stdout.trim(), 'ran downloader-linux-x64.AppImage a');
  });

  // None left anywhere.
  for (const p of [older, moved]) fs.rmSync(p);
  r = exec(file, ['--mcp'], env);
  check(`none left: exit 1 and a clear error: "${r.stderr.trim()}"`, () => {
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.includes(`${older} is gone`) && r.stderr.includes('~/Downloads, ~/Applications or ~') && r.stderr.includes('https://github.com/damrtnk/downloader/releases/latest'));
    assert.equal(r.stderr.trim().split('\n').length, 1);
  });
  check('the script stays plain sh (dash runs it)', () => {
    const s = script('/a b/downloader-linux-x64.AppImage', '0.1.1');
    assert.ok(s.startsWith('#!/bin/sh\n'));
    if (fs.existsSync('/usr/bin/dash') || fs.existsSync('/bin/dash')) assert.equal(spawnSync('dash', ['-n', file]).status, 0);
  });

  if (BUILT_APP && process.platform === 'linux' && BUILT_APP.endsWith('.AppImage')) await realAppImage(check);
  return results;
}

// --- The real AppImage, copied into a temp home ---
async function realAppImage(done) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-launcher-real-'));
  const env = homeEnv(tmp);
  const home = env.HOME;
  const dl = path.join(home, 'Downloads');
  const apps = path.join(home, 'Applications');
  fs.mkdirSync(dl, { recursive: true });
  fs.mkdirSync(apps, { recursive: true });
  const file = path.join(home, '.local', 'share', 'downloader', 'downloader');
  const record = () => readRecord(fs.readFileSync(file, 'utf8'));
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const next = version.replace(/\d+$/, (n) => String(Number(n) + 1));

  const first = path.join(dl, 'downloader-linux-x64.AppImage');
  fs.copyFileSync(BUILT_APP, first);
  fs.chmodSync(first, 0o755);
  let r = exec(first, ['help'], env);
  done(`AppImage: started once (help, exit ${r.status}), the launcher is at ~/.local/share/downloader/downloader and records it (${version})`, () => {
    assert.equal(r.status, 0);
    assert.deepEqual(record(), { appimage: first, version });
  });

  const transport = new StdioClientTransport({ command: file, args: ['--mcp'], env, stderr: 'ignore' });
  const client = new Client({ name: 'test-agent', version: '0.0.1' });
  await client.connect(transport);
  let tools;
  try {
    tools = (await client.listTools()).tools;
  } finally {
    await client.close();
  }
  done(`AppImage: <launcher> --mcp answers tools/list (${tools.length} tools)`, () => assert.equal(tools.length, 13));

  const moved = path.join(apps, 'downloader-linux-x64.AppImage');
  fs.renameSync(first, moved);
  r = exec(file, ['help'], env);
  done(`AppImage: moved to ~/Applications, the launcher still starts it (exit ${r.status}; "${r.stderr.trim()}") and it records itself`, () => {
    assert.ok(r.status === 0 && /downloader get <page-url>/.test(r.stdout));
    assert.equal(r.stderr.trim(), `downloader: ${first} is gone; using ${moved}`);
    assert.deepEqual(record(), { appimage: moved, version });
  });

  const again = path.join(dl, 'downloader-linux-x64(1).AppImage');
  fs.copyFileSync(BUILT_APP, again);
  fs.chmodSync(again, 0o755);
  r = exec(again, ['help'], { ...env, DOWNLOADER_LAUNCHER_VERSION: next });
  done(`AppImage: a newer copy (${next}, faked) saved as downloader-linux-x64(1).AppImage, started once, takes the launcher over`, () =>
    assert.ok(r.status === 0 && record().appimage === again && record().version === next)
  );
  const before = fs.readFileSync(file, 'utf8');
  r = exec(moved, ['help'], env);
  done(`AppImage: the older one (${version}) started later leaves it pointing at the newer one`, () => assert.ok(r.status === 0 && fs.readFileSync(file, 'utf8') === before));

  fs.rmSync(again);
  fs.rmSync(moved);
  r = exec(file, ['--mcp'], env);
  done(`AppImage: none left, the launcher exits ${r.status} with "${r.stderr.trim().slice(0, 60)}…"`, () =>
    assert.ok(r.status === 1 && /releases\/latest/.test(r.stderr) && r.stderr.includes('~/Downloads, ~/Applications or ~'))
  );
  fs.rmSync(tmp, { recursive: true, force: true });
}
