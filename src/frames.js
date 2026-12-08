// Thumbnails taken from the video itself, for the cards of videos the page
// doesn't show (streams a player fetched but never played, Facebook's player
// before it draws): a few bytes of the video, fetched through the browser
// exactly as a download would (same cookies, the page's Referer), and one
// frame made by the bundled ffmpeg from a local file. Only the start is read:
// the first segment of the lowest quality of a stream, or the first 2 MB of a
// file (plus its header when that sits at the end). Never for YouTube: the
// app sends no request of its own to googlevideo.com.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ffmpegPath, ffmpegEnv } from './segments.js';
import { parseM3u8 } from './hls.js';
import { isGoogleVideo } from './youtube.js';

const HEAD = 2 * 1048576; // the start of a file
const MAX_PART = 8 * 1048576; // a segment bigger than this is not read whole
const MAX_MOOV = 16 * 1048576;
const FFMPEG_TIMEOUT = 15000;
export const FRAME_WIDTH = 256;

// The video's lowest quality with a picture (the thumbnail is small anyway).
function lowest(v) {
  const qs = (v.qualities || []).filter((q) => !q.audioOnly);
  return [...qs].sort((a, b) => (a.height || Infinity) - (b.height || Infinity) || (a.bandwidth || 0) - (b.bandwidth || 0))[0] ?? null;
}

// A video's sample: the bytes ffmpeg needs for its first frames, as one buffer.
// net: { text(url), some(url, range|null, max) -> { body, total } }.
export async function sampleOf(v, net) {
  const guard = (url) => {
    if (isGoogleVideo(url)) throw new Error('never from googlevideo.com');
    return url;
  };
  const get = async (p) => (p.data ? Buffer.from(p.data) : (await net.some(guard(p.uri), p.range || null, MAX_PART)).body);
  if (v.kind === 'youtube') throw new Error('never for YouTube');
  if (v.kind === 'file') return fileHead(guard(v.url), net);
  const q = lowest(v);
  if (!q) throw new Error('no quality with a picture');
  if (v.kind === 'pieces') return fileHead(guard(q.files[0].url), net);
  if (v.kind === 'hls') {
    let pl = parseM3u8(await net.text(guard(q.streamUrl)), q.streamUrl);
    if (pl?.isMaster) throw new Error('not a media playlist');
    if (!pl || pl.protection !== 'none' || !pl.segments.length) throw new Error('no plain segment');
    const seg = pl.segments[0];
    return Buffer.concat(await Promise.all([seg.map, seg].filter(Boolean).map(get)));
  }
  // DASH and Vimeo: the video track's init and first segment, or the start of its one file.
  const rep = q.reps?.[0];
  const parts = rep?.parts || [];
  if (!parts.length) throw new Error('no parts');
  if (parts[0].whole) return fileHead(guard(parts[0].uri), net);
  return Buffer.concat(await Promise.all(parts.slice(0, 2).map(get)));
}

// MP4 top-level box header at o: { type, size, hdr } (size 0: to the end).
function box(buf, o, total) {
  if (o + 8 > buf.length) return null;
  let size = buf.readUInt32BE(o);
  const type = buf.toString('latin1', o + 4, o + 8);
  let hdr = 8;
  if (size === 1) {
    if (o + 16 > buf.length) return null;
    size = Number(buf.readBigUInt64BE(o + 8));
    hdr = 16;
  } else if (size === 0) size = (total ?? Infinity) - o;
  if (!/^[a-zA-Z0-9 ]{4}$/.test(type) || size < hdr) return null;
  return { type, size, hdr };
}

// The first 2 MB of a file. An MP4 whose header (moov) comes after its media
// (no "faststart"): the header is read too and put right after those 2 MB,
// with the media box cut to them. The samples at the start keep their
// offsets, so the first frames decode.
export async function fileHead(url, net) {
  const { body: head, total } = await net.some(url, [0, HEAD - 1], HEAD);
  let o = 0;
  let mdat = null;
  for (let i = 0; i < 32 && o + 8 <= head.length; i++) {
    const b = box(head, o, total);
    if (!b) return head; // not an MP4 (WebM, MPEG-TS): ffmpeg reads its start as it is
    if (b.type === 'moov' || b.type === 'moof') return head; // the header first, or fragments
    if (b.type === 'mdat') {
      mdat = { at: o, ...b };
      break;
    }
    o += b.size;
  }
  if (!mdat || mdat.at + mdat.size <= head.length || total == null) return head;
  // Jump over the boxes after the media to the header.
  try {
    return (await tailHeader(url, net, head, mdat, total)) || head;
  } catch {
    return head;
  }
}

async function tailHeader(url, net, head, mdat, total) {
  for (let at = mdat.at + mdat.size, i = 0; i < 8 && at + 8 <= total; i++) {
    const hb = (await net.some(url, [at, at + 15], 16)).body;
    const b = box(hb, 0, total - at);
    if (!b) break;
    if (b.type === 'moov') {
      if (b.size > MAX_MOOV) break;
      const moov = (await net.some(url, [at, at + b.size - 1], b.size)).body;
      const out = Buffer.from(head);
      const len = head.length - mdat.at;
      if (mdat.hdr === 16) out.writeBigUInt64BE(BigInt(len), mdat.at + 8);
      else out.writeUInt32BE(len, mdat.at);
      return Buffer.concat([out, moov]);
    }
    at += b.size;
  }
  return null;
}

// One frame from the sample, as a small JPEG data URL: the most typical of the
// first 30 frames (ffmpeg's thumbnail filter; a fade from black rarely wins),
// FRAME_WIDTH wide. ffmpeg reads only the local file.
export async function frameOf(sample, opts) {
  const file = path.join(os.tmpdir(), `downloader-thumb-${crypto.randomBytes(6).toString('hex')}.bin`);
  fs.writeFileSync(file, sample);
  try {
    return await frameOfFile(file, opts);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

// The same from a local file (a sample, or a finished download for its
// History entry); ffmpeg reads only its start.
export async function frameOfFile(file, { signal } = {}) {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-vf', `thumbnail=30,scale=${FRAME_WIDTH}:-2`, '-frames:v', '1', '-f', 'mjpeg', '-q:v', '5', 'pipe:1'];
  const jpeg = await new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: ffmpegEnv });
    const out = [];
    let err = '';
    const timer = setTimeout(() => proc.kill('SIGKILL'), FFMPEG_TIMEOUT);
    const stop = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', stop, { once: true });
    proc.stdout.on('data', (b) => out.push(b));
    proc.stderr.on('data', (b) => (err = (err + b).slice(-500)));
    proc.on('error', reject);
    proc.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      const buf = Buffer.concat(out);
      if (code === 0 && buf.length > 100 && buf[0] === 0xff && buf[1] === 0xd8) resolve(buf);
      else reject(new Error(`ffmpeg made no frame (${code}): ${err.trim().split('\n').pop() || 'no output'}`));
    });
  });
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}

// The thumbnail of a video from its own bytes (a data URL), or an error.
export async function frameThumb(v, net, opts) {
  return frameOf(await sampleOf(v, net), opts);
}

// A saved file's length in seconds (what ffmpeg says when it opens it), or null.
export function mediaDuration(file) {
  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, ['-hide_banner', '-nostdin', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'], env: ffmpegEnv });
    let err = '';
    const timer = setTimeout(() => proc.kill('SIGKILL'), FFMPEG_TIMEOUT);
    proc.stderr.on('data', (b) => (err = (err + b).slice(0, 20000)));
    proc.on('error', () => resolve(null));
    proc.on('close', () => {
      clearTimeout(timer);
      const m = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(err);
      resolve(m ? Math.round((+m[1] * 3600 + +m[2] * 60 + +m[3]) * 10) / 10 : null);
    });
  });
}
