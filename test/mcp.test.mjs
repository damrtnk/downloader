// Drives the app the way an agent does: over MCP, against the local test site.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build, serve, DURATION } from './fixtures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proof = path.join(root, '.proof');
fs.mkdirSync(proof, { recursive: true });

export function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file]);
  const j = JSON.parse(out);
  return {
    duration: Number(j.format.duration),
    video: j.streams.find((s) => s.codec_type === 'video'),
    audio: j.streams.some((s) => s.codec_type === 'audio'),
  };
}

export async function connect(extraEnv = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-test-'));
  const downloads = path.join(tmp, 'downloads');
  const transport = new StdioClientTransport({
    command: path.join(root, 'bin/downloader-mcp'),
    args: [],
    env: { ...process.env, DOWNLOADER_DIR: downloads, DOWNLOADER_PROFILE: path.join(tmp, 'profile'), ...extraEnv },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'test-agent', version: '0.0.1' });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const first = r.content[0];
    return { isError: !!r.isError, data: first.type === 'text' ? tryJson(first.text) : first, raw: r };
  };
  return { client, call, downloads, tmp };
}

const tryJson = (t) => {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};

export async function run() {
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  const site = await serve(fixtures);
  // The separate-audio stream comes from another site that checks the Referer.
  const cdn = await serve(fixtures, { host: 'localhost', requireReferer: site.url });
  const { client, call, tmp } = await connect();
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    check(`MCP lists the tools: ${tools.join(', ')}`, () =>
      assert.deepEqual(tools, ['click', 'download_status', 'download_video', 'list_videos', 'open_page', 'screenshot'])
    );

    const opened = await call('open_page', { url: `${site.url}?alt=${encodeURIComponent(cdn.url + 'alt/master.m3u8')}`, wait_seconds: 3 });
    const videos = opened.data.videos;
    const byKind = (k) => videos.filter((v) => v.kind === k);
    const file = byKind('file')[0];
    const hls = videos.find((v) => v.url.endsWith('hls/master.m3u8'));
    const alt = videos.find((v) => v.url.endsWith('alt/master.m3u8'));
    const drm = videos.find((v) => v.url.endsWith('drm/master.m3u8'));

    check(`open_page finds 4 videos, no duplicates (got ${videos.length}: ${videos.map((v) => v.kind + ' ' + new URL(v.url).pathname).join(', ')})`, () =>
      assert.equal(videos.length, 4)
    );
    check('the plain MP4 is found and downloadable', () => assert.ok(file && file.can_download && file.mime === 'video/mp4'));
    check(`the HLS stream picks the best quality (${hls?.quality}, ${hls?.variants} variants, ${hls?.duration_s} s)`, () =>
      assert.ok(hls && hls.can_download && hls.quality === '1280x720' && hls.variants === 2 && hls.duration_s === DURATION)
    );
    check('the stream with separate audio is found on the other site (CDN that checks the Referer)', () =>
      assert.ok(alt && alt.can_download && alt.url.startsWith(cdn.url))
    );
    check(`the DRM stream is refused: "${drm?.reason}"`, () => assert.ok(drm && !drm.can_download && drm.protection === 'drm'));

    const refused = await call('download_video', { video_id: drm.id });
    check('download_video on the DRM stream returns an error', () => assert.ok(refused.isError && /DRM/.test(refused.data)));

    for (const [label, v, expectHeight] of [
      ['plain MP4', file, 360],
      ['HLS stream', hls, 720],
      ['HLS with separate audio, from the CDN', alt, 360],
    ]) {
      const started = await call('download_video', { video_id: v.id });
      const done = await call('download_status', { download_id: started.data.id, wait_seconds: 60 });
      assert.equal(done.data.state, 'done', `${label}: ${JSON.stringify(done.data)}`);
      const p = probe(done.data.file);
      check(`${label} downloaded: ${path.basename(done.data.file)}, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio}`, () => {
        assert.ok(Math.abs(p.duration - DURATION) < 0.5);
        assert.equal(p.video?.height, expectHeight);
        assert.ok(p.audio);
      });
    }

    const shot = await call('screenshot');
    const png = Buffer.from(shot.data.data, 'base64');
    fs.writeFileSync(path.join(proof, 'mcp-screenshot.png'), png);
    check(`screenshot returns a PNG of the page (${png.length} bytes, .proof/mcp-screenshot.png)`, () =>
      assert.ok(shot.data.type === 'image' && png.length > 5000)
    );
  } finally {
    await client.close();
    site.close();
    cdn.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`MCP test: ${r.length} checks passed`),
    (e) => {
      console.error('MCP test FAILED:', e.message);
      process.exit(1);
    }
  );
}
