// 2.13 without the app: which hosts count as ads, quality labels, audio-only
// HLS variants and signed HLS parts. 2.18: MPDs found inside a page's text.

import assert from 'node:assert/strict';
import { isAdUrl, adListSize } from '../src/ads.js';
import { labelOf } from '../src/core.js';
import { parseM3u8 } from '../src/hls.js';
import { findMpds, findEmbedded } from '../src/embedded.js';

const ADS = [
  'https://pubads.g.doubleclick.net/gampad/ads?iu=x',
  'https://s0.2mdn.net/videoplayback/abc.mp4',
  'https://gcdn.2mdn.net/videoplayback/id/1/file.mp4',
  'https://redirector.gvt1.com/videoplayback/id/1/source/gfp_video_ads/file.mp4',
  'https://syndication.exoclick.com/splash.php',
  'https://s3t3d2y8.afcdn.net/library/1/video.mp4',
  'https://ads.trafficjunky.net/ads?zone=1',
  'https://hw-cdn2.adtng.com/delivery/1/video.mp4',
  'https://ads.juicyads.com/video.mp4',
  'https://sf16-website-login.neutral.ttwstatic.com/obj/tiktok_web_login_static/tiktok/webapp/main/webapp-desktop/playback1.mp4',
];
const NOT_ADS = [
  'https://rr3---sn-4g5e6nzz.googlevideo.com/videoplayback?id=1',
  'https://v16-webapp-prime.tiktok.com/video/tos/alisg/x/?a=1988',
  'https://sf16-website-login.neutral.ttwstatic.com/obj/tiktok_web_static/app.js',
  'https://dl.google.com/edgedl/chrome/install.exe',
  'https://d2zihajmogu5jn.cloudfront.net/bipbop-advanced/bipbop_16x9_variant.m3u8',
  'https://cdn.jwplayer.com/manifests/tTyf8V2q.m3u8',
  'https://manifest.prod.boltdns.net/manifest/v1/hls/v4/clear/1/master.m3u8',
  'https://cdn.loom.com/sessions/raw/abc.m3u8',
  'https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4',
  'https://scontent.cdninstagram.com/v/t50/a.mp4',
  'https://notdoubleclick.net/video.mp4',
];

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };
  check(`the bundled ad list has ${adListSize()} entries`, () => assert.ok(adListSize() > 40000));
  for (const u of ADS) check(`ad: ${u.slice(0, 90)}`, () => assert.ok(isAdUrl(u)));
  for (const u of NOT_ADS) check(`not an ad: ${u.slice(0, 90)}`, () => assert.ok(!isAdUrl(u)));

  for (const [w, h, want] of [[720, 1280, '720p'], [1280, 720, '720p'], [576, 1024, '576p'], [null, 360, '360p'], [null, null, 'default']])
    check(`a ${w ?? '?'}x${h ?? '?'} picture is labelled ${want}`, () => assert.equal(labelOf(w, h, null), want));

  const master = parseM3u8(
    '#EXTM3U\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=480x270,CODECS="mp4a.40.2,avc1.4d4015"\nv270.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=120000,CODECS="mp4a.40.2"\naudio.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=90000\nnocodecs.m3u8\n',
    'https://cdn.example/m/master.m3u8'
  );
  check(`HLS variants: CODECS with no video codec, or no RESOLUTION next to ones that have it, are audio only (${master.variants.map((v) => `${v.uri.split('/').pop()}: ${v.audioOnly}`).join(', ')})`, () =>
    assert.deepEqual(master.variants.map((v) => v.audioOnly), [false, true, true])
  );

  const signed = parseM3u8(
    '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg-0.ts\n#EXTINF:4,\nseg-1.ts?own=1\n#EXTINF:4,\nhttps://other.example/seg-2.ts\n#EXT-X-ENDLIST\n',
    'https://cdn.example/s/raw.m3u8?Policy=p&Signature=s&Key-Pair-Id=k'
  );
  const uris = signed.segments.map((s) => s.uri);
  check(`HLS parts with no query of their own get the playlist's (${uris.join(', ')}; init ${signed.segments[0].map.uri})`, () =>
    assert.deepEqual(
      [signed.segments[0].map.uri, ...uris],
      [
        'https://cdn.example/s/init.mp4?Policy=p&Signature=s&Key-Pair-Id=k',
        'https://cdn.example/s/seg-0.ts?Policy=p&Signature=s&Key-Pair-Id=k',
        'https://cdn.example/s/seg-1.ts?own=1',
        'https://other.example/seg-2.ts',
      ]
    )
  );
  // 2.18: an MPD however the page's data wraps it.
  const mpd = '<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT6S"><Period><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="1" width="640" height="360" bandwidth="1"><BaseURL>https://cdn.example/v.mp4?a=1&amp;b=2</BaseURL></Representation></AdaptationSet></Period></MPD>';
  const json = (x) => JSON.stringify(x).replace(/</g, '\\u003C').replace(/\//g, '\\/');
  for (const [how, text] of [
    ['as XML', `<html>${mpd}</html>`],
    ['JSON-escaped in HTML', `<script>{"dash_manifest":${json(mpd)},"x":1}</script>`],
    ['a JSON string inside a JSON string', JSON.stringify({ payload: json({ video_dash_manifest: mpd }) })],
    ['URL-encoded in JSON', JSON.stringify({ manifest: encodeURIComponent(mpd) })],
    ['in HTML entities', `<div data-x="${mpd.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}"></div>`],
  ]) {
    const found = findMpds(text);
    const m = findEmbedded(text, 'https://www.example/page')[0];
    check(`an MPD ${how} is found (${found.length}) and read: ${m?.video[0]?.height}p, ${m?.duration} s, ${m?.video[0]?.parts[0].uri}`, () =>
      assert.ok(found.length === 1 && found[0] === mpd.slice(mpd.indexOf('<MPD')) && m.video[0].parts[0].uri === 'https://cdn.example/v.mp4?a=1&b=2' && m.duration === 6)
    );
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Offers test: ${r.length} checks passed`),
    (e) => {
      console.error('Offers test FAILED:', e.message);
      process.exit(1);
    }
  );
}
