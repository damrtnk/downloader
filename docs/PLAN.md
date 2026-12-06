# Plan

## Now

- Working on: Milestone 1
- Stopped at: all tasks of milestone 1 done, 2026-12-06
- Next: the end check of milestone 1 (user), then `/milestone` for milestone 2 in a fresh session, then `/finish-milestone`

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

## Milestone 1 — More sites

Goal: the app downloads from the sites where other tools fail: DASH streams, the quality you ask for, and pages behind a login it remembers like a normal browser. Nothing leaves the user's computer. A repeatable check over real public pages shows how many it handles.

- [x] 1.1 DASH downloads (2026-12-06: 19 MCP checks; real dash.js page: 4K, 634 s, 896 MB)
  - Done when: on the local test site, a DASH stream (separate video and audio, two qualities) is listed as downloadable at its best quality, and download_video saves an MP4 with the right length, height and audio (ffprobe); a DASH stream marked with DRM (ContentProtection) is refused with the reason; one real public DASH player page downloads.
- [x] 1.2 Quality choice (2026-12-06: MCP and window tests)
  - Done when: list_videos shows each stream's qualities; download_video with quality "360p" saves a 360p file and without it the best one; the window shows a quality menu next to Download.
- [x] 1.3 Log in, then download; the login is remembered (2026-12-06: login test, 8 checks)
  - Done when: a new tool show_window opens the agent's browser as a visible window so I can log in by hand; after I close it, the agent's downloads use that login (local test: a page that serves its video only with a login cookie downloads after a login in the shown window, and fails without it); after the app restarts, the login still works.
- [x] 1.4 Safe like a normal browser (2026-12-06: safety test, 7 checks; the port check catches an open port)
  - Done when: a page asking for the camera, microphone, location or notifications is refused (test page shows "denied"); a download the page starts by itself is not saved silently (agent mode: listed as found, not saved; window: not saved without a click); the app opens no network port (only stdin/stdout for MCP; checked with `ss`); pages get no access to the app or the computer (no Node.js in pages, sandbox on).
- [x] 1.5 Real-site check (2026-12-06: 9 of 10 pages; the 10th, Vimeo, is DRM and refused; table in NOTES.md)
  - Done when: `node test/real.mjs --list` runs a list of about 10 public pages with video (no DRM, nothing pirated) and prints a table: page, found, downloaded, quality, length; the result is recorded in NOTES.md with the date.
- End check: ask the agent in Claude Code to download from a page of your choice, one that needs a login if you have one, and play the file.

## Milestone 2 — Downloadable

Goal: people can install it: a Linux AppImage, unsigned Windows and macOS builds, and the download page on downloader.damrtnk.com (first public deploy).
