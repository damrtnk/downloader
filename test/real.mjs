// Tries real pages over MCP: open, list videos, download the first downloadable
// one, check the file with ffprobe. Needs the internet.
//   node test/real.mjs <page-url> [<page-url> ...]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, probe } from './mcp.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const urls = process.argv.slice(2);
if (!urls.length) {
  console.error('usage: node test/real.mjs <page-url> ...');
  process.exit(2);
}

const { client, call } = await connect();
let failed = 0;
for (const [i, url] of urls.entries()) {
  console.log(`\n${url}`);
  const opened = await call('open_page', { url, wait_seconds: 8 });
  if (opened.isError) {
    console.log(`  ✗ ${opened.data}`);
    failed++;
    continue;
  }
  const shot = await call('screenshot');
  if (!shot.isError) fs.writeFileSync(path.join(root, `.proof/real-${i + 1}.png`), Buffer.from(shot.data.data, 'base64'));
  const videos = opened.data.videos;
  for (const v of videos) console.log(`  found ${v.id}: ${v.kind} ${v.quality || ''} ${v.duration_s ?? '?'} s, can_download=${v.can_download} ${v.url.slice(0, 90)}`);
  const pick = videos.find((v) => v.can_download);
  if (!pick) {
    console.log('  ✗ nothing downloadable found');
    failed++;
    continue;
  }
  const started = await call('download_video', { video_id: pick.id, wait_seconds: 300 });
  const d = started.data;
  if (d.state !== 'done') {
    console.log(`  ✗ download ${d.state}: ${d.error}`);
    failed++;
    continue;
  }
  const p = probe(d.file);
  console.log(`  ✓ downloaded ${pick.id} → ${d.file} (${d.size_mb} MB, ${p.duration.toFixed(1)} s, ${p.video?.width}x${p.video?.height}, audio: ${p.audio})`);
}
await client.close();
process.exit(failed ? 1 : 0);
