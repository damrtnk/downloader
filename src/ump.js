// Reads what YouTube's own player receives: since 2025 its web player gets the
// video in answers framed as UMP (content type application/vnd.yt-ump). An
// answer is a row of parts; each part is a type, a length and a payload. The
// app only reads them. It never makes such a request itself.
//
// Learned from LuanRT/googlevideo (MIT): its UmpReader (the varint), the
// UMPPartId enum and the protos media_header.proto and
// format_initialization_metadata.proto. Only the reading side is used here.

export const PART = {
  MEDIA_HEADER: 20,
  MEDIA: 21,
  MEDIA_END: 22,
  FORMAT_INITIALIZATION_METADATA: 42,
  SABR_REDIRECT: 43,
  SABR_ERROR: 44,
  STREAM_PROTECTION_STATUS: 58,
  END_OF_TRACK: 62,
};

// UMP's own varint: the first byte's leading 1 bits say how many bytes follow.
function umpVarint(buf, at) {
  if (at >= buf.length) return null;
  const b0 = buf[at];
  const n = b0 < 128 ? 1 : b0 < 192 ? 2 : b0 < 224 ? 3 : b0 < 240 ? 4 : 5;
  if (at + n > buf.length) return null;
  const b = (i) => buf[at + i];
  const value =
    n === 1 ? b0
    : n === 2 ? (b0 & 0x3f) + b(1) * 64
    : n === 3 ? (b0 & 0x1f) + (b(1) + b(2) * 256) * 32
    : n === 4 ? (b0 & 0x0f) + (b(1) + b(2) * 256 + b(3) * 65536) * 16
    : buf.readUInt32LE(at + 1);
  return { value, next: at + n };
}

// The whole parts of one answer, in order. A part cut off at the end is left out.
export function umpParts(buf) {
  const parts = [];
  let at = 0;
  while (at < buf.length) {
    const type = umpVarint(buf, at);
    if (!type) break;
    const size = umpVarint(buf, type.next);
    if (!size || size.next + size.value > buf.length) break;
    parts.push({ type: type.value, data: buf.subarray(size.next, size.next + size.value) });
    at = size.next + size.value;
  }
  return parts;
}

// A protobuf message as field number -> values (numbers, or bytes for
// length-delimited fields). Numbers stay exact up to 2^53 (enough for the
// lengths, times and dates in these messages).
export function readProto(buf) {
  const fields = new Map();
  let at = 0;
  const varint = () => {
    let value = 0;
    let mul = 1;
    for (;;) {
      if (at >= buf.length) throw new Error('protobuf: cut off');
      const byte = buf[at++];
      value += (byte & 0x7f) * mul;
      mul *= 128;
      if (byte < 128) return value;
    }
  };
  while (at < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    let value;
    if (wire === 0) value = varint();
    else if (wire === 1) (value = buf.subarray(at, at + 8)), (at += 8);
    else if (wire === 2) {
      const len = varint();
      if (at + len > buf.length) throw new Error('protobuf: cut off');
      value = buf.subarray(at, at + len);
      at += len;
    } else if (wire === 5) (value = buf.subarray(at, at + 4)), (at += 4);
    else throw new Error(`protobuf: wire type ${wire}`);
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push(value);
  }
  return fields;
}

const one = (f, n) => f.get(n)?.at(-1);
const str = (f, n) => (Buffer.isBuffer(one(f, n)) ? one(f, n).toString('utf8') : null);
const num = (f, n) => (typeof one(f, n) === 'number' ? one(f, n) : null);

// misc.FormatId { itag = 1, last_modified = 2, xtags = 3 }
function formatId(buf) {
  const f = readProto(buf);
  return { itag: num(f, 1), lmt: num(f, 2), xtags: str(f, 3) || '' };
}

// video_streaming.MediaHeader: which video, format and segment the next MEDIA parts carry.
export function mediaHeader(buf) {
  const f = readProto(buf);
  const id = Buffer.isBuffer(one(f, 13)) ? formatId(one(f, 13)) : null;
  return {
    headerId: num(f, 1) ?? 0,
    videoId: str(f, 2),
    itag: num(f, 3) ?? id?.itag ?? null,
    lmt: num(f, 4) ?? id?.lmt ?? null,
    xtags: str(f, 5) ?? id?.xtags ?? '',
    compression: num(f, 7) ?? 0,
    isInit: num(f, 8) === 1,
    segment: num(f, 9),
    startMs: num(f, 11),
    durationMs: num(f, 12),
    length: num(f, 14),
  };
}

// video_streaming.FormatInitializationMetadata: a format's type and where it ends.
export function formatInit(buf) {
  const f = readProto(buf);
  const id = Buffer.isBuffer(one(f, 2)) ? formatId(one(f, 2)) : {};
  return { videoId: str(f, 1), ...id, endMs: num(f, 3), endSegment: num(f, 4), mime: str(f, 5) };
}

// The key that tells formats apart: the same itag may come in two versions.
export const formatKey = (x) => `${x.itag}:${x.lmt ?? ''}:${x.xtags ?? ''}`;

// One whole UMP answer: the formats it describes and the segments it carries.
// segments: [{ ...mediaHeader, data }] (complete ones only); other: part types seen.
export function readAnswer(buf) {
  const formats = [];
  const segments = [];
  const open = new Map(); // header id -> { header, chunks }
  const seen = new Map();
  let error = null;
  let protection = null;
  for (const { type, data } of umpParts(buf)) {
    seen.set(type, (seen.get(type) || 0) + 1);
    try {
      if (type === PART.MEDIA_HEADER) {
        const h = mediaHeader(data);
        open.set(h.headerId, { header: h, chunks: [] });
      } else if (type === PART.MEDIA) {
        open.get(data[0])?.chunks.push(data.subarray(1));
      } else if (type === PART.MEDIA_END) {
        const s = open.get(data[0]);
        open.delete(data[0]);
        if (s) segments.push({ ...s.header, data: Buffer.concat(s.chunks) });
      } else if (type === PART.FORMAT_INITIALIZATION_METADATA) {
        formats.push(formatInit(data));
      } else if (type === PART.SABR_ERROR) {
        const f = readProto(data);
        error = { type: str(f, 1), code: num(f, 2) };
      } else if (type === PART.STREAM_PROTECTION_STATUS) {
        protection = num(readProto(data), 1);
      }
    } catch {
      // A part this reader doesn't understand: skipped.
    }
  }
  return { formats, segments, seen, error, protection };
}
