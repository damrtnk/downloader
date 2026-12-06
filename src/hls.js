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

export function parseM3u8(text, baseUrl) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U')) return null;
  const abs = (u) => new URL(u, baseUrl).href;
  const keys = [];
  const variants = [];
  const renditions = [];
  let duration = 0;
  let segments = 0;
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
    } else if (l.startsWith('#EXTINF:')) {
      duration += parseFloat(l.slice(8)) || 0;
      segments++;
    }
  }
  variants.sort((a, b) => b.bandwidth - a.bandwidth);
  return {
    isMaster: variants.length > 0,
    variants,
    renditions,
    duration,
    segments,
    protection: protectionOf(keys),
  };
}

// The audio rendition that belongs with a variant, if audio comes separately.
export function audioFor(variant, renditions) {
  if (!variant?.audio) return null;
  const group = renditions.filter((r) => r.type === 'AUDIO' && r.group === variant.audio);
  return group.find((r) => r.isDefault) || group[0] || null;
}
