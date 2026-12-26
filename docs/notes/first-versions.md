# First versions: what we learned

## 2026-12-06 — Building v0.1 (agent first)

- Watching the network with `session.webRequest.onResponseStarted` finds videos well. A plain file is a `media` request with a `video/*` type. A stream is an `.m3u8` URL or a `mpegurl` type. Video players play the HLS variant playlists too, so they are folded under their master, giving one entry per video.
- The bundled `ffmpeg-static` 7.0.2 (a static Linux build) crashes with SIGSEGV as soon as it opens an HTTPS URL. Local tests over `http://127.0.0.1` hid this; only a real site showed it. Fix, which is also the better design: the built-in browser fetches every segment itself, with the page's cookies and network stack, and ffmpeg only remuxes local files. This is how Video DownloadHelper does it too.
- Chromium cancels an app request whose `Referer` header comes from another site ("invalid referrer"). Fix: the request carries the Referer in a marker header, which `onBeforeSendHeaders` turns into a real `Referer`. A test CDN on another site, which checks the Referer, proves it.
- A hidden Electron window paints once and then stops, so screenshots hang. Fix: in agent mode the browser view renders offscreen (`offscreen: true`) and the last painted frame is kept.
- Playwright's Electron launcher (`_electron.launch`) hangs on this app, while a minimal app works; the cause is not found. Workaround: start the app with `--remote-debugging-port` and use `chromium.connectOverCDP`. The page view lives in its own browser profile, which Playwright doesn't list, so it is captured through the DevTools `/json/list` endpoint.
- Real pages tried over MCP: w3schools (a plain MP4, found right away), Wikimedia Commons (found only after the agent took a screenshot and clicked Play; downloaded 480p WebM, 172 s), and the hls.js demo (HLS 1080p, the full 634 s / 466 MB in about a minute).

## 2026-12-06 — Milestone 1 (more sites)

- DASH reuses the HLS path: the manifest gives an ordered list of parts per track (SegmentTemplate with or without a timeline, SegmentList, or one file fetched in 8 MB byte ranges); the browser fetches them, ffmpeg remuxes. MPD parsing uses `fast-xml-parser`.
- Logins: `show_window` opens a normal visible window on the agent's browser profile. Chromium writes cookies to disk lazily, so the app flushes them when that window closes and before quitting; then the login survives a restart. Session cookies (no expiry) are dropped on quit, as in a normal browser.
- Electron grants every permission (camera, mic, location, notifications) unless told otherwise; the app now denies all but fullscreen and clipboard writes. A page could also start downloads by itself, which were saved silently; now they are cancelled and videos among them are listed instead.
- `getUserMedia` on a machine without a camera fails with NotFoundError before any permission check, so the safety test checks `navigator.permissions` states instead.
- The MCP SDK client times out a request after 60 s by default. A `download_video` with a long `wait_seconds` needs a longer client timeout (the tests use 15 min). Other agents' clients may have their own limits; polling `download_status` is the safe way.
- Vimeo serves DASH with real DRM (CENC, Widevine and PlayReady) even for a free public video, so the app refuses it.

Real-site check, 2026-12-06 (`node test/real.mjs --list`, lowest quality):

| site | found | downloaded | quality | length | note |
|---|---|---|---|---|---|
| w3schools (MP4 in a page) | yes (file) | yes | 320x176 | 10 s | file, 0.8 MB |
| hls.js demo (HLS) | yes (hls) | yes | 320x184 | 635 s | hls, 19.1 MB |
| dash.js sample (DASH) | yes (dash) | yes | 320x180 | 635 s | dash, 35.1 MB |
| Wikimedia Commons (click Play) | yes (file) | yes | 1920x1080 | 172 s | file, 41.4 MB |
| MDN video element (iframe) | yes (file) | yes | 640x360 | 596 s | file, 59 MB |
| Internet Archive | yes (file) | yes | 640x360 | 596 s | file, 59 MB |
| TED talk | yes (hls, file) | yes | 320x180 | 1152 s | hls, 43.6 MB |
| Vimeo | yes (dash) | - |  |  | refused: DRM |
| PeerTube (Framatube) | yes (hls) | yes | 426x240 | 114 s | hls, 3.6 MB |
| NASA image library | yes (file) | yes | 1920x1080 | 60 s | file, 34.6 MB |

Downloaded from 9 of 10 pages; the 10th is DRM-protected and refused on purpose.

## 2026-12-06 — Big-sites sweep (before 2.12–2.15)

22 public pages, one per big site (no YouTube, no login), through `node test/real.mjs` and a scratch MCP probe with `DOWNLOADER_DEBUG=1`; lowest quality. 16 downloaded.

| site | page | result | why not / note |
|---|---|---|---|
| X | x.com/primevideouk/status/1578401165338976258 | hls, 6 s, audio | a poll tweet shows no video logged out |
| Facebook | facebook.com/cnn/videos/10155529876156509/ | not supported | 19 script-fetched parts from 3 fbcdn files (video and audio apart), ranges in `bytestart`/`byteend`, no .mpd |
| Instagram | instagram.com/reel/Chunk8-jurw/ | not supported | cdninstagram mp4 files fetched by script, no manifest; only a cookie dialog |
| TikTok | tiktok.com/@hankgreen1/video/7047596209028074758 | wrong video | offered the login dialog's promo clip; the real video is a progressive MP4 fetched by script (`v16-webapp-prime.tiktok.com`) |
| Reddit | reddit.com/r/Unexpected/comments/1cl9h0u | file, 53 s, audio | r/aww/90bu6w downloaded silent (the source probably is) |
| Twitch VOD | twitch.tv/videos/2929921638 | hls, 3024 s, audio | |
| Twitch clip | clips.twitch.tv/FaintLightGullWholeWheat | file, 32 s, audio | |
| LinkedIn | linkedin.com/posts/the-mathworks_…-7151241570371948544-4Gu7 | file, 162 s, audio | |
| Dailymotion | dailymotion.com/video/x3z49k | hls, 106 s, audio | only with `--show`: clicks in the hidden window did nothing on the consent dialog |
| Kick clip | kick.com/spreen/clips/clip_01J8RGZRKHXHXXKJEHGRM932A5 | hls, 45 s, audio | |
| Bilibili | bilibili.com/video/BV12N4y1M7rh | not supported | two .m4s files (`-30016` video, `-30216` audio), each fetched ~20 times by Range; list in the page's JSON `dash` object |
| Rumble | rumble.com/vdmum1-… | file, 104 s, audio | |
| Pinterest | pinterest.com/pin/664281013778109217/ | hls, 58 s, audio | |
| Tumblr | maskofthedragon.tumblr.com/post/626907179849564160/ | file, 8 s, audio | needed a cookie click and the player's play icon; not an official account |
| Streamable | streamable.com/moo | file, 12 s, audio | |
| Loom | loom.com/share/43d05f362f734614a2e81b4694a3a523 | hls found, download failed | parts are signed CloudFront URLs: the player adds the manifest's `?Policy=…&Signature=…` to each part; a bare part gives 403 |
| Wistia | support.wistia.com/en/articles/8233354-embedding-your-media | hls, 139 s, audio | |
| VK | vkvideo.ru/video-18403220_456239696 | dash, 1983 s, audio | |
| Threads | threads.com/@zuck/post/C9xRqbNPbx2 | file, 39 s, audio | |
| JW Player | businessinsider.com/how-illegal-sports-betting-actually-works-2026-11 | hls, audio only | the lowest "quality" is the audio-only rendition |
| Brightcove | aljazeera.com/video/al-jazeera-world/2026/11/22/coxs-bazar-rohingya-life-in-exile | hls, 2848 s, audio | only with `--show` (Reject all, Play, wait out the pre-roll); the ad was offered as a "file" |
| Odysee | odysee.com/@BrodieRobertson:5/apple-is-tracking-… | hls, 746 s, audio | |

Desk research the same day (yt-dlp extractors): Facebook/Instagram/Threads embed a DASH MPD in page or GraphQL JSON (URL-encoded) plus progressive SD/HD MP4s; Bilibili has its own JSON `dash` object; TikTok's file URLs come from page JSON (the player's own requests are already signed). No site on the list uses a YouTube-style cipher on public video.

YouTube, researched 2026-12-06, not built: OLG Hamburg (21 Nov 2024, 5 U 54/23) upheld that YouTube's "rolling cipher" is an effective technical protection measure (§ 95a UrhG) in the youtube-dl / Uberspace case. Video DownloadHelper's Chrome build does no YouTube (Chrome Web Store rules); its Firefox and Edge builds do, method undocumented. Since about April 2025 YouTube's web player streams through SABR (POST, UMP-framed responses) and needs a GVS PO token, so only the real player can fetch the stream.
