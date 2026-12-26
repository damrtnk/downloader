# Milestone 0 — MVP ✓ (2026-12-06)

Goal: an agent opens a page in the app over MCP, sees the videos the page plays, and downloads them; a person can do the same in the window. Electron, Linux first (research and stack: `NOTES.md`).

- [x] 0.1 Find videos — open a page, watch every response, list plain files and HLS streams once each; refuse DRM and encrypted streams with the reason.
  - Done when: `open_page` on the local test site lists 4 videos (MP4, HLS with 2 qualities, HLS with separate audio from a Referer-checking CDN, DRM stream refused).
- [x] 0.2 Download — plain files keep their format, HLS saves as MP4 at the best quality; segments are fetched by the built-in browser, ffmpeg only remuxes.
  - Done when: each download is a playable file with the right length, size and audio (ffprobe); real pages: w3schools MP4, Wikimedia WebM after a click on Play, hls.js demo 1080p 634 s.
- [x] 0.3 Agent tools — `open_page`, `list_videos`, `download_video`, `download_status`, `screenshot`, `click` over MCP; the window stays hidden (`--show` to watch).
  - Done when: the MCP test passes 11 checks; the screenshot shows the page.
- [x] 0.4 Window — address bar, the page, the "Found videos" panel with Download buttons.
  - Done when: the window test passes 4 checks; `.proof/gui-downloaded.png` shows the saved file and the disabled DRM button.
- End check (open): add the MCP server to Claude Code, ask it to download a video from a page, play the file.
