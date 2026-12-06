// Downloads segmented streams (HLS and DASH) the way the page plays them:
// every part is fetched by the built-in browser (same cookies, same network
// stack, the page's Referer), appended in order to one file per track, then
// ffmpeg only remuxes the local files into an MP4. ffmpeg never touches the
// network.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { parseM3u8 } from './hls.js';

// In the installed app ffmpeg sits outside the asar archive (asarUnpack), next to
// its license file.
export const ffmpegPath = ffmpegStatic.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');

const CONCURRENCY = 6;
const RETRIES = 3;
const CHUNK = 8 * 1024 * 1024; // whole files are fetched in 8 MB ranges

async function withRetry(fn, what) {
  let last;
  for (let i = 0; i < RETRIES; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw new Error(`${what} failed after ${RETRIES} tries (${last?.message})`);
}

// A part marked `whole` (one file for the whole track) becomes byte ranges,
// so big files never sit in memory at once.
async function expandWhole(parts, net) {
  const out = [];
  for (const p of parts) {
    if (!p.whole) {
      out.push(p);
      continue;
    }
    const size = await net.size(p.uri);
    if (!size) {
      out.push({ uri: p.uri, range: null });
      continue;
    }
    for (let start = 0; start < size; start += CHUNK) out.push({ uri: p.uri, range: [start, Math.min(size, start + CHUNK) - 1] });
  }
  return out;
}

// Fetches parts with a few in flight and writes them strictly in order.
async function fetchParts({ parts, out, net, onPart, signal }) {
  const fd = fs.openSync(out, 'w');
  try {
    const results = new Array(parts.length);
    let next = 0;
    let written = 0;
    const worker = async () => {
      while (next < parts.length) {
        if (signal.aborted) throw new Error('cancelled');
        const i = next++;
        const p = parts[i];
        // A part may come inside the manifest (Vimeo's base64 init segment).
        results[i] = p.data ?? (await withRetry(() => net.bytes(p.uri, p.range), `part ${p.uri}`));
        while (written < parts.length && results[written]) {
          fs.writeSync(fd, results[written]);
          results[written] = true; // free the buffer
          written++;
          onPart(parts.length, written);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, parts.length) }, worker));
  } finally {
    fs.closeSync(fd);
  }
}

export function remux(inputs, file) {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
  for (const i of inputs) args.push('-i', i);
  if (inputs.length === 2) args.push('-map', '0:v?', '-map', '1:a:0');
  else args.push('-map', '0:v?', '-map', '0:a?');
  args.push('-c', 'copy', '-movflags', '+faststart', file);
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (b) => (err = (err + b).slice(-2000)));
    proc.on('error', reject);
    proc.on('close', (code, sig) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${sig ? 'signal ' + sig : 'exit ' + code}: ${err.trim()}`))));
  });
}

// The parts of an HLS media playlist, init segments (fMP4) included.
export async function hlsParts(playlistUrl, net) {
  const pl = parseM3u8(await net.text(playlistUrl), playlistUrl);
  if (!pl || pl.isMaster) throw new Error(`not a media playlist: ${playlistUrl}`);
  if (pl.protection !== 'none') throw new Error('the stream is encrypted');
  if (!pl.segments.length) throw new Error('the playlist has no segments');
  const parts = [];
  let lastMap = null;
  for (const seg of pl.segments) {
    if (seg.map && (!lastMap || seg.map.uri !== lastMap.uri || String(seg.map.range) !== String(lastMap.range))) {
      parts.push(seg.map);
      lastMap = seg.map;
    }
    parts.push({ uri: seg.uri, range: seg.range });
  }
  return parts;
}

// tracks: [{ name, parts: () => Promise<parts> }] — video first, then audio.
// net: { text(url), bytes(url, range), size(url) } ; progress(fraction, bytes)
export async function downloadTracks({ tracks, file, net, progress, signal }) {
  const tmp = `${file}.parts`;
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const outs = tracks.map((t) => path.join(tmp, `${t.name}.bin`));
    const done = tracks.map(() => 0);
    const totals = tracks.map(() => 1);
    const report = () => {
      const f = done.reduce((a, b) => a + b, 0) / totals.reduce((a, b) => a + b, 0);
      const bytes = outs.reduce((s, o) => s + (fs.existsSync(o) ? fs.statSync(o).size : 0), 0);
      progress(Math.min(0.97, f * 0.97), bytes);
    };
    await Promise.all(
      tracks.map(async (t, i) => {
        const parts = await expandWhole(await t.parts(), net);
        if (!parts.length) throw new Error(`no parts for the ${t.name} track`);
        await fetchParts({
          parts,
          out: outs[i],
          net,
          signal,
          onPart: (total, written) => {
            totals[i] = total;
            done[i] = written;
            report();
          },
        });
      })
    );
    await remux(outs, file);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
