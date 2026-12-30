// Media files a page's player fetches by script, often in byte-range pieces
// (a Range header, or the range in the query, e.g. bytestart/byteend), with no
// manifest: a progressive MP4, or a video-only and an audio-only file side by
// side. The app reads each file's MP4 header itself to learn what it holds
// (video or audio, height, length), and groups the files that play together.

import { hasDrmBoxes } from './vimeo.js';

// Query parameters that carry a byte range: one "start-end" value, or a pair.
const ONE = /^(bytes?|range)$/i;
const START = /^(byte_?)?start$/i;
const END = /^(byte_?)?end$/i;

function rangeParams(u) {
  const names = [];
  for (const [k, v] of u.searchParams) {
    if ((ONE.test(k) && /^\d+-\d*$/.test(v)) || ((START.test(k) || END.test(k)) && /^\d+$/.test(v))) names.push(k);
  }
  // A start without an end (or the other way round) is not a range.
  const pair = names.filter((k) => START.test(k) || END.test(k));
  if (pair.length && !(pair.some((k) => START.test(k)) && pair.some((k) => END.test(k)))) return names.filter((k) => ONE.test(k));
  return names;
}

// The address of the whole file: the piece's address without its range.
export function wholeUrl(url) {
  const u = new URL(url);
  for (const k of rangeParams(u)) u.searchParams.delete(k);
  return u.toString();
}

// Pieces of one file share an address up to the query: players add the range
// and sometimes a fresh signature per piece (Facebook).
export function fileKey(url) {
  const u = new URL(url);
  return u.origin + u.pathname;
}

export function hasRangeQuery(url) {
  return rangeParams(new URL(url)).length > 0;
}

// --- MP4 boxes -------------------------------------------------------------

function header(buf, o, limit) {
  if (o + 8 > buf.length) return null;
  let size = buf.readUInt32BE(o);
  const type = buf.toString('latin1', o + 4, o + 8);
  let hdr = 8;
  if (size === 1) {
    if (o + 16 > buf.length) return null;
    size = Number(buf.readBigUInt64BE(o + 8));
    hdr = 16;
  } else if (size === 0) size = limit - o;
  return { type, size, hdr };
}

function* children(buf, start, end) {
  let o = start;
  while (o + 8 <= end) {
    const h = header(buf, o, end);
    if (!h || h.size < h.hdr || o + h.size > end) return;
    yield { type: h.type, start: o + h.hdr, end: o + h.size };
    o += h.size;
  }
}

const child = (buf, box, type) => [...children(buf, box.start, box.end)].find((b) => b.type === type);
const u64 = (buf, o) => Number(buf.readBigUInt64BE(o));

// mvhd/mdhd: [timescale, duration]
function timing(buf, box) {
  const v = buf[box.start];
  return v === 1 ? [buf.readUInt32BE(box.start + 20), u64(buf, box.start + 24)] : [buf.readUInt32BE(box.start + 12), buf.readUInt32BE(box.start + 16)];
}

function parseMoov(buf) {
  const moov = { start: 8, end: buf.length };
  let duration = null;
  const mvhd = child(buf, moov, 'mvhd');
  let timescale = null;
  if (mvhd) {
    const [ts, d] = timing(buf, mvhd);
    timescale = ts;
    if (ts && d && d !== 0xffffffff) duration = d / ts;
  }
  const mehd = (() => {
    const mvex = child(buf, moov, 'mvex');
    return mvex && child(buf, mvex, 'mehd');
  })();
  if (!duration && mehd && timescale) {
    const d = buf[mehd.start] === 1 ? u64(buf, mehd.start + 4) : buf.readUInt32BE(mehd.start + 4);
    if (d) duration = d / timescale;
  }
  const tracks = [];
  for (const trak of children(buf, moov.start, moov.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = child(buf, trak, 'mdia');
    const hdlr = mdia && child(buf, mdia, 'hdlr');
    if (!hdlr) continue;
    const handler = buf.toString('latin1', hdlr.start + 8, hdlr.start + 12);
    if (handler !== 'vide' && handler !== 'soun') continue;
    const t = { type: handler === 'vide' ? 'video' : 'audio', width: null, height: null, duration: null };
    const tkhd = child(buf, trak, 'tkhd');
    if (tkhd && handler === 'vide') {
      const at = buf[tkhd.start] === 1 ? 88 : 76;
      t.width = Math.round(buf.readUInt32BE(tkhd.start + at) / 65536) || null;
      t.height = Math.round(buf.readUInt32BE(tkhd.start + at + 4) / 65536) || null;
    }
    const mdhd = child(buf, mdia, 'mdhd');
    if (mdhd) {
      const [ts, d] = timing(buf, mdhd);
      if (ts && d && d !== 0xffffffff) t.duration = d / ts;
    }
    tracks.push(t);
  }
  if (!duration) duration = Math.max(0, ...tracks.map((t) => t.duration || 0)) || null;
  return { duration, tracks, drm: hasDrmBoxes(buf) };
}

// Total length of the file from its segment index (fragmented MP4).
function sidxDuration(buf) {
  const b = { start: 8 };
  const v = buf[b.start];
  const timescale = buf.readUInt32BE(b.start + 8);
  let o = b.start + (v === 1 ? 28 : 20);
  if (o + 4 > buf.length || !timescale) return null;
  const count = buf.readUInt16BE(o + 2);
  o += 4;
  let total = 0;
  for (let i = 0; i < count && o + 12 <= buf.length; i++, o += 12) total += buf.readUInt32BE(o + 4);
  return total ? total / timescale : null;
}

// Reads what an MP4 file holds, from as few bytes as possible: the first 64 KB,
// then a jump over each top-level box until the moov (the header) and some
// media are found. read(start, end) returns those bytes (end inclusive);
// size() the file's total size once a read told it (or null).
// Returns null if the file isn't an MP4 with media in it (an init segment
// alone, a fragment alone, WebM, MPEG-TS).
export async function probeMp4(read, size) {
  const first = await read(0, 65535);
  const at = async (o, len) => {
    if (size() != null) len = Math.min(len, size() - o);
    return o + len <= first.length ? first.subarray(o, o + len) : read(o, o + len - 1);
  };
  let moov = null;
  let sidx = null;
  let media = false;
  let o = 0;
  for (let i = 0; i < 64; i++) {
    const total = size() ?? (first.length < 65536 ? first.length : null);
    if (total != null && o + 8 > total) break;
    const hb = await at(o, 16);
    const h = header(hb, 0, total == null ? Infinity : total - o);
    if (!h || !/^[a-zA-Z0-9 ]{4}$/.test(h.type) || h.size < h.hdr || !Number.isFinite(h.size)) break;
    if (h.type === 'moov' && h.size < 64 * 1048576) moov = await at(o, h.size);
    else if (h.type === 'sidx' && !sidx && h.size < 1048576) sidx = await at(o, h.size);
    else if (h.type === 'mdat' || h.type === 'moof') media = true;
    if (moov && media) break;
    o += h.size;
  }
  if (!moov || !media) return null;
  const info = parseMoov(moov);
  if (!info.tracks.length) return null;
  const fromSidx = sidx ? sidxDuration(sidx) : null;
  const video = info.tracks.find((t) => t.type === 'video');
  return {
    duration: fromSidx || info.duration,
    hasVideo: !!video,
    hasAudio: info.tracks.some((t) => t.type === 'audio'),
    width: video?.width ?? null,
    height: video?.height ?? null,
    drm: info.drm,
  };
}

// --- Grouping --------------------------------------------------------------

// Files that play together have the same length; anything else is another
// video (a recommendation, a preview). Files of unknown length stay alone. Two
// files that each have picture and sound are complete on their own: they are
// one video in two qualities only when their lengths are the same, else a
// recommendation of nearly the same length would pass for a quality of it.
const complete = (f) => !!f.info?.hasVideo && !!f.info?.hasAudio;
const plays = (a, b) => Math.abs(a.duration - b.duration) <= (complete(a) && complete(b) ? 0.1 : Math.max(1, 0.02 * b.duration));
export function groupFiles(files) {
  const groups = [];
  for (const f of [...files].sort((a, b) => a.order - b.order)) {
    const g = f.duration && groups.find((x) => x.duration && x.files.every((y) => plays(y, f)));
    if (g) g.files.push(f);
    else groups.push({ duration: f.duration, files: [f] });
  }
  return groups.map((g) => g.files);
}
