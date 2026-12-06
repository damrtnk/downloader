// Vimeo's own stream manifest: a JSON file (playlist.json, older master.json)
// that the Vimeo player loads instead of HLS or DASH. Layout, as served on
// 2026-12-06:
//   { clip_id, base_url: "../../../../../remux/avf/",
//     video: [{ id, base_url: "<id>/", mime_type, codecs, bitrate, avg_bitrate, duration,
//               framerate, width, height, init_segment: "<base64>", init_segment_url: "",
//               segments: [{ start, end, url: "segment.m4s?...&sid=1&st=video", size }] }],
//     audio: [{ ...same, channels, sample_rate, audio_primary }] }
// Each part's address is resolved in three steps: the manifest's address, then
// the top base_url, then the track's base_url, then the segment's url.
// The result has the shape parseMpd returns, so the DASH download path is reused.

// Box types that only an encrypted (DRM) MP4 carries.
const DRM_BOXES = ['encv', 'enca', 'pssh', 'tenc', 'sinf'];

export function hasDrmBoxes(buf) {
  if (!buf?.length) return false;
  const s = buf.toString('latin1');
  return DRM_BOXES.some((b) => s.includes(b));
}

// Is this response worth fetching as a Vimeo manifest? Cheap checks on the
// address and type only; parseVimeo decides for real.
export function looksVimeoManifest(url, contentType) {
  const u = new URL(url);
  const p = u.pathname.toLowerCase();
  if (p.endsWith('/playlist.json') || p.endsWith('/master.json')) return true;
  return /(^|\.)vimeocdn\.com$/.test(u.hostname) && contentType.includes('json') && p.includes('/playlist/');
}

function track(t, base) {
  const repBase = new URL(String(t.base_url || ''), base).href;
  const parts = [];
  if (t.init_segment) parts.push({ data: Buffer.from(String(t.init_segment), 'base64') });
  else if (t.init_segment_url) parts.push({ uri: new URL(String(t.init_segment_url), repBase).href, range: null });
  for (const s of t.segments || []) parts.push({ uri: new URL(String(s.url), repBase).href, range: null });
  const last = t.segments?.[t.segments.length - 1];
  return {
    id: String(t.id ?? ''),
    bandwidth: Number(t.bitrate || t.avg_bitrate) || 0,
    width: Number(t.width) || null,
    height: Number(t.height) || null,
    codecs: t.codecs || '',
    duration: Number(t.duration) || Number(last?.end) || 0,
    init: parts[0]?.data || null,
    parts,
  };
}

// text: the JSON; url: where it came from. Null when it isn't this format.
export function parseVimeo(text, url) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  const ok = (list) => Array.isArray(list) && list.some((t) => Array.isArray(t?.segments) && t.segments.length);
  if (!ok(j.video) && !ok(j.audio)) return null;
  const base = new URL(String(j.base_url || ''), url).href;
  const video = (j.video || []).filter((t) => t?.segments?.length).map((t) => track(t, base));
  const audio = (j.audio || []).filter((t) => t?.segments?.length).map((t) => track(t, base));
  video.sort((a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth);
  audio.sort((a, b) => b.bandwidth - a.bandwidth);
  // DRM: Vimeo puts protected streams under /playlist/drm/...; an encrypted
  // init segment carries encv/enca/pssh boxes; a drm or encryption field.
  const drm =
    /\/playlist\/drm\//i.test(new URL(url).pathname) ||
    [...video, ...audio].some((t) => hasDrmBoxes(t.init)) ||
    /"(drm|encryption|pssh|key_?id)"\s*:/i.test(text);
  const duration = Math.max(0, ...video.map((t) => t.duration), ...audio.map((t) => t.duration)) || null;
  return { live: false, duration, protection: drm ? 'drm' : 'none', video, audio };
}
