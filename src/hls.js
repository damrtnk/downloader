// Minimal HLS (.m3u8) playlist parsing: enough to tell master from media
// playlists, pick the best variant, sum the duration and spot encryption/DRM.

const DRM_KEYFORMATS = [
  'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed', // Widevine
  '9a04f079-9840-4286-ab92-e65be0885f95', // PlayReady
  'com.apple.streamingkeydelivery', // FairPlay
  'com.microsoft.playready',
];

export function parseAttrs(s) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(s))) out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
}

// Returns 'none', 'drm' (real DRM: Widevine, PlayReady, FairPlay, SAMPLE-AES)
// or 'encrypted' (plain AES-128). Both non-'none' values are refused in v1.
export function protectionOf(keys) {
  let result = 'none';
  for (const k of keys) {
    const method = (k.METHOD || 'NONE').toUpperCase();
    if (method === 'NONE') continue;
    const format = (k.KEYFORMAT || '').toLowerCase();
    if (method.startsWith('SAMPLE-AES') || DRM_KEYFORMATS.some((f) => format.includes(f))) return 'drm';
    result = 'encrypted';
  }
  return result;
}

// Codecs that carry pictures; a variant whose CODECS names none of them is audio only.
const VIDEO_CODECS = /^(avc[1-4]|hvc1|hev1|dvh1|dvhe|vp0?[89]|vp09|av01|mp4v)/i;

// A part's address. Like the players of signed CDNs (CloudFront: Policy,
// Signature, Key-Pair-Id), a relative address with no query of its own on the
// playlist's own server gets the playlist's query: a bare part would get 403.
export function partUrl(u, baseUrl) {
  const out = new URL(u, baseUrl);
  const base = new URL(baseUrl);
  const relative = !/^[a-z][a-z0-9+.-]*:/i.test(u);
  if (relative && !u.includes('?') && base.search && out.origin === base.origin) out.search = base.search;
  return out.href;
}

export function parseM3u8(text, baseUrl) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U')) return null;
  const abs = (u) => partUrl(u, baseUrl);
  const keys = [];
  const variants = [];
  const renditions = [];
  let duration = 0;
  const segments = []; // { uri, range: [start, end] | null, map: { uri, range } | null }
  let map = null;
  let pendingRange = null;
  let nextOffset = 0;
  const byteRange = (spec, defaultStart) => {
    const [len, off] = spec.split('@').map(Number);
    const start = Number.isFinite(off) ? off : defaultStart;
    return [start, start + len - 1];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-KEY:') || l.startsWith('#EXT-X-SESSION-KEY:')) {
      keys.push(parseAttrs(l.slice(l.indexOf(':') + 1)));
    } else if (l.startsWith('#EXT-X-STREAM-INF:')) {
      const a = parseAttrs(l.slice(18));
      const uri = lines.slice(i + 1).find((x) => !x.startsWith('#'));
      if (uri) {
        variants.push({
          uri: abs(uri),
          bandwidth: Number(a.BANDWIDTH) || 0,
          resolution: a.RESOLUTION || null,
          codecs: a.CODECS || null,
          audio: a.AUDIO || null,
        });
      }
    } else if (l.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttrs(l.slice(13));
      if (a.URI) {
        renditions.push({
          uri: abs(a.URI),
          type: a.TYPE,
          group: a['GROUP-ID'],
          isDefault: a.DEFAULT === 'YES',
          name: a.NAME || '',
        });
      }
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(l.slice(11));
      map = { uri: abs(a.URI), range: a.BYTERANGE ? byteRange(a.BYTERANGE, 0) : null };
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = byteRange(l.slice(17), nextOffset);
    } else if (l.startsWith('#EXTINF:')) {
      duration += parseFloat(l.slice(8)) || 0;
    } else if (!l.startsWith('#') && variants.length === 0) {
      segments.push({ uri: abs(l), range: pendingRange, map });
      if (pendingRange) nextOffset = pendingRange[1] + 1;
      pendingRange = null;
    }
  }
  variants.sort((a, b) => b.bandwidth - a.bandwidth);
  // Audio only: its CODECS name no video codec, or it has no RESOLUTION and
  // no CODECS while other variants have a RESOLUTION.
  const anyResolution = variants.some((v) => v.resolution);
  for (const v of variants)
    v.audioOnly = v.codecs ? !v.codecs.split(',').some((c) => VIDEO_CODECS.test(c.trim())) : anyResolution && !v.resolution;
  return {
    isMaster: variants.length > 0,
    variants,
    renditions,
    duration,
    segments,
    ended: lines.includes('#EXT-X-ENDLIST'),
    protection: protectionOf(keys),
  };
}

// The audio rendition that belongs with a variant, if audio comes separately.
export function audioFor(variant, renditions) {
  if (!variant?.audio) return null;
  const group = renditions.filter((r) => r.type === 'AUDIO' && r.group === variant.audio);
  return group.find((r) => r.isDefault) || group[0] || null;
}
