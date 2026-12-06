# downloader

Mode: `LAB` — an experiment on a blog subdomain. Shared rules for these experiments load automatically from `~/Projects/damrtnk/CLAUDE.md`.

- Speed over perfection: build the simplest thing that works and skip the polish.
- Plan first, light: `docs/PLAN.md` holds the milestones. When I start working here and it has no task list yet, the first step is `/milestone` for milestone 0, the MVP (research, the stack, the tasks). Then build it in a fresh session with `/finish-milestone`. Every later milestone goes the same way.
- Checking that it works is still required: run it and see it behave before calling anything done.
- Commit straight to `main` and push.
- Write what we learn to `NOTES.md` as we go.
- When something here turns out reusable, propose a recipe for `~/.claude/system/cookbook/`. Add it only after my OK.

## How to run

- Install: `npm install` (Node 24).
- Window app, for people: `npm start`.
- MCP server, for agents: `bin/downloader-mcp` (stdin/stdout; the window stays hidden, add `--show` to watch). Add it to Claude Code: `claude mcp add downloader -- <repo>/bin/downloader-mcp`.
- Tests: `npm test` runs the rules for ads, labels and HLS variants without the app, the agent path over MCP, the login (agent and window; against a built app it also checks that the login cookie is stored encrypted), the safety checks and the window (incl. back/forward/bookmarks, and tabs with several downloads at once), against a local test site (it briefly opens windows). Screenshots go to `.proof/`. It tests the app from the source; `npm run test:dist` runs the same tests against the built AppImage (any built app: `DOWNLOADER_APP=<path> npm test`).
- Installers: `npm run dist` builds this system's installers into `dist/` and prints them with their sizes (Linux: `downloader-linux-x64.AppImage` and `downloader-linux-x64.deb`). Config: `electron-builder.yml`. Icon: `build/icon.svg`, rendered by `build/icon.sh`. On Fedora the .deb step needs `libcrypt.so.1` (`sudo dnf install libxcrypt-compat`; see `NOTES.md`).
- The installed app as an MCP server: `<app> --mcp`, e.g. `claude mcp add downloader -- /path/to/downloader-linux-x64.AppImage --mcp`, or `downloader --mcp` after installing the .deb.
- Real pages (needs the internet): `node test/real.mjs --list` runs `test/real-sites.json` (the 1.5 pages and the big-sites sweep, 32 pages, about 15 minutes; a page may carry `click`, `wait` and a `note`) and prints a dated table with an audio column (`--best` for the best quality); `node test/real.mjs <page-url> ...` tries any pages. Screenshots: `.proof/real/`.
- Search from the address bar against the real DuckDuckGo (needs the internet; not in `npm test`, which uses stand-in pages): `node test/search-real.mjs ["search words"]` (add `DOWNLOADER_APP=<app>` for a built app). Screenshots: `.proof/2.7/real-*.png`.
- Env: `DOWNLOADER_DIR` (download folder, default ~/Downloads), `DOWNLOADER_PROFILE` (browser profile folder), `DOWNLOADER_DEBUG=1` (log every response to stderr, with the request's Range and the Content-Range; `=2` prints whole URLs).
- Code map: `src/core.js` finds videos and downloads them; `src/address.js` decides whether the address bar got an address or search words; `src/hls.js`, `src/dash.js` and `src/vimeo.js` (Vimeo's JSON `playlist.json`) read stream manifests; `src/pieces.js` reads the MP4 header of media files a player fetches by script (in pieces, no manifest) and groups the ones that play together; `src/segments.js` downloads segmented streams; `src/embedded.js` finds stream manifests inside a page's HTML or JSON (an MPD, Bilibili's `dash` object), which `src/bodies.js` reads through the page's DevTools protocol (`src/cdp.js`, shared with `src/click.js`); `src/ads.js` tells ad addresses by the bundled list in `src/adlist/` (`adservers.txt` from Anudeep's Blacklist, MIT, its license next to it; `extra.txt` ours); `core.js` also ranks a page's videos, main one first (`rank`, `scanMedia`), and folds a plain file into the manifest track it is (`foldPlain`); `src/mcp.js` holds the MCP tools; `src/click.js` clicks for the agent (also inside cross-site iframes, also in the hidden window); `src/main.js` holds the window and the entry point.
- Smoke test of a built app (the one the release workflow runs on every system): `DOWNLOADER_APP=<app> node test/smoke.mjs [--shot <file.png>]`. Over MCP it downloads an MP4, an HLS and a DASH video and decodes them with the bundled ffmpeg (no ffprobe needed), then saves a screenshot of the window (default `.proof/smoke/window-<os>.png`), then logs in, restarts and checks that the built app keeps the login cookie encrypted on disk. Without `DOWNLOADER_APP` it tests the source.
- How to release (`.github/workflows/release.yml`, GitHub Actions, runners `ubuntu-24.04`, `windows-latest`, `macos-latest`): each runner runs `npm run dist`, installs what it built (the .deb on Linux, the installer with `/S` on Windows, the .app from the .dmg into `/Applications` on macOS), smoke-tests it and uploads the installers and the window screenshot. It never runs on a plain push.
  - Test only, started by hand: `gh workflow run release.yml`, then `gh run watch` (or `gh run list --workflow release.yml`).
  - Release: bump `version` in `package.json`, commit, then `git tag v0.1.0` and `git push origin v0.1.0`. After all three runners pass, the job `release` publishes the four files as a GitHub Release (`gh release create`), and `releases/latest/download/<file>` points at them.
  - Screenshots: `gh run download <run-id> -p 'window-*' -D .proof/2.4` (one folder per system); the installers: `-p 'installers-*'`.
- Deploy: none yet for the site. Installers: built locally with `npm run dist`, or on GitHub by the release workflow; no release published yet.
