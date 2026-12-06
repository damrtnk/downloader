// Minimal DASH (.mpd) manifest parsing: the representations of the first
// period, each with the ordered list of parts (init + segments) to fetch.
// Supports SegmentTemplate (with or without SegmentTimeline), SegmentList and
// single-file representations (SegmentBase / BaseURL only).

import { XMLParser } from 'fast-xml-parser';

const ARRAYS = new Set(['Period', 'AdaptationSet', 'Representation', 'S', 'SegmentURL', 'BaseURL', 'ContentProtection']);
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseAttributeValue: false,
  isArray: (name) => ARRAYS.has(name),
});

// ISO 8601 duration (PT1H2M3.5S) -> seconds
export function isoDuration(s) {
  if (!s) return 0;
  const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s.trim());
  if (!m) return 0;
  const [, d, h, mi, se] = m.map((x) => Number(x) || 0);
  return d * 86400 + h * 3600 + mi * 60 + se;
}

function baseOf(node, base) {
  const b = node?.BaseURL?.[0];
  const txt = typeof b === 'object' ? b['#text'] : b;
  return txt ? new URL(String(txt).trim(), base).href : base;
}

const range = (r) => (r ? r.split('-').map(Number) : null);

function fill(template, vars) {
  return template.replace(/\$(RepresentationID|Number|Time|Bandwidth)(?:%0(\d+)d)?\$|\$\$/g, (all, name, width) => {
    if (all === '$$') return '$';
    const v = String(vars[name] ?? '');
    return width ? v.padStart(Number(width), '0') : v;
  });
}

function partsFor(rep, as, period, repBase, seconds) {
  const tmpl = rep.SegmentTemplate || as.SegmentTemplate || period.SegmentTemplate
    ? { ...period.SegmentTemplate, ...as.SegmentTemplate, ...rep.SegmentTemplate }
    : null;
  const vars = { RepresentationID: rep.id, Bandwidth: rep.bandwidth };
  if (tmpl && tmpl.media) {
    const parts = [];
    const timescale = Number(tmpl.timescale) || 1;
    const startNumber = tmpl.startNumber != null ? Number(tmpl.startNumber) : 1;
    if (tmpl.initialization) parts.push({ uri: new URL(fill(tmpl.initialization, vars), repBase).href, range: null });
    const push = (number, time) => parts.push({ uri: new URL(fill(tmpl.media, { ...vars, Number: number, Time: time }), repBase).href, range: null });
    const timeline = tmpl.SegmentTimeline?.S;
    if (timeline) {
      let t = 0;
      let n = startNumber;
      const end = seconds * timescale;
      for (const s of timeline) {
        if (s.t != null) t = Number(s.t);
        const d = Number(s.d);
        let r = Number(s.r) || 0;
        if (r < 0) r = Math.max(0, Math.ceil((end - t) / d) - 1);
        for (let i = 0; i <= r; i++) {
          push(n++, t);
          t += d;
        }
      }
    } else {
      const d = Number(tmpl.duration);
      const count = Math.ceil((seconds * timescale) / d);
      for (let i = 0; i < count; i++) push(startNumber + i, i * d);
    }
    return parts;
  }
  const list = rep.SegmentList || as.SegmentList;
  if (list) {
    const parts = [];
    const init = list.Initialization;
    if (init) parts.push({ uri: init.sourceURL ? new URL(init.sourceURL, repBase).href : repBase, range: range(init.range) });
    for (const s of list.SegmentURL || []) parts.push({ uri: s.media ? new URL(s.media, repBase).href : repBase, range: range(s.mediaRange) });
    return parts;
  }
  // One file holds the whole representation.
  return [{ uri: repBase, range: null, whole: true }];
}

export function parseMpd(text, url) {
  let mpd;
  try {
    mpd = parser.parse(text).MPD;
  } catch {
    return null;
  }
  if (!mpd) return null;
  const period = mpd.Period?.[0];
  if (!period) return null;
  const seconds = isoDuration(period.duration) || isoDuration(mpd.mediaPresentationDuration);
  const periodBase = baseOf(period, baseOf(mpd, url));
  let protection = 'none';
  const video = [];
  const audio = [];
  for (const as of period.AdaptationSet || []) {
    if (as.ContentProtection) protection = 'drm';
    const asBase = baseOf(as, periodBase);
    for (const rep of as.Representation || []) {
      if (rep.ContentProtection) protection = 'drm';
      const mime = rep.mimeType || as.mimeType || '';
      const type = as.contentType || rep.contentType || mime.split('/')[0];
      if (type !== 'video' && type !== 'audio') continue; // subtitles, images
      const r = {
        id: rep.id,
        bandwidth: Number(rep.bandwidth) || 0,
        width: Number(rep.width || as.width) || null,
        height: Number(rep.height || as.height) || null,
        codecs: rep.codecs || as.codecs || '',
        lang: as.lang || null,
        parts: partsFor(rep, as, period, baseOf(rep, asBase), seconds),
      };
      (type === 'video' ? video : audio).push(r);
    }
  }
  video.sort((a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth);
  audio.sort((a, b) => b.bandwidth - a.bandwidth);
  return { live: mpd.type === 'dynamic', duration: seconds || null, protection, video, audio, periods: mpd.Period.length };
}
