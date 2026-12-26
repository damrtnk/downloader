# Big sites check: what we learned

## 2026-12-06 — Task 2.15 (the big-sites check, repeatable)

- `test/real-sites.json` now holds 32 pages: the 10 from 1.5 and the 22 of the big-sites sweep (no YouTube, no adult site, no DRM on purpose). Changes against the sweep: Instagram is the NASA JPL reel (`DgYb8u4OtaR`, with sound) instead of the silent `Chunk8-jurw`; Tumblr is NASA's own blog (`nasa.tumblr.com/post/835092274175213568`, a native Tumblr video, `64.media.tumblr.com/....mov`, no sound in the file) instead of a fan-posted anime clip. Pages that are not an official account carry a `note` (Reddit, Rumble), and so does the Twitch VOD (Twitch deletes VODs). Odysee started showing a cookie dialog that covers the player: `click` on Reject All (1110, 773) and `wait` 12 s (after 6 s only a second, unrelated 505 MB file from another stream id was listed; the HLS arrives a few seconds later and is ranked main).
- `node test/real.mjs --list` prints a dated header and an `audio` column (yes/no from ffprobe); a page with no video says why as far as its address and title tell: `login wall (...)`, `page gone (...)`, else `no video found ("<title>")`. A list entry's `note` goes into the note column.
- Threads folded (`foldPlain` in `core.js`): Threads' page carries an MPD whose 720p track has the very same address path as the plain file the `<video>` element plays (`/o1/v/t16/f2/m69/AQO6EPKQ....mp4`); only the query differs (`_nc_vs`, `efg` with `xpv_progressive` vs `dash_baseline_1_v1`, same `xpv_asset_id`), and the CDN answers that query with a progressive file with sound. Rule: a plain file whose path is a track of a downloadable manifest entry on the same page and whose length (read from its element) is within 0.5 s of the manifest's is dropped; the manifest's entry (every quality, the audio) stays and is matched to that element when ranking. Stand-in `embedded/threads/` (MPD in the HTML, `<video src="v720.mp4?_nc_vs=progressive">`); its check fails without the fold.
- Regression from 2.13 found by the first full run: X and Reddit listed their media playlists as separate entries, and the audio-only one became the main video (X 6.0 s audio vs 5.97 s video; Reddit 53.9 s vs 53.8 s: ranking prefers the longer). Cause: 2.13's signed-parts rule gives a bare child address the master's query (`?tag=14` on X, `?f=sd,...` on Reddit), and the player asks for the child bare, so the master no longer claimed it. Now a master claims both forms. Stand-in `childquery/`; its check fails without the fix. Unfixed and noted: an audio-only playlist on its own would still be ranked main when it is a few ms longer than the video.
- Vimeo stays refused: its DASH is CENC/Widevine/PlayReady even for this free public video (known since milestone 1), so the row says why.
- Real pages, 2026-12-06, `node test/real.mjs --list`, hidden window, lowest video quality. Full run: "Downloaded from 30 of 32 pages." (Vimeo: DRM; Odysee: no video found, the new cookie dialog); Odysee then rerun alone with its click, so 31 of 32:

| site | found | downloaded | quality | length | audio | note |
|---|---|---|---|---|---|---|
| w3schools (MP4 in a page) | yes (file) | yes | 320x176 | 10 s | yes | file, 0.8 MB |
| hls.js demo (HLS) | yes (hls) | yes | 320x184 | 635 s | yes | hls, 19.1 MB |
| dash.js sample (DASH) | yes (dash) | yes | 320x180 | 635 s | yes | dash, 35.1 MB |
| Wikimedia Commons (click Play) | yes (file) | yes | 1920x1080 | 172 s | yes | file, 41.4 MB |
| MDN video element (iframe) | yes (file) | yes | 960x540 | 5 s | yes | file, 0.5 MB |
| Internet Archive | yes (file) | yes | 640x360 | 596 s | yes | file, 59 MB |
| TED talk | yes (hls) | yes | 320x180 | 1152 s | yes | hls, 43.6 MB |
| Vimeo | yes (dash) | - |  |  |  | Protected by DRM. We do not download DRM-protected videos. |
| PeerTube (Framatube) | yes (hls) | yes | 426x240 | 114 s | yes | hls, 3.6 MB |
| NASA image library | yes (file) | yes | 1920x1080 | 60 s | yes | file, 34.6 MB |
| X (Prime Video UK) | yes (hls) | yes | 720x720 | 6 s | yes | hls, 0.5 MB |
| Facebook (CNN) | yes (dash) | yes | 360x360 | 44 s | yes | dash, 1.4 MB |
| Instagram reel (NASA JPL) | yes (dash) | yes | 360x640 | 107 s | yes | dash, 2.6 MB |
| TikTok (Hank Green) | yes (pieces) | yes | 576x1024 | 21 s | yes | pieces, 2.1 MB |
| Reddit (r/Unexpected) | yes (hls, file) | yes | 220x318 | 54 s | yes | hls, 2 MB; a user's post: Reddit has no official accounts |
| Twitch VOD | yes (hls) | yes | 284x160 | 3024 s | yes | hls, 87.2 MB; Twitch deletes VODs after weeks to months; replace it when it is gone |
| Twitch clip | yes (file) | yes | 1920x1080 | 32 s | yes | file, 15.5 MB |
| LinkedIn (MathWorks) | yes (file) | yes | 1270x640 | 162 s | yes | file, 5.1 MB |
| Dailymotion (Continue without accepting) | yes (hls) | yes | 512x416 | 106 s | yes | hls, 6.3 MB |
| Kick clip (spreen) | yes (hls) | yes | 1920x1080 | 45 s | yes | hls, 48.8 MB |
| Bilibili | yes (dash) | yes | 640x360 | 314 s | yes | dash, 16.1 MB |
| Rumble | yes (file) | yes | 854x480 | 104 s | yes | file, 10.1 MB; a user's upload |
| Pinterest | yes (hls) | yes | 240x424 | 58 s | yes | hls, 3.1 MB |
| Tumblr (NASA) | yes (file) | yes | 1466x480 | 15 s | no | file, 1 MB; an animation without sound (the file has none) |
| Streamable | yes (file) | yes | 852x480 | 12 s | yes | file, 2.9 MB |
| Loom | yes (hls, file) | yes | 1280x720 | 27 s | yes | hls, 8.8 MB |
| Wistia (help center) | yes (hls) | yes | 400x224 | 139 s | yes | hls, 3.4 MB |
| VK Video | yes (dash) | yes | 256x128 | 1983 s | yes | dash, 51.9 MB |
| Threads (Zuckerberg) | yes (dash) | yes | 638x360 | 39 s | yes | dash, 1.5 MB |
| Business Insider, JW Player | yes (hls) | yes | 320x180 | 3209 s | yes | hls, 89.1 MB |
| Al Jazeera, Brightcove (Reject all, Play, pre-roll) | yes (hls, file) | yes | 480x270 | 2848 s | yes | hls, 186.1 MB |
| Odysee (Brodie Robertson; Reject All) | yes (hls, file) | yes | 256x144 | 746 s | yes | hls, 11.1 MB; rerun alone after adding the click (the full run: no video found, a new cookie dialog) |
