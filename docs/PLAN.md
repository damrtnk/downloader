# Plan

## Now

- Working on: Milestone 1 (being planned)
- Stopped at: Milestone 0 done, 2026-12-06
- Next: agree on milestone 1, then build it

## Format

A LAB plan is light. Milestones run in order; each has a goal and tasks. Each task says when it is done as behavior: what opens, what shows up, what a command prints. Claude proves it (runs it, tests, screenshots). No branches: commits go straight to `main`. No checks in the middle: at the end of a milestone I get one check of 2–5 steps. Steps only I can do are marked **YOUR STEP**, with the exact clicks. Tick tasks off as they are done. `/milestone` plans the next milestone; after my OK Claude builds it right away.

```
## Milestone N — <name>

Goal: <what works at the end>

- [ ] N.1 <task>
  - Done when: <what opens and what shows up>
```

## Milestone 0 — MVP ✓ (2026-12-06)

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
