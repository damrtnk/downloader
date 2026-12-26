# Milestone 1 — More sites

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
- End check: moved into milestone 2's end check (2026-12-06): the installed app does the same.
