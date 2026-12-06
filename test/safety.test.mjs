// The app must be as safe as a normal browser: pages get no camera, microphone,
// location or notifications, no Node.js, no silent downloads, and the app
// opens no network port.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const userDownloads = path.join(os.homedir(), 'Downloads');
const listDir = (d) => (fs.existsSync(d) ? fs.readdirSync(d) : []);

// The app's process and every process it started.
function processTree(rootPid) {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const pids = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of rows) if (pids.has(ppid) && !pids.has(pid)) pids.add(pid), (grew = true);
  }
  return pids;
}

export async function run() {
  build(path.join(root, 'test/.fixtures'));
  const site = await serve(path.join(root, 'test/.fixtures'));
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  const before = listDir(userDownloads);
  const agent = await connect();
  try {
    const r = await agent.call('open_page', { url: `${site.url}safety/`, wait_seconds: 5 });
    const t = JSON.parse(r.data.title);
    check(`pages have no Node.js (require/process: ${t.node})`, () => assert.equal(t.node, 'undefined/undefined'));
    check(`camera, microphone, location, notifications are denied (${t.camera}, ${t.microphone}, ${t.geolocation}, ${t.notifications})`, () =>
      assert.ok(['camera', 'microphone', 'geolocation', 'notifications'].every((k) => t[k] === 'denied'))
    );
    check(`asking anyway is refused (getUserMedia: ${t.getUserMedia}, notifications: ${t.requestNotifications}, position: ${t.getPosition})`, () =>
      // NotFoundError: no camera on this machine, so Chromium stops before asking.
      assert.ok(['NotAllowedError', 'NotFoundError'].includes(t.getUserMedia) && t.requestNotifications === 'denied' && t.getPosition === 'error 1')
    );

    const offered = r.data.videos.filter((v) => v.url.includes('/safety/'));
    check(`the video the page tried to download is listed, not saved (${offered.map((v) => path.basename(v.url)).join(', ')})`, () =>
      assert.ok(offered.length === 1 && offered[0].url.endsWith('movie.mp4') && listDir(agent.downloads).length === 0)
    );
    const after = listDir(userDownloads).filter((f) => !before.includes(f));
    check(`nothing landed in ~/Downloads either (new files: ${after.length})`, () => assert.equal(after.length, 0));
    const dl = await agent.call('download_video', { video_id: offered[0].id, wait_seconds: 30 });
    check(`it downloads when asked: ${path.basename(dl.data.file)}`, () => assert.equal(dl.data.state, 'done'));

    const pids = processTree(agent.transport.pid);
    const listening = execFileSync('ss', ['-Hlntup']).toString().split('\n').filter((l) => [...pids].some((p) => l.includes(`pid=${p},`)));
    check(`the app (${pids.size} processes) opens no network port (${listening.length} listening sockets)`, () => assert.equal(listening.length, 0));
  } finally {
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    site.close();
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Safety test: ${r.length} checks passed`),
    (e) => {
      console.error('Safety test FAILED:', e.message);
      process.exit(1);
    }
  );
}
