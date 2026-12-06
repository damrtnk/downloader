// Log in through show_window, then download what only members can get; the
// login must survive a restart of the app.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve, DURATION } from './fixtures.mjs';
import { connect, probe } from './mcp.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  build(path.join(root, 'test/.fixtures'));
  const site = await serve(path.join(root, 'test/.fixtures'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-login-'));
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  const privatePage = `${site.url}private/`;
  let agent;
  try {
    agent = await connect({ DOWNLOADER_PROFILE: profile });
    let r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`before the login the members page has no video (title "${r.data.title}", ${r.data.videos.length} videos)`, () => assert.equal(r.data.videos.length, 0));

    const tools = (await agent.client.listTools()).tools.map((t) => t.name);
    check('MCP has show_window and window_status', () => assert.ok(tools.includes('show_window') && tools.includes('window_status')));

    r = await agent.call('show_window', { url: `${site.url}login` });
    check(`show_window opens a visible window: ${JSON.stringify(r.data.opened)}`, () => assert.equal(r.data.opened, 'login window'));
    await sleep(1500); // the "user" logs in
    r = await agent.call('window_status', {});
    check('window_status says it is open', () => assert.equal(r.data.open, true));
    r = await agent.call('window_status', { close: true });
    check('the window closes', () => assert.equal(r.data.open, false));

    r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`after the login the members video is found (${r.data.videos.length})`, () => assert.equal(r.data.videos.length, 1));
    const dl = await agent.call('download_video', { video_id: r.data.videos[0].id, wait_seconds: 60 });
    const p = probe(dl.data.file);
    check(`and downloads: ${path.basename(dl.data.file)}, ${p.duration.toFixed(1)} s`, () => assert.ok(dl.data.state === 'done' && Math.abs(p.duration - DURATION) < 0.5));
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
    await sleep(1000);

    // Restart the app on the same profile.
    agent = await connect({ DOWNLOADER_PROFILE: profile });
    r = await agent.call('open_page', { url: privatePage, wait_seconds: 2 });
    check(`after a restart the login is remembered (${r.data.videos.length} video found)`, () => assert.equal(r.data.videos.length, 1));
  } finally {
    await agent?.client.close();
    if (agent) fs.rmSync(agent.tmp, { recursive: true, force: true });
    site.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Login test: ${r.length} checks passed`),
    (e) => {
      console.error('Login test FAILED:', e.message);
      process.exit(1);
    }
  );
}
