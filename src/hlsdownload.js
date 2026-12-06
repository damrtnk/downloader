// Downloads an HLS stream the way the page plays it: every segment is fetched
// by the built-in browser (same cookies, same network stack, the page's
// Referer), appended in order to one file per track, then ffmpeg only remuxes
// the local files into an MP4. ffmpeg never touches the network.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { parseM3u8 } from './hls.js';

const CONCURRENCY = 6;
const RETRIES = 3;

// fetch(url, { range, referer }) -> Buffer, provided by the core (browser session).
async function fetchWithRetry(fetchBytes, seg) {
  let last;
  for (let i = 0; i < RETRIES; i++) {
    try {
      return await fetchBytes(seg.uri, seg.range);
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw new Error(`segment failed after ${RETRIES} tries: ${seg.uri} (${last?.message})`);
}

// Fetches all segments of one media playlist into `out`, in order.
async function downloadTrack({ playlistUrl, out, fetchText, fetchBytes, onSegment, signal }) {
  const pl = parseM3u8(await fetchText(playlistUrl), playlistUrl);
  if (!pl || pl.isMaster) throw new Error(`not a media playlist: ${playlistUrl}`);
  if (pl.protection !== 'none') throw new Error('the stream is encrypted');
  if (!pl.segments.length) throw new Error('the playlist has no segments');

  const fd = fs.openSync(out, 'w');
  try {
    // Init segments (fMP4): written once before the segments that use them.
    let lastMap = null;
    const parts = [];
    for (const seg of pl.segments) {
      if (seg.map && (!lastMap || seg.map.uri !== lastMap.uri || String(seg.map.range) !== String(lastMap.range))) {
        parts.push(seg.map);
        lastMap = seg.map;
      }
      parts.push(seg);
    }
    // Fetch with a few in flight, write strictly in order.
    const results = new Array(parts.length);
    let next = 0;
    let written = 0;
    const worker = async () => {
      while (next < parts.length) {
        if (signal.aborted) throw new Error('cancelled');
        const i = next++;
        results[i] = await fetchWithRetry(fetchBytes, parts[i]);
        while (written < parts.length && results[written]) {
          fs.writeSync(fd, results[written]);
          results[written] = true; // free the buffer
          written++;
          onSegment(results.length, written);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, parts.length) }, worker));
    return { segments: pl.segments.length, ended: pl.ended };
  } finally {
    fs.closeSync(fd);
  }
}

function remux(inputs, file) {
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

// video: { streamUrl, audioUrl } ; progress(fraction 0..1, bytesSoFar)
export async function downloadHls({ video, file, fetchText, fetchBytes, progress, signal }) {
  const tmp = `${file}.parts`;
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const tracks = [{ playlistUrl: video.streamUrl, out: path.join(tmp, 'video.bin') }];
    if (video.audioUrl) tracks.push({ playlistUrl: video.audioUrl, out: path.join(tmp, 'audio.bin') });
    const done = tracks.map(() => 0);
    const totals = tracks.map(() => 1);
    const report = () => {
      const f = done.reduce((a, b) => a + b, 0) / totals.reduce((a, b) => a + b, 0);
      const bytes = tracks.reduce((s, t) => s + (fs.existsSync(t.out) ? fs.statSync(t.out).size : 0), 0);
      progress(Math.min(0.97, f * 0.97), bytes);
    };
    await Promise.all(
      tracks.map((t, i) =>
        downloadTrack({
          ...t,
          fetchText,
          fetchBytes,
          signal,
          onSegment: (total, written) => {
            totals[i] = total;
            done[i] = written;
            report();
          },
        })
      )
    );
    await remux(tracks.map((t) => t.out), file);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
