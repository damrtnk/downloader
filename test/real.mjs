// Tries real pages over MCP: open, list videos, download the main one (the
// first the app lists), check the file with ffprobe. Needs the internet.
//   node test/real.mjs <page-url> ...     try the pages given
//   node test/real.mjs --list            the list in test/real-sites.json, as a table
//   add --best to download the best quality (default: the lowest, to be quick)
// Clicks in real-sites.json are in the hidden window's screenshot pixels (1280x800).
// A page in the list may carry a "note" (e.g. why it is not an official account);
// it goes into the table's note column.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, probe } from './mcp.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const best = args.includes('--best');
// --list runs test/real-sites.json and prints a table; otherwise the URLs given
// (a URL that is in the list keeps its clicks from there).
const list = JSON.parse(fs.readFileSync(path.join(root, 'test/real-sites.json'), 'utf8'));
const sites = args.includes('--list')
  ? list
  : args.filter((a) => !a.startsWith('--')).map((url) => list.find((s) => s.url === url) ?? { name: url, url });
if (!sites.length) {
  console.error('usage: node test/real.mjs [--list] [--best] [<page-url> ...]');
  process.exit(2);
}
fs.mkdirSync(path.join(root, '.proof/real'), { recursive: true });

// The page's main video: the app lists it first; else the first one that can be downloaded.
const mainVideo = (videos) => [videos[0], ...videos].find((v) => v?.can_download);
// The lowest quality with a picture ("audio only" comes last and has none).
const lowestVideo = (v) => v.qualities?.filter((q) => q !== 'audio only').pop();
// Why a page shows no video, as far as its address and title tell: a login wall, a page that is gone.
function noVideo(r, site) {
  const at = String(r.data?.url || '');
  const title = String(r.data?.title || '').slice(0, 60);
  if (/\/(login|signin|sign-in|accounts\/login|i\/flow\/login)|[?&]next=/i.test(new URL(at || site.url).pathname + new URL(at || site.url).search) || /\b(log ?in|sign ?in)\b/i.test(title))
    return `login wall (${at.slice(0, 60)}, "${title}")`;
  if (/not found|404|isn't available|not available|removed|deleted|doesn't exist|no longer/i.test(title)) return `page gone ("${title}")`;
  return `no video found ("${title}")`;
}

const { client, call, tmp } = await connect();
const rows = [];
for (const [i, site] of sites.entries()) {
  const row = { site: site.name, found: '-', downloaded: '-', quality: '', length: '', audio: '', note: '' };
  rows.push(row);
  console.log(`\n${site.name}  ${site.url}`);
  try {
    let r = await call('open_page', { url: site.url, wait_seconds: 8 });
    if (r.isError) throw new Error(String(r.data).slice(0, 100));
    // "click": [x, y], or several: [[x, y], ...] in order (e.g. a consent button, then Play);
    // "wait": seconds after the last click (default 6; longer when a pre-roll ad plays first).
    const clicks = !site.click ? [] : Array.isArray(site.click[0]) ? site.click : [site.click];
    for (const [n, [x, y]] of clicks.entries()) r = await call('click', { x, y, wait_seconds: n === clicks.length - 1 ? (site.wait ?? 6) : 3 });
    const shot = await call('screenshot');
    if (!shot.isError) fs.writeFileSync(path.join(root, `.proof/real/${String(i + 1).padStart(2, '0')}.png`), Buffer.from(shot.data.data, 'base64'));
    const videos = r.data.videos;
    for (const v of videos) console.log(`  found ${v.id}${v.main ? ' (main)' : ''}: ${v.kind} ${v.qualities?.join('/') || ''} ${v.duration_s ?? '?'} s, can_download=${v.can_download} ${v.reason || ''} ${v.url.slice(0, 80)}`);
    const pick = mainVideo(videos);
    row.found = videos.length ? `yes (${[...new Set(videos.map((v) => v.kind))].join(', ')})` : 'no';
    if (!pick) {
      row.note = videos.length ? videos.map((v) => v.reason).filter(Boolean)[0] || 'nothing downloadable' : noVideo(r, site);
      continue;
    }
    const quality = best || !pick.qualities ? undefined : lowestVideo(pick);
    const d = (await call('download_video', { video_id: pick.id, quality, wait_seconds: 300 })).data;
    if (d.state !== 'done') {
      row.downloaded = 'no';
      row.note = String(d.error || d.state).slice(0, 100);
      continue;
    }
    const p = probe(d.file);
    row.downloaded = 'yes';
    row.quality = p.video ? `${p.video.width}x${p.video.height}` : 'audio';
    row.length = `${Math.round(p.duration)} s`;
    row.audio = p.audio ? 'yes' : 'no';
    row.note = `${pick.kind}, ${d.size_mb} MB`;
    console.log(`  ✓ ${d.file}`);
  } catch (e) {
    row.note = e.message.slice(0, 100);
  }
  if (site.note) row.note = [row.note, site.note].filter(Boolean).join('; ');
}
await client.close();
fs.rmSync(tmp, { recursive: true, force: true });

const cols = ['site', 'found', 'downloaded', 'quality', 'length', 'audio', 'note'];
console.log(`\nReal pages, ${new Date().toISOString().slice(0, 10)}, ${best ? 'best' : 'lowest video'} quality:`);
console.log('\n| ' + cols.join(' | ') + ' |\n|' + cols.map(() => '---').join('|') + '|');
for (const r of rows) console.log('| ' + cols.map((c) => String(r[c]).replace(/\|/g, '/')).join(' | ') + ' |');
const ok = rows.filter((r) => r.downloaded === 'yes').length;
console.log(`\nDownloaded from ${ok} of ${rows.length} pages.`);
process.exit(0);
