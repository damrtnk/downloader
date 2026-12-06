// The real YouTube (needs the internet): a public video from an official
// channel, downloaded in the window and over MCP, each checked against the
// length the page's player shows. Not in npm test (that uses the stand-in).
//   node test/youtube-real.mjs [watch-url]     (default: Blender Studio's "Coffee Run", CC BY)
//   DOWNLOADER_APP=<app> node test/youtube-real.mjs     against a built app
// Screenshots: .proof/2.16/real-*.png

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { connect, probe } from './mcp.test.mjs';
import { launch, windowShot, pageSession } from './gui.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proof = path.join(root, '.proof/2.16');
fs.mkdirSync(proof, { recursive: true });
const url = process.argv.slice(2).find((a) => a.startsWith('http')) || 'https://www.youtube.com/watch?v=PVGeM40dABA';
const decodes = (file) => {
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  return r.status === 0 && !r.stderr.trim() ? 'no error' : `exit ${r.status}: ${r.stderr.trim().slice(0, 200)}`;
};
const rows = [];
let pageLength = null;

// --- In the window, like a person ---
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-ytreal-'));
  const app = await launch({ DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') });
  try {
    const page = app.ui;
    await page.waitForSelector('#url');
    await page.fill('#url', url);
    await page.press('#url', 'Enter');
    await page.waitForFunction(() => /YouTube \(via its player\) · \d+ qualities/.test(document.querySelector('#list .item .meta')?.textContent || ''), null, { timeout: 60000 });
    const item = page.locator('#list .item', { hasText: 'YouTube (via its player)' });
    const meta = await item.locator('.meta').innerText();
    const s = await pageSession(app.port, 'https://www.youtube.com/watch');
    const info = await s.evaluate(`(() => { const p = document.querySelector('#movie_player'); const r = p.getPlayerResponse(); return { shown: document.querySelector('.ytp-time-duration')?.textContent, element: document.querySelector('#movie_player video').duration, seconds: Number(r.videoDetails.lengthSeconds), author: r.videoDetails.author, title: r.videoDetails.title, cc: JSON.stringify(window.ytInitialData || {}).includes('Creative Commons') }; })()`);
    pageLength = info.element;
    console.log(`page: "${info.title}" by ${info.author}; length ${info.element.toFixed(2)} s (the player shows ${info.shown}, lengthSeconds ${info.seconds}); Creative Commons named on the page: ${info.cc}`);
    console.log(`window: the panel shows "${meta}"`);
    await windowShot(app, 'https://www.youtube.com/watch', path.join(proof, 'real-window-found.png'));
    const t0 = Date.now();
    await item.locator('button.download').click();
    await page.waitForTimeout(6000);
    const running = await item.locator('.dl').first().innerText();
    await windowShot(app, 'https://www.youtube.com/watch', path.join(proof, 'real-window-downloading.png'));
    await item.locator('.dl.ok, .dl.err').first().waitFor({ timeout: 600000 });
    const line = await item.locator('.dl').first().innerText();
    const secs = (Date.now() - t0) / 1000;
    await windowShot(app, 'https://www.youtube.com/watch', path.join(proof, 'real-window-downloaded.png'));
    if (!/^Saved:/.test(line)) throw new Error(`window: ${line}`);
    const file = line.replace(/^Saved:\s*/, '');
    const p = probe(file);
    rows.push({ where: 'window', quality: (await item.locator('select').inputValue().catch(() => '')) || meta, p, mb: fs.statSync(file).size / 1048576, decode: decodes(file), secs, running });
  } finally {
    await app.browser.close().catch(() => {});
    await new Promise((r) => (app.proc.exitCode !== null ? r() : (app.proc.once('exit', r), app.proc.kill())));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --- Over MCP, like an agent ---
{
  const { client, call, tmp } = await connect();
  try {
    const opened = await call('open_page', { url, wait_seconds: 8 });
    const v = opened.data.videos[0];
    console.log(`agent: listed ${opened.data.videos.length}: ${v?.kind}, ${v?.qualities?.join('/')}, plays ${v?.quality}, ${v?.duration_s} s, main ${v?.main}`);
    const t0 = Date.now();
    const dl = await call('download_video', { video_id: v.id, wait_seconds: 600 });
    const secs = (Date.now() - t0) / 1000;
    if (dl.data.state !== 'done') throw new Error(`agent: ${JSON.stringify(dl.data)}`);
    const shot = await call('screenshot');
    if (!shot.isError) fs.writeFileSync(path.join(proof, 'real-agent.png'), Buffer.from(shot.data.data, 'base64'));
    rows.push({ where: 'agent (MCP)', quality: v.quality, p: probe(dl.data.file), mb: fs.statSync(dl.data.file).size / 1048576, decode: decodes(dl.data.file), secs, running: '' });
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

for (const r of rows) {
  const diff = Math.abs(r.p.duration - pageLength);
  console.log(
    `${r.where}: ${r.quality}, ${r.p.duration.toFixed(2)} s (page ${pageLength.toFixed(2)} s, off by ${diff.toFixed(2)} s), ${r.p.video?.width}x${r.p.video?.height}, audio ${r.p.audio}, ` +
      `${r.mb.toFixed(1)} MB in ${r.secs.toFixed(1)} s; ffmpeg: ${r.decode}${r.running ? `; while it ran: "${r.running}"` : ''}`
  );
}
const ok = rows.length === 2 && rows.every((r) => Math.abs(r.p.duration - pageLength) <= 1 && r.p.video && r.p.audio && r.decode === 'no error');
console.log(ok ? 'YouTube, real: both downloads whole, with picture and sound.' : 'YouTube, real: FAILED');
process.exit(ok ? 0 : 1);
