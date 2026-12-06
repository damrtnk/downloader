# Plan

## Now

- Working on: Milestone 2
- Stopped at: 2.3 built up to the step before going public (LICENSE, README, history scan empty, preview in `.proof/2.3/readme-preview.png`), 2026-12-06. Waiting for the OK to make the repo public.
- Next: 2.3 README and the history scan (stops before the repo goes public; asks together about the first release in 2.4), then 2.4, 2.5 (YOUR STEP), 2.6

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
- End check: moved into milestone 2's end check (2026-12-06): the installed app does the same.

## Milestone 2 — Downloadable

Goal: anyone finds the app at downloader.damrtnk.com and installs it from GitHub: a Linux AppImage and .deb, an unsigned Windows installer and an unsigned macOS build for Apple Silicon. GitHub builds and tests each one on its own system and publishes them as a GitHub Release. The installed app works in its window and as an MCP server for agents. The repo goes public; its README is the main landing page. The site has its first public deploy.

Checked 2026-12-06 (research in `NOTES.md`, "Research for milestone 2"): git clean and in sync with `origin`; Node 24.21.0, npm 11.19.0; electron-builder 26.18.0 is current. `downloader.damrtnk.com` has no DNS record. The repo `damrtnk/downloader` is private and has no LICENSE file (`package.json` says MIT). Its 13 commits carry the author name "david" with GitHub's no-reply address. Windows and macOS builds need their own systems, so GitHub Actions builds each on its own runner: `ubuntu-24.04`, `windows-latest`, `macos-latest` (arm64). That is free for public repos. Workers static assets take files up to 25 MiB, so the installers live on GitHub Releases (up to 2 GiB a file, no bandwidth limit). The page links to `releases/latest/download/<file>`, which always points at the newest release. Workers Builds can build from a subfolder (Settings → Build → Root directory). electron-builder does not sign by default; `mac.identity: "-"` signs ad hoc, so macOS offers "Open Anyway" and doesn't call the app "damaged". The right-click → Open bypass is gone since macOS 15. Windows: SmartScreen gives "More info → Run anyway", but Smart App Control blocks unsigned apps with no bypass. An AppImage may hit Ubuntu 24.04's sandbox restriction; the .deb installs an AppArmor profile, so it works there with the sandbox on.

Decided 2026-12-06 (planning): fully open source, the repo goes public. The README on GitHub is the main landing page; the site is a landing page in the spirit of ghostty.org, which I like, never a copy of it. The commits keep the author name "david". Linux gets both an AppImage and a .deb. A new recipe for desktop releases is OK (2.6). Changed 2026-12-06 after the first 5 looks ("AI slop"): the site only presents the product on one insanely simple screen and its main link goes to GitHub; nothing is downloaded from the site; downloads, install steps and the agent commands live in the README and the GitHub Release.

- [x] 2.1 Linux builds, tested as installed (2026-12-06: AppImage 141.8 MB, .deb 121.1 MB; 40 checks pass against the AppImage)
  - What: electron-builder packs the app as "Downloader" into `downloader-linux-x64.AppImage` and `downloader-linux-x64.deb`. Icon: the brand's purple square (`#4B2A85`) with a white down arrow. The bundled ffmpeg works inside the package, with its license file next to it. The installed app runs as an MCP server with `--mcp`. No auto-update, and nothing phones home.
  - Done when: `npm run dist` prints the two files and their sizes. `npm test` passes against the built AppImage instead of the source: MCP downloads of an MP4, an HLS and a DASH video play (ffprobe); the login, safety (sandbox on) and window tests pass. A screenshot shows the AppImage's window and its icon.
- [x] 2.2 The landing page: one simple screen, local (2026-12-06: look "mark" picked in round 2; site tests 8 checks; one screen at both sizes)
  - What: a static page in `site/` (served from `site/public/`): plain HTML, CSS and at most a little JavaScript of its own, nothing loaded from another site. US English in my voice (`~/Projects/damrtnk/brand/voice.md`). It only presents the product and sends people to GitHub: the name, what the app does in one line, at most a picture of the app and a line or two more, and one main link to github.com/damrtnk/downloader (downloads, install steps, agent commands and source are there). Insanely simple: no cards, no download buttons, no install steps, little text; the whole page fits on one screen at 1280×800 and 390×844, or nearly. Round 1 (5 looks with the full content) was rejected as AI slop. Round 2: Claude makes 2–3 such variants, iterates each through screenshots and self-critique, and I pick one (a stop). The others are deleted, and only the picked one is refined. `site/wrangler.jsonc` claims `downloader.damrtnk.com` (recipe `cloudflare-static-site.md`).
  - Done when: screenshots of each round-2 variant at 390×844 and 1280×800 (light and dark if it has both) are in `.proof/2.2/round2/`; after my pick only that page is left in `site/public/`. `npm test` in `site/` passes. It checks that the main link goes to https://github.com/damrtnk/downloader, that nothing loads from another site, the contrast, and that the page fits on one screen at both sizes (or says how far it scrolls). `npx wrangler dev` serves the page.
  - Note from 2.1: the AppImage refuses to start without Chromium's sandbox, so it won't run on Ubuntu 24.04 and later (their AppArmor rule blocks the sandbox for AppImages); the install steps send Ubuntu users to the .deb (decided by me 2026-12-06: keep the sandbox, no start without it). MCP commands: `claude mcp add downloader -- /path/to/downloader-linux-x64.AppImage --mcp`; after the .deb: `claude mcp add downloader -- downloader --mcp`.
- [ ] 2.3 Ready to go public, the README as the main landing page
  - What: a LICENSE file (MIT). The README is the main landing page, in my voice: what the app does in one line, a screenshot of the window, the download links (the same `releases/latest/download/` links as the site), the install steps, using it from an agent over MCP, the lines it won't cross, running from source, and a link to the site. A check of the whole history for secrets and personal data. Then the repo goes public (**hard to undo**, asked again first: anyone can read the code and the whole history, and making it private later doesn't remove copies).
  - Done when: a scan of every commit finds no keys, tokens or personal data (the command and its empty output go into `NOTES.md`); `gh repo view` shows `PUBLIC`; a screenshot of github.com/damrtnk/downloader shows the README with its screenshot and links.
  - Note from 2.1: `package.json` now has `author` damrtnk <d@damrtnk.com> (the brand's public contact address; the .deb's Maintainer field needs an email) and `homepage` https://downloader.damrtnk.com.
- [ ] 2.4 Builds for Windows and macOS on GitHub, first release
  - What: a GitHub Actions workflow builds on three runners. Linux x64 builds the two Linux files. Windows x64 builds `downloader-windows-x64-setup.exe`, an unsigned installer. macOS arm64 builds `downloader-macos-arm64.dmg`, signed ad hoc. Each runner smoke-tests the app it built: over MCP the app opens the local test site and downloads an MP4, an HLS and a DASH video, which play. Each runner also takes a screenshot of the app's window. A run started by hand only tests. Pushing the tag `v0.1.0` also publishes the four files as a GitHub Release (**the first public release**, asked together with going public in 2.3).
  - Done when: a run started by hand passes on all three runners; the three window screenshots are saved in `.proof/2.4/`; release v0.1.0 lists the four files; `curl -sIL` on each `releases/latest/download/<file>` link ends in `200` with that file's size; the AppImage downloaded from the release passes the MCP test on this machine.
  - Note from 2.1: `electron-builder.yml` already has the Windows (nsis x64) and macOS (dmg arm64, `identity: "-"`) targets and file names; `npm run dist` builds the targets of the system it runs on, then prints the files and sizes. `publish: null` (no update feed), so the release is published another way (e.g. `gh release create`). `npm run test:dist` sets `DOWNLOADER_APP` the POSIX way; on Windows set the env var in the workflow and point it at the installed or unpacked app (`dist/win-unpacked/Downloader.exe`, `dist/mac-arm64/Downloader.app/Contents/MacOS/Downloader`). The safety test's sandbox and connection checks read `/proc` and `ss`, so they are Linux only. The proof screenshot came from a throwaway script (CDP capture of the window plus `_NET_WM_ICON` via xprop under Xwayland, `NOTES.md`).
  - Note from 2.2: the README's agent commands (2.3) should assume the installed app lives at `%LOCALAPPDATA%\Programs\downloader\Downloader.exe` (Windows, read from electron-builder's source: a one-click per-user install uses the package name for the folder) and `/Applications/Downloader.app/Contents/MacOS/Downloader` (macOS), and that `--mcp` works over stdio there. Check both on the runners and fix the README if either differs.
  - Note from 2.3: the README (the only place with downloads, install steps and agent commands, since the site links to GitHub) states as fact, unmarked: Windows installs per user without admin at `C:\Users\<you>\AppData\Local\Programs\downloader\Downloader.exe` (written out in full instead of `%LOCALAPPDATA%`, which only cmd expands, not PowerShell), SmartScreen shows More info → Run anyway; macOS at `/Applications/Downloader.app/Contents/MacOS/Downloader`, Open Anyway in Privacy & Security; `--mcp` over stdio on both. Fix the README sections "Install" and "Use it from an agent" if a runner shows otherwise.
- [ ] 2.5 The page goes live on downloader.damrtnk.com
  - What: the Worker `downloader` serves `site/`, following recipe `cloudflare-static-site.md` plus a Root directory, which the recipe hasn't used yet. **First public deploy of this subdomain**: asked again first.
  - **YOUR STEP** (about 10 minutes, in a browser logged into GitHub as `damrtnk`; Claude checks these clicks against Cloudflare's docs before giving them to you):
    1. https://github.com/settings/installations → **Cloudflare Workers and Pages** → **Configure** → **Repository access** → add `damrtnk/downloader` → **Save**.
    2. dash.cloudflare.com → **Workers & Pages** → **Create application** → **GitHub** → pick `damrtnk/downloader`.
    3. Worker name `downloader`; build command `npm test`; deploy command: leave `npx wrangler deploy`; root directory, if the form shows the field: `site`; branch `main` → **Save and Deploy**.
    4. If the form had no root directory: the Worker → **Settings** → **Build** → **Root directory** `site` → **Save**, then retry the build under **Deployments**. The first build fails harmlessly: nothing goes live.
    5. The Worker → **Settings** → **Build** → **Build watch paths** → include `site/*` → **Save**, so changes that touch only the app don't rebuild the site.
    6. Tell Claude "connected". Claude reads the build itself with the read token.
  - Done when: https://downloader.damrtnk.com answers with a valid certificate and shows the page (screenshots at 390 and 1280 px); the GitHub link on the live page works; a push to `main` that changes the page goes live with no manual step; the build log shows Node 24.
  - Note from 2.2: Root directory `site`; the served files are `site/public/` (`assets.directory` in `site/wrangler.jsonc`), the build command `npm test` runs `site/test/check.mjs`; its one-screen check needs Playwright from the repo root's `node_modules`, so in Cloudflare's build (only `site/` installed) it prints "skip one screen" and the other checks still run. `site/.node-version` and `site/package.json` (`packageManager` npm@11.19.0) exist; the repo root has no `.node-version` yet.
- [ ] 2.6 Recipes
  - What: `cloudflare-static-site.md` gets what this milestone proved: a subdomain, a site in a subfolder with a Root directory, and a site of plain files whose only build step is its tests. A new recipe, `electron-release.md`, covers unsigned desktop builds for Linux, Windows and macOS on GitHub Actions, smoke-tested on each runner and published as a GitHub Release whose download links never change. The `verifier` checks both recipes; I get one line on each.
  - Done when: the verifier reports every step as used here or marked (unproven); both recipes are in the cookbook table and committed in the system repo.
- End check:
  1. Open https://downloader.damrtnk.com on your computer and your phone, and the README on github.com/damrtnk/downloader. Do they look right and read right?
  2. From the site, click through to GitHub, download the Linux AppImage there, make it runnable (`chmod +x`), open it and download a video in its window.
  3. Add the installed app to Claude Code with the command on the page. Ask it for a video from a page of your choice (one behind a login, if you have one; this also covers milestone 1's end check), then play the file.
