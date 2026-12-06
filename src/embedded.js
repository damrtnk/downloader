// Stream manifests a page carries inside its own data (its HTML or a JSON
// answer), not as a file of their own:
//   - a DASH manifest (MPD) as a string: Facebook, Instagram and Threads put
//     one in the page's JSON (`dash_manifest_xml_string`, `video_dash_manifest`),
//     JSON-escaped (`<MPD ...`); others may URL-encode it (`%3CMPD`) or
//     HTML-escape it (`&lt;MPD`). Found generically, whatever the field's name.
//   - Bilibili's own JSON `dash` object (`window.__playinfo__` in the page, or
//     the playurl API): every quality the viewer may watch, and the audio.
// Only text is searched, only for these markers; nothing in it is run.

import { parseMpd } from './dash.js';

const MAX_FOUND = 8;
const MAX_DEPTH = 4;
const MAX_SCAN = 4 * 1048576; // how far a string's ends are looked for

// Quick test: is anything worth a closer look in this text?
export const MARKERS = /<MPD[\s>]|%3CMPD|\\u003CMPD|&lt;MPD|"dash"\s*:\s*\{/i;

const evenBackslashes = (t, i) => {
  let n = 0;
  while (i - 1 - n >= 0 && t[i - 1 - n] === '\\') n++;
  return n % 2 === 0;
};

// The JSON string literal around position i: [start quote, end quote].
function stringAround(t, i) {
  let s = i;
  for (;;) {
    s = t.lastIndexOf('"', s - 1);
    if (s < 0 || i - s > MAX_SCAN) return null;
    if (evenBackslashes(t, s)) break;
  }
  let e = i;
  for (;;) {
    e = t.indexOf('"', e + 1);
    if (e < 0 || e - i > MAX_SCAN) return null;
    if (evenBackslashes(t, e)) break;
  }
  return [s, e];
}

const ENTITIES = { lt: '<', gt: '>', quot: '"', amp: '&', apos: "'", '#39': "'", '#x27': "'" };
const unescapeHtml = (s) => s.replace(/&(lt|gt|quot|amp|apos|#39|#x27);/g, (_, n) => ENTITIES[n]);

function search(t, depth, out) {
  if (depth > MAX_DEPTH) return;
  const re = /<MPD[\s>]|\\u003cMPD|%3CMPD|&lt;MPD/gi;
  let m;
  while ((m = re.exec(t)) && out.length < MAX_FOUND) {
    const i = m.index;
    const mark = m[0];
    let next = i + mark.length; // where the search goes on
    if (mark.startsWith('\\') || (mark.startsWith('<') && /^[^>]*\\"/.test(t.slice(i, i + 4000)))) {
      // Inside a JSON string: decode the whole string, look again.
      const at = stringAround(t, i);
      if (at) {
        try {
          const inner = JSON.parse(t.slice(at[0], at[1] + 1));
          if (typeof inner === 'string') search(inner, depth + 1, out);
        } catch {}
        next = at[1] + 1;
      }
    } else if (mark[0] === '%') {
      // URL-encoded: the run of characters a URL-encoded value may hold.
      let s = i;
      while (s > 0 && /[A-Za-z0-9%._~*'()!+-]/.test(t[s - 1]) && i - s < MAX_SCAN) s--;
      let e = i;
      while (e < t.length && /[A-Za-z0-9%._~*'()!+-]/.test(t[e]) && e - i < MAX_SCAN) e++;
      try {
        search(decodeURIComponent(t.slice(s, e).replace(/\+/g, ' ')), depth + 1, out);
      } catch {}
      next = e;
    } else if (mark[0] === '&') {
      const end = t.indexOf('&lt;/MPD&gt;', i);
      if (end > 0) {
        search(unescapeHtml(t.slice(i, end + 12)), depth + 1, out);
        next = end + 12;
      }
    } else {
      // Plain XML.
      const end = t.indexOf('</MPD>', i);
      if (end > 0) {
        const xml = t.slice(i, end + 6);
        if (!out.includes(xml)) out.push(xml);
        next = end + 6;
      }
    }
    re.lastIndex = Math.max(re.lastIndex, next);
  }
}

// Every MPD inside a text, decoded (JSON strings, URL-encoding, HTML entities,
// also nested).
export function findMpds(text) {
  const out = [];
  search(String(text), 0, out);
  return out;
}

// The JSON object that starts at t[i] ("{"), as text; null if it doesn't end.
function objectAt(t, i) {
  let depth = 0;
  let inString = false;
  for (let e = i; e < t.length && e - i < MAX_SCAN; e++) {
    const c = t[e];
    if (inString) {
      if (c === '\\') e++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return t.slice(i, e + 1);
  }
  return null;
}

const fileOf = (t) => t?.baseUrl || t?.base_url;

// Bilibili's `dash` objects in a text (raw JSON, in the page or an API answer).
export function findBiliDash(text) {
  const t = String(text);
  const out = [];
  const re = /"dash"\s*:\s*\{/g;
  let m;
  while ((m = re.exec(t)) && out.length < MAX_FOUND) {
    const json = objectAt(t, m.index + m[0].length - 1);
    if (!json) continue;
    try {
      const o = JSON.parse(json);
      if (Array.isArray(o?.video) && o.video.some(fileOf)) out.push(o);
    } catch {}
    re.lastIndex = m.index + json.length;
  }
  return out;
}

// A Bilibili `dash` object in the shape parseMpd returns. Each track is one
// file (SegmentBase); the download fetches it whole.
export function parseBiliDash(o, url) {
  const track = (t) => {
    const init = (t.SegmentBase || t.segment_base)?.Initialization || (t.SegmentBase || t.segment_base)?.initialization;
    return {
      id: String(t.id ?? ''),
      bandwidth: Number(t.bandwidth) || 0,
      width: Number(t.width) || null,
      height: Number(t.height) || null,
      codecs: t.codecs || '',
      init: /^\d+-\d+$/.test(init || '') ? init.split('-').map(Number) : null,
      parts: [{ uri: new URL(String(fileOf(t)), url).href, range: null, whole: true }],
    };
  };
  const video = o.video.filter(fileOf).map(track);
  const audio = (Array.isArray(o.audio) ? o.audio : []).filter(fileOf).map(track);
  video.sort((a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth);
  audio.sort((a, b) => b.bandwidth - a.bandwidth);
  // A field naming DRM with a value set (bangumi and paid videos).
  const drm = /"(drm\w*|widevine\w*|pssh|key_?id)"\s*:\s*(?!null|0\b|false|""|\[\]|\{\})/i.test(JSON.stringify(o));
  return { live: false, duration: Number(o.duration) || null, protection: drm ? 'drm' : 'none', video, audio };
}

// Every stream manifest in a page's text, each already parsed (parseMpd's shape),
// with `format`: "mpd" or "bilibili".
export function findEmbedded(text, url) {
  const found = [];
  for (const xml of findMpds(text)) {
    const m = parseMpd(xml, url);
    if (m && (m.video.length || m.audio.length)) found.push({ format: 'mpd', ...m });
  }
  for (const o of findBiliDash(text)) {
    const m = parseBiliDash(o, url);
    if (m.video.length) found.push({ format: 'bilibili', ...m });
  }
  return found;
}
