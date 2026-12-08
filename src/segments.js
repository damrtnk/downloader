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
// The bundled Linux ffmpeg is a static build with an old glibc. On Debian and
// Ubuntu it finds the system's /usr/lib/x86_64-linux-gnu/gconv/gconv-modules.cache,
// can't read its newer format and crashes (SIGSEGV) on the first text it
// converts, e.g. the service name in every MPEG-TS (HLS) file. With GCONV_PATH
// set, glibc never reads that cache. Every ffmpeg the app starts gets this env.
export const ffmpegEnv = process.platform === 'linux' ? { ...process.env, GCONV_PATH: process.env.GCONV_PATH || '/nonexistent' } : process.env;

const CONCURRENCY = 6;
export const RETRIES = 4; // tries per part (and per dropped connection of a whole file)
const CHUNK = 8 * 1024 * 1024; // whole files are fetched in 8 MB ranges
const BACKOFF = [500, 1000, 2000]; // waits between tries

const aborted = (signal) => Object.assign(new Error('stopped'), { name: 'AbortError', stopped: true, reason: signal?.reason });

// Waits, but wakes up at once when the download is paused or cancelled.
export function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted(signal));
    const done = () => {
      clearTimeout(t);
      reject(aborted(signal));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', done);
      resolve();
    }, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

// A part that fails (a dropped connection, a server error) is tried again a
// few times, with a short wait between; onRetry(try, of, error) tells the card.
async function withRetry(fn, what, signal, onRetry) {
  let last;
  for (let i = 0; i < RETRIES; i++) {
    if (signal?.aborted) throw aborted(signal);
    try {
      return await fn();
    } catch (e) {
      if (signal?.aborted) throw aborted(signal);
      last = e;
      if (i + 1 < RETRIES) {
        onRetry?.(i + 1, RETRIES - 1, e);
        await pause(BACKOFF[Math.min(i, BACKOFF.length - 1)], signal);
      }
    }
  }
  throw new Error(`${what} failed after ${RETRIES} tries (${last?.message})`);
}

// A part marked `whole` (one file for the whole track) becomes byte ranges,
// so big files never sit in memory at once.
async function expandWhole(parts, net, signal, onRetry) {
  const out = [];
  for (const p of parts) {
    if (!p.whole) {
      out.push(p);
      continue;
    }
    const size = await withRetry(() => net.size(p.uri, signal), `size of ${p.uri}`, signal, onRetry);
    if (!size) {
      out.push({ uri: p.uri, range: null });
      continue;
    }
    for (let start = 0; start < size; start += CHUNK) out.push({ uri: p.uri, range: [start, Math.min(size, start + CHUNK) - 1] });
  }
  return out;
}

// Fetches parts with a few in flight and writes them strictly in order. A
// track resumed after a pause starts at part `from`, with `bytes` already in
// the file (anything after them, from a part cut short, is cut off).
async function fetchParts({ parts, out, from = 0, bytes = 0, net, onPart, signal, onRetry }) {
  // A failed part stops the other workers before the file is closed.
  const local = new AbortController();
  const stop = () => local.abort(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  let failure = null;
  const fd = fs.openSync(out, fs.existsSync(out) ? 'r+' : 'w');
  try {
    fs.ftruncateSync(fd, bytes);
    const results = new Array(parts.length);
    let next = from;
    let written = from;
    let at = bytes;
    const worker = async () => {
      try {
        while (next < parts.length) {
          if (local.signal.aborted) throw aborted(signal);
          const i = next++;
          const p = parts[i];
          // A part may come inside the manifest (Vimeo's base64 init segment).
          results[i] = p.data ?? (p.b64 != null ? Buffer.from(p.b64, 'base64') : await withRetry(() => net.bytes(p.uri, p.range, local.signal), `part ${p.uri}`, local.signal, onRetry));
          if (local.signal.aborted) throw aborted(signal);
          while (written < parts.length && results[written]) {
            const buf = results[written];
            fs.writeSync(fd, buf, 0, buf.length, at);
            at += buf.length;
            results[written] = true; // free the buffer
            written++;
            onPart(parts.length, written, at);
          }
        }
      } catch (e) {
        failure ??= e;
        local.abort(e);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(CONCURRENCY, parts.length - from)) }, worker));
  } finally {
    fs.closeSync(fd);
    signal.removeEventListener('abort', stop);
  }
  if (signal.aborted) throw aborted(signal);
  if (failure) throw failure;
}

export function remux(inputs, file, signal) {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
  for (const i of inputs) args.push('-i', i);
  if (inputs.length === 2) args.push('-map', '0:v?', '-map', '1:a:0');
  else args.push('-map', '0:v?', '-map', '0:a?');
  args.push('-c', 'copy', '-movflags', '+faststart', file);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted(signal));
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], env: ffmpegEnv });
    const stop = () => proc.kill();
    signal?.addEventListener('abort', stop, { once: true });
    proc.on('close', () => signal?.removeEventListener('abort', stop));
    let err = '';
    proc.stderr.on('data', (b) => (err = (err + b).slice(-2000)));
    proc.on('error', reject);
    proc.on('close', (code, sig) => (code === 0 ? resolve() : reject(signal?.aborted ? aborted(signal) : new Error(`ffmpeg ${sig ? 'signal ' + sig : 'exit ' + code}: ${err.trim()}`))));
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
// net: { text(url), bytes(url, range, signal), size(url, signal) } ; progress(fraction, bytes)
// What is fetched stays in <file>.parts (one file per track, and
// progress.json: how many parts of each are written): a paused or failed
// download continues from the next part. The folder goes once the MP4 is made.
export async function downloadTracks({ tracks, file, net, progress, signal, onRetry }) {
  const tmp = `${file}.parts`;
  fs.mkdirSync(tmp, { recursive: true });
  const stateFile = path.join(tmp, 'progress.json');
  let saved = [];
  try {
    saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')).tracks || [];
  } catch {}
  // One track failing stops the other one too.
  const inner = new AbortController();
  const stop = () => inner.abort(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const outs = tracks.map((t) => path.join(tmp, `${t.name}.bin`));
    const done = tracks.map((_, i) => saved[i]?.written || 0);
    const sizes = tracks.map((_, i) => saved[i]?.bytes || 0);
    const totals = tracks.map(() => 1);
    const report = () => {
      const f = done.reduce((a, b) => a + b, 0) / totals.reduce((a, b) => a + b, 0);
      progress(Math.min(0.97, f * 0.97), sizes.reduce((a, b) => a + b, 0));
    };
    let failure = null;
    await Promise.all(
      tracks.map(async (t, i) => {
        try {
          const parts = await expandWhole(await withRetry(() => t.parts(), `the ${t.name} track's list of parts`, inner.signal, onRetry), net, inner.signal, onRetry);
          if (!parts.length) throw new Error(`no parts for the ${t.name} track`);
          totals[i] = parts.length;
          if (done[i] > parts.length) done[i] = sizes[i] = 0; // the list changed: this track starts over
          await fetchParts({
            parts,
            out: outs[i],
            from: done[i],
            bytes: sizes[i],
            net,
            signal: inner.signal,
            onRetry,
            onPart: (total, written, bytes) => {
              totals[i] = total;
              done[i] = written;
              sizes[i] = bytes;
              fs.writeFileSync(stateFile, JSON.stringify({ tracks: done.map((w, k) => ({ written: w, bytes: sizes[k] })) }));
              report();
            },
          });
        } catch (e) {
          failure ??= e;
          inner.abort(e);
        }
      })
    );
    if (signal.aborted) throw aborted(signal);
    if (failure) throw failure;
    await remux(outs, file, signal);
  } finally {
    signal.removeEventListener('abort', stop);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// What a paused stream download has so far (from its progress.json): bytes.
export function partsDone(file) {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(`${file}.parts`, 'progress.json'), 'utf8')).tracks || [];
    return t.reduce((s, x) => s + (x.bytes || 0), 0);
  } catch {
    return 0;
  }
}

// One plain file, streamed to <file>.part and renamed when complete. A pause
// keeps the .part; it continues from the next byte (a Range request). A
// server that ignores the Range header sends the whole file again: then it
// starts over and says so (onNote). A dropped connection is tried again a few
// times (onRetry), each time from where it stopped.
//   fetch(url, { from, signal }): a Response (from > 0 asks for bytes=from-)
export async function downloadFile({ url, file, fetch, signal, progress, onRetry, onNote }) {
  const part = `${file}.part`;
  let failures = 0;
  let total = null;
  for (;;) {
    if (signal.aborted) throw aborted(signal);
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    let got = 0;
    try {
      const res = await fetch(url, { from: have, signal });
      let at = have;
      const cr = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(res.headers.get('content-range') || '');
      if (have > 0 && !(res.status === 206 && cr && Number(cr[1]) === have)) {
        // The server can't continue: the whole file again.
        at = 0;
        onNote?.("The server can't resume this file, so it started over.");
      }
      const length = Number(res.headers.get('content-length')) || null;
      total = cr && cr[2] !== '*' ? Number(cr[2]) : length != null ? at + length : total;
      const fd = fs.openSync(part, fs.existsSync(part) ? 'r+' : 'w');
      try {
        fs.ftruncateSync(fd, at);
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          fs.writeSync(fd, value, 0, value.length, at);
          at += value.length;
          got += value.length;
          progress(total ? Math.min(0.99, at / total) : 0, at, total);
        }
      } finally {
        fs.closeSync(fd);
      }
      if (total && at < total) throw new Error(`the connection closed after ${at} of ${total} bytes`);
      fs.renameSync(part, file);
      return;
    } catch (e) {
      if (signal.aborted) throw aborted(signal);
      if (got > 0) failures = 0; // it moved: a fresh count of tries
      failures++;
      if (failures >= RETRIES) throw new Error(`The download failed ${RETRIES} times in a row (${e.message}).`);
      onRetry?.(failures, RETRIES - 1, e);
      await pause(BACKOFF[Math.min(failures - 1, BACKOFF.length - 1)], signal);
    }
  }
}
