# downloader — notes

## What I'm trying

The most useful and best video downloader on the internet, within the law.

- A free, open-source desktop app with a built-in browser. It finds the videos a page plays and downloads them on the user's own computer.
- It downloads whatever the user can play. The only lines: no circumventing copy protection (DRM), no links to piracy sites.
- Its download page lives on `downloader.damrtnk.com`, the first experiment on a blog subdomain. Then it joins the blog's `/projects`.
- It starts with research: what Video DownloadHelper does and how, what to build the app with, and signing the app for Windows and macOS.

Decided 2026-12-05 (blog `docs/PLAN.md`, "Later milestones"; `~/Projects/damrtnk/CLAUDE.md`).

Decided 2026-12-06, after the first research round:

- Built with Electron.
- Linux first. Windows and macOS builds are still offered, but unsigned. We pay for nothing, so no Apple Developer Program and no paid certificates.
- Agent first: an MCP server is the main way to use the app, so an AI agent can open a page, see the videos it found and download them. The window for humans comes second.

## What I learned

<!-- - YYYY-MM-DD — lesson -->

### 2026-12-06 — Research round 1

**How Video DownloadHelper works** (read from the code of the Firefox v10.7.9.2 package)

- Detection: it watches network responses (`webRequest.onSendHeaders` / `onResponseStarted`, for XHR, media and other requests). A response counts as video when its Content-Type matches `mpegurl` or its URL matches `m3u8` / `hls`; `.mpd` (DASH) and plain files are matched too. It then fetches and parses the manifest to get the duration, the qualities and whether DRM is present.
- It does not rely on reading `<video>` tags; it queries them only as an extra DRM check. On top of the network rules it has per-site scripts (YouTube, Vimeo, Bilibili, Kick, VK and others) and per-site rule flags.
- Formats: plain files, HLS and DASH. Strategies cover video only, audio only, and audio and video from one or two sources. Segments are fetched in the extension with the page's headers. Merging uses libav.js, ffmpeg compiled to WebAssembly, in a worker.
- The CoApp (a native helper, GPL-2.0) is no longer needed since v10, because ffmpeg now runs inside the extension. The CoApp repo was archived on 2025-12-15.
- DRM: it looks for Widevine, PlayReady and FairPlay in HLS `EXT-X-KEY` lines and in DASH `ContentProtection`, then refuses with "We do not support videos with DRM." There is no code that fetches license keys or decrypts.
- YouTube: the Firefox build supports it through a dedicated path, limited to one download every 2 hours unless you pay. The Chrome build refuses YouTube, because the Chrome Web Store doesn't allow it.
- License: the extension package states none, so it is closed source. Only the old CoApp is open.
- Takeaway: we copy this method. Watch the network, recognise the type by Content-Type or URL, parse the manifest, refuse DRM, and merge with ffmpeg.

**What to build the app with: Electron**

- Electron's `session.webRequest` shows every request of the embedded browser, including media, XHR, fetch and cross-origin iframes, with request and response headers. It does this the same way on Windows, macOS and Linux, since all three run the same bundled Chromium. The browser pane can have its own session, so only that pane is observed.
- Tauri v2 can't do this. It uses the system webview, and on macOS (WKWebView) and Linux (WebKitGTK) there is no API to see every request. Injecting JS to wrap fetch and XHR misses `<video>` requests and real response headers. On Linux, playback also depends on the distro's GStreamer codecs.
- Qt WebEngine gives no response headers. CEF can do everything, but it means C++ and hard packaging. Wails has the same limits as Tauri.
- Cost of Electron: installers are about 80–150 MB, against a few MB for Tauri. Bundling ffmpeg (`extraResources`) and auto-update (electron-updater) are solved problems.
- Still to test: requests from service workers, and a real HLS site.

**Signing for Windows and macOS: about $99 a year**

- macOS: Apple Developer Program at $99/year, open to individuals. You get a Developer ID certificate, sign the app, notarize it with `notarytool` and staple the ticket. Without it, Gatekeeper blocks the app. Since macOS 15 the user must go to System Settings → Privacy & Security → "Open Anyway" (from memory, not verified).
- Windows, best option: SignPath Foundation, free for open-source projects. Requirements: an OSI license, a public repo, a fully automated build in CI, MFA for everyone, and a published signing-policy page. The publisher then shows as "SignPath Foundation". It is an application, so approval is not guaranteed.
- Windows, fallback: a Certum Open Source Code Signing certificate at about €69/year (the shop shows conflicting prices). It signs in the cloud with 2FA, which may be awkward in CI.
- Windows, ruled out: Microsoft Artifact Signing (formerly Trusted Signing, $9.99/month), because individuals must be in the US or Canada.
- SmartScreen still warns about new files until they build a download history, even when they are signed.
- Linux: nothing needed.
- CI: SignPath and GitHub Actions work without keys in the repo. For Apple, the certificate goes into GitHub encrypted secrets.
- Yearly cost: $99 (Apple) + $0 (SignPath). Fallback: about €160 with Certum.

Sources: downloadhelper.net/faq, github.com/aclap-dev/vdhcoapp, addons.mozilla.org (VDH 10.7.9.2 .xpi), electronjs.org/docs/latest/api/web-request, v2.tauri.app/reference/webview-versions, developer.apple.com forums 110312, learn.microsoft.com/azure/artifact-signing (quickstart, FAQ), signpath.org, shop.certum.eu.

### 2026-12-06 — Building v0.1 (agent first)

- Watching the network with `session.webRequest.onResponseStarted` finds videos well. A plain file is a `media` request with a `video/*` type. A stream is an `.m3u8` URL or a `mpegurl` type. Video players play the HLS variant playlists too, so they are folded under their master, giving one entry per video.
- The bundled `ffmpeg-static` 7.0.2 (a static Linux build) crashes with SIGSEGV as soon as it opens an HTTPS URL. Local tests over `http://127.0.0.1` hid this; only a real site showed it. Fix, which is also the better design: the built-in browser fetches every segment itself, with the page's cookies and network stack, and ffmpeg only remuxes local files. This is how Video DownloadHelper does it too.
- Chromium cancels an app request whose `Referer` header comes from another site ("invalid referrer"). Fix: the request carries the Referer in a marker header, which `onBeforeSendHeaders` turns into a real `Referer`. A test CDN on another site, which checks the Referer, proves it.
- A hidden Electron window paints once and then stops, so screenshots hang. Fix: in agent mode the browser view renders offscreen (`offscreen: true`) and the last painted frame is kept.
- Playwright's Electron launcher (`_electron.launch`) hangs on this app, while a minimal app works; the cause is not found. Workaround: start the app with `--remote-debugging-port` and use `chromium.connectOverCDP`. The page view lives in its own browser profile, which Playwright doesn't list, so it is captured through the DevTools `/json/list` endpoint.
- Real pages tried over MCP: w3schools (a plain MP4, found right away), Wikimedia Commons (found only after the agent took a screenshot and clicked Play; downloaded 480p WebM, 172 s), and the hls.js demo (HLS 1080p, the full 634 s / 466 MB in about a minute).

### 2026-12-06 — Milestone 1 (more sites)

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

### 2026-12-06 — Research for milestone 2 (downloadable)

- Packaging: electron-builder 26.18.0 (npm, 2026-12-06). Windows targets from Linux need Wine and macOS targets need a Mac, so GitHub Actions builds each system on its own runner: `ubuntu-24.04`, `windows-latest`, `macos-latest` (arm64; Intel runners `macos-15-intel` and `macos-26-intel` still exist, `macos-13` is gone). Free for public repos. ffmpeg-static downloads the binary for the machine it installs on (it has macOS arm64 and Windows x64 builds), so native runners get the right one; inside the package it must be unpacked from asar (`asarUnpack`) and its path changed from `app.asar` to `app.asar.unpacked`. Fixed file names (`artifactName`) keep `releases/latest/download/<file>` links stable. Unverified until the first CI run: the ESM main with electron-builder, the asar pattern, a GUI on the Windows and macOS runners.
- Unsigned apps: electron-builder does not sign by default, not even ad hoc; `mac.identity: "-"` (docs also say `mac.sign.identity`) signs ad hoc, without which an arm64 app is "damaged". Opening it: open once, then System Settings → Privacy & Security → Open Anyway (Apple's guide); right-click → Open is gone since macOS 15; `xattr -dr com.apple.quarantine` is the fallback. Windows: SmartScreen → More info → Run anyway; Smart App Control blocks unsigned apps with no per-app bypass (Microsoft FAQ). Linux: the default AppImage runtime needs no FUSE 2, but on Ubuntu 24.04 AppArmor may block the sandbox (untested); the .deb installs an AppArmor profile and works with the sandbox on.
- Hosting: Workers static assets take at most 25 MiB a file (20,000 files on Free), so installers go on GitHub Releases (under 2 GiB a file, no limit on bandwidth). Workers Builds has Settings → Build → Root directory (where the build runs and `wrangler.jsonc` lives) and Build watch paths (e.g. include `site/*`). Unclear in the docs: whether `.node-version` is read from the root directory or the repo root (put it in both), and where the create form shows the root directory.
- License: ffmpeg-static ships `ffmpeg.LICENSE` (GPL) and `ffmpeg.README` next to the binary; the installers carry both.

Sources: electron.build (multi-platform-build, code-signing-mac, appimage), github.com/eugeneware/ffmpeg-static, docs.github.com (github-hosted-runners, about-releases, linking-to-releases), support.apple.com (mchleab3a043), support.microsoft.com (Smart App Control FAQ), electron-builder `templates/linux/after-install.tpl`, developers.cloudflare.com (workers/ci-cd/builds configuration, advanced-setups, build-watch-paths; workers/platform/limits).

### 2026-12-06 — Task 2.1 (Linux builds)

- New dev dependency: electron-builder 26.18.0, because it builds every installer the plan needs (AppImage, .deb, a Windows installer, a macOS .dmg with an ad hoc signature) from one config, `electron-builder.yml`. Electron moved to devDependencies: electron-builder refuses it among the dependencies.
- The research note above was wrong on one point: electron-builder 26.18.0's default AppImage runtime is the legacy one ("0.0.0"), which needs libfuse2 (not installed on Ubuntu 24.04 by default) and puts `--no-sandbox` into its desktop entry. `toolsets.appimage: "1.0.3"` (marked beta, runtime 20251108) gives a static runtime (`file`: static-pie, no `libfuse.so.2` inside) and a desktop entry without `--no-sandbox`.
- Both runtimes share one launcher (AppRun) that adds `--no-sandbox` by itself when `unshare -Ur true` fails, which is what Ubuntu 24.04's AppArmor rule causes. The app now refuses to start with `--no-sandbox` and says to install the .deb (its post-install script installs an AppArmor profile, and makes `chrome-sandbox` SUID where user namespaces are missing). So the AppImage won't start on Ubuntu 24.04+; untested there, only on Fedora.
- Electron phoned home: the spell checker downloaded `en-us-10-2.bdic` from redirector.gvt1.com (Google) at every start, found by a new safety check that lists the app's connections. `setSpellCheckerEnabled(false)` alone did not stop it; `setSpellCheckerLanguages([])` did. The net log (`--log-net-log=<file>`, flushed only on a clean quit) is the way to see such requests.
- Sandbox proof on Linux: every page process (`--type=renderer`) has `Seccomp: 2` in `/proc/<pid>/status`. Processes forked from the zygote rewrite their command line as one space-separated string, so `/proc/<pid>/cmdline` must be searched as text, not split on NUL.
- In the package ffmpeg lives in `resources/app.asar.unpacked/node_modules/ffmpeg-static/` with `ffmpeg.LICENSE` and `ffmpeg.README`; `src/segments.js` rewrites the path from `app.asar` to `app.asar.unpacked`. The HLS and DASH downloads of `npm run test:dist` prove it runs.
- Building the .deb on Fedora: electron-builder's bundled fpm (Ruby) needs `libcrypt.so.1`, which Fedora 45 doesn't install. Proper fix: `sudo dnf install libxcrypt-compat`. Done here without sudo: `dnf download libxcrypt-compat`, then `libcrypt.so.1` copied into `~/.cache/electron-builder/fpm@2.1.4/<fpm folder>/ruby-3.4.3-portable/lib/` (lost if that cache is cleared). Ubuntu runners have the library.
- The window's icon on Linux comes from `BrowserWindow({ icon })` (`src/icon.png`); `desktopName` plus `linux.syncDesktopName` make the window's app_id `downloader`, matching the .deb's `downloader.desktop`. Proof without a desktop screenshot (GNOME refuses scripted screenshots: "Screenshot is not allowed"): run the app under Xwayland (`--ozone-platform=x11`) and read `_NET_WM_ICON` with `xprop -len 10000000` (the default length cuts the 256 px icon short).
- Sizes: AppImage 141.8 MB, .deb 121.1 MB; ffmpeg alone is 80 MB of that.

### 2026-12-06 — Task 2.2 (the landing page)

- Round 1, five looks with the full content (download buttons, install steps, agent commands, cards), was rejected as AI slop. What the user wants: the page only presents the product and sends people to GitHub, where the downloads, install steps and source live. One screen, almost no text, no cards, pills, gradients or feature sections. Round 2 had three variants of that kind (plain, shot, mark); the user picked "mark" (2026-12-06): half the screen is the brand purple with the white arrow, the other half one sentence, one line and the GitHub link. It is now `site/public/index.html` + `style.css`; the other variants are deleted (screenshots stay in `.proof/2.2/round2/`).
- The site lives in `site/`, its own npm project: `site/public/` is what the Worker serves (plain HTML and CSS, Inter copied from the blog into `/fonts/`), so `package.json`, `wrangler.jsonc` and the tests are never served. `site/.node-version` says 24; the repo root has none yet (2.5: Cloudflare may read either, see the research above).
- New dev dependency in `site/`: wrangler 4.171.0, because the recipe deploys with it (`npx wrangler dev` / `deploy`). It says it sends anonymous telemetry; `WRANGLER_SEND_METRICS=false` turns that off.
- `npm test` in `site/` (`test/check.mjs`) checks: the link to github.com/damrtnk/downloader and no download links; nothing loaded from another site; contrast; and that the page fits on one screen at 1280×800 and 390×844, light and dark. Checks 1–3 run without a browser or dependency. For contrast to be checkable that way, the stylesheets follow a naming rule, written at the top of the test: colors only as hex custom properties in `:root` (plus the dark `@media` block), `--fg*` text on `--bg*` backgrounds (every pair is checked), `--on-<x>…` text on `--fill-<x>` surfaces, no color written anywhere else, no opacity or filter. The one-screen check borrows Playwright from the repo root's `node_modules` and prints "skip" where it isn't installed. In round 1 the test was shown to fail on a wrong release link, a Google Fonts stylesheet, a written-out color and gray text (2.85:1).
- The "shot" variant's picture (not kept) was a real window capture, not a mockup: the app opens a local demo page with a 10 s Mandelbrot zoom rendered by the bundled ffmpeg (`mandelbrot` lavfi source, made gray and tinted purple with `hue=s=0,colorchannelmixer=rr=0.62:gg=0.42:bb=1.0`), served as an MP4 and an HLS stream. The capture used the GUI test's method (CDP screenshot of the UI plus the page target, composited with ImageMagick), from a throwaway script in the session scratchpad. The old test-page captures are not usable publicly: `gui-downloaded.png` shows a home folder path. A page that only fetches the HLS variant playlists, without a player, shows each one as its own entry; fetching only the master gives one entry.
- `pgrep -f <pattern>` or `pkill -f <pattern>` inside a Bash tool command matches the tool's own shell, because the pattern is in its command line. pkill killed that shell (exit 144) and pgrep reported "still running" for a process that was gone. Use `pgrep -fa … | grep -v pgrep`, or `ss -ltn` for ports.
- Windows install folder, read from electron-builder's source (`getWindowsInstallationDirName`): a one-click per-user NSIS install goes to `%LOCALAPPDATA%\Programs\<package name>`, so the app is `…\Programs\downloader\Downloader.exe` (lowercase folder, the exe named after productName). Unproven until a Windows runner installs it (2.4); the README (2.3) needs it for the agent command.

### 2026-12-06 — Task 2.3 (ready to go public)

- The README is the only place with the downloads, install steps and agent commands (the site only links to GitHub). Plain sections, no badges. Its picture `docs/window.png` (92 KB, 1282×765, PNG8 with 218 colors and a 1 px border, via `magick … -strip -colors 256 PNG8:`) is a real capture of the window on the local Mandelbrot demo page from 2.2, made with the 2.2 throwaway script plus one change: the address bar loses focus first (`document.activeElement.blur()`), so no focus ring shows. Nothing in it shows a home folder.
- Windows agent command: the README writes the path out (`C:\Users\<you>\AppData\Local\…`), because `%LOCALAPPDATA%` expands only in cmd and `$env:LOCALAPPDATA` only in PowerShell.
- Preview of the README the way GitHub renders it, without pushing it public: `gh api markdown` with `{"mode":"gfm","context":"damrtnk/downloader"}` returns GitHub's HTML (code highlighting included, relative image paths left as they are); wrapped in a page with a small GitHub-like stylesheet and captured with Playwright (`.proof/2.3/readme-preview.png`). No GitHub stylesheet package was installed, so fonts and spacing are close, not exact.
- History scan, 2026-12-06, every commit on every branch (`--all`; 26 commits, then 27 with this note), local tools only. `$PRIVATE` holds the surname and `gmail\.com`, set in the shell and never written into a file (the surname also catches the private email address).

  ```sh
  # 1. Every author and committer
  git log --all --format='%an <%ae>%n%cn <%ce>' | sort | uniq -c
  # 2. Keys, tokens, personal data and home paths in every diff, commit message and identity
  git log --all -p --format='commit %H%n%an <%ae> | %cn <%ce>%n%B' | grep -nEi \
    -e 'gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|(api[_-]?(key|token)|secret|passw(or)?d|token)["'\'' ]*[:=] *["'\''][^"'\'' ]{8,}' \
    -e "$PRIVATE" -e '/home/[a-z]|/Users/[a-z]|Users\\[A-Za-z0-9]'
  # 3. Secret-looking file names ever committed
  git log --all --name-only --format= | sort -u | grep -Ei '(^|/)\.env|\.(pem|key|p12|pfx)$|id_(rsa|ed25519)|credentials|secrets?/|\.npmrc$|\.netrc$|\.dev\.vars$'
  ```

  Output: 1 prints only `<twice the commit count> david <266571878+damrtnk@users.noreply.github.com>` (GitHub's no-reply address, kept on purpose); 2 and 3 print nothing (grep exit 1). The patterns are written so they don't match their own text, so the scan stays empty with this note in the history.
- Done by hand around it: a looser first pass (any `secret`, `password`, `token` word) found only prose and the test site's `private/secret.mp4`. Long token-like strings outside the lockfiles are only the Widevine and PlayReady system IDs (`edef8ba9-…`, `9a04f079-…`), public constants for spotting DRM. Every email in history: the no-reply address, `d@damrtnk.com`, `noreply@anthropic.com` (Co-Authored-By) and `i@izs.me` (an npm package author in the lockfile). No home paths. No personal background (the brand's "Who I am") in any commit. The four binaries ever committed (`build/icon.png`, `src/icon.png`, the Inter font, and `site/public/app.webp`, a window capture from 2.2 that was later deleted but stays in history) have no metadata with paths or names; the capture shows only `http://localhost:8642/` and the demo page.
- Biggest blobs in history: `package-lock.json` 170 KB, `site/package-lock.json` 69 KB, the Inter font 41 KB, `site/public/app.webp` 34 KB; nothing large committed by mistake. `.gitignore` covers `dist/`, `.proof/`, `node_modules/` (also `site/`), `test/.fixtures/`, `.wrangler/` and `.env*` (checked with `git check-ignore`). Browser profiles never land in the repo: the app keeps them in the system's app-data folder and the tests in the OS temp folder.

### 2026-12-06 — Task 2.4 prep (release workflow, not run yet)

- `.github/workflows/release.yml`: a matrix over `ubuntu-24.04`, `windows-latest`, `macos-latest`, each `npm ci`, `npm run dist`, then installs what it built and runs `test/smoke.mjs` against the installed app; a `release` job (`contents: write`) runs only on a `v*` tag after all three pass and publishes the four files with `gh release create --verify-tag`. Only `workflow_dispatch` and tag pushes trigger it, so pushing the file to `main` starts nothing. Artifacts: `installers-<os>` and `window-<os>`.
- ffprobe is not on every runner, and adding ffprobe-static would be a new dependency for nothing: the bundled ffmpeg (ffmpeg-static, installed by `npm ci` for each system) does both jobs. Plays = `ffmpeg -v error -i <file> -f null -` exits 0 with empty stderr (a truncated MP4 or TS still exits 0 but prints decode errors, so stderr is what counts); length, size and audio come from `ffmpeg -i <file>`'s description. The GUI test's window screenshot now joins the UI and page captures with ffmpeg's `overlay=0:48` instead of ImageMagick, so it needs nothing outside `node_modules` either.
- Linux on the runner: Ubuntu 24.04's `kernel.apparmor_restrict_unprivileged_userns` blocks the AppImage's sandbox, and the app refuses `--no-sandbox` (decided in 2.1). So the job tests three things: with the restriction forced on, the AppImage exits 1 with "Install the .deb instead"; the .deb (installed with `apt-get install ./…deb`, which also loads its AppArmor profile) passes the smoke test with the restriction on; with the restriction off, the AppImage passes too. AppImages run there with `APPIMAGE_EXTRACT_AND_RUN=1` (the runtime unpacks itself instead of mounting with FUSE, which the runner may lack); proven locally with the static runtime: same refusal, same smoke result. It leaves a folder `appimage_extracted_<hash>` in `$TMPDIR`.
- electron-builder with `mac.identity: "-"` builds an ad hoc identity itself (`MacTargetHelper.findSigningIdentity`) and warns that ad hoc plus hardened runtime needs `disable-library-validation`; its default `entitlements.mac.plist` has it. `CSC_IDENTITY_AUTO_DISCOVERY=false` keeps it from looking for identities in the runner's keychain.
- Local tools for checking workflows without running them: actionlint 1.7.12 and shellcheck 0.12.0, downloaded from their GitHub releases into the session scratchpad (`actionlint -shellcheck <path>`); it caught `echo "$out" | grep -q` (a race under pipefail; use `grep -q … <<<"$out"`).
- What stays unproven until the first run on GitHub is listed in `docs/PLAN.md`, "Note from 2.4 prep".

### 2026-12-06 — Task 2.7 (search from the address bar)

- `src/address.js`, `addressOrSearch()`: a scheme means an address as typed (`https:`, `file:`, `about:`, `data:` even with spaces; any other `word:` only without spaces, so `note: buy milk` is a search); any space means search; `localhost`, IPv4 and `[IPv6]` (with or without a port) get `http://`; a name with a dot and a letter TLD gets `https://`; the rest is a DuckDuckGo search (`https://duckduckgo.com/?q=`, spaces as `+`). The old `/^[a-z]+:/` test took `localhost:8642` for a scheme and loaded it as is, so typed `localhost:<port>` never worked before; the new rule skips a "scheme" followed by a digit. `node.js` or `index.html` still count as addresses (no list of real TLDs; LAB).
- Only the window's address bar searches (the `navigate` IPC). MCP `open_page` and `show_window` keep `normalizeUrl` (agents pass addresses).
- After Enter the bar loses focus, like a browser: the UI only rewrites the bar when it isn't focused, so before this the searched words stayed in the bar after clicking a result.
- Window test without the internet: a raw DevTools session on the page view (`pageSession()` in `test/gui.test.mjs`; Playwright doesn't list the view's profile) runs `Fetch.enable` for `https://duckduckgo.com/*` and `https://example.org/*` and answers those requests with stand-in pages. The session and the interception survive the cross-site navigations in the same view. Wait for the new document before reading it: `/json/list` already shows the new URL while the old page is still there, so a read right after can hit the old document (one flaky run; `waitFor()` fixed it).
- Real DuckDuckGo in the Electron view: no consent wall, results render (10 for `nasa launch video`), result links are `a[data-testid="result-title-a"]` and open in the same view. The first result was YouTube, which shows its own cookie wall in the view (in Czechia); the panel finds nothing until the video plays. `test/search-real.mjs` is the one check that needs the internet.

### 2026-12-06 — Task 2.8 (back, forward, reload and bookmarks)

- History comes from `webContents.navigationHistory` (`canGoBack()`, `goBack()`; Electron 45 deprecates `webContents.canGoBack()`). The state pushed to the UI carries `can_go_back`, `can_go_forward`, `can_reload`, `bookmarks` and `bookmarked`; `did-stop-loading` also pushes, so the buttons follow every load.
- Bookmarks: `src/bookmarks.js`, one JSON list in `<userData>/bookmarks.json`, written to `bookmarks.json.<pid>.tmp` and renamed over the old file. The star never sends a URL: main saves the page that is open (http/https only). The bar's click sends a URL, and main opens it only if it is in the saved list and http/https. The agent (`--mcp`) has no bookmarks (null in its state: no star, no bar), so its profile `downloader-agent` never gets the file and the MCP screenshots are unchanged.
- The bookmarks bar (28 px) shows only when something is saved; main moves the page view down by the same amount (`top()` in `layout()`), and the UI moves the panel with `body.marks-on`. The test checks it from both sides: the page's `innerHeight` against the window's.
- Shortcuts: keys sent over DevTools (Playwright's `keyboard.press`, `Input.dispatchKeyEvent`) never reach Electron's `before-input-event`: Chromium marks them `skip_in_browser`. So the window's own bar handles Alt+Left, Alt+Right, F5 and Ctrl+R in `ui.js` (tested), and `before-input-event` on the page view handles them with the focus in the page (real key presses only; not testable here without xdotool or ydotool, which aren't installed, and Wayland). A quick try to drive `sendInputEvent` through the main process's Node inspector (`--inspect`) found no inspector port; dropped.
- A CSS `display` on a button beats the `hidden` attribute; `[hidden] { display: none !important; }` fixes it.
- Rebuilding while the user runs `dist/downloader-linux-x64.AppImage`: move the old file out of `dist/` first (the running app keeps its open file), so the build never writes over a file in use.

### 2026-12-06 — Task 2.9 (logins stored encrypted)

- `electron-builder.yml`: `electronFuses: { enableCookieEncryption: true }`. electron-builder flips only the fuses named (the rest keep Electron's defaults; `npx @electron/fuses read --app dist/linux-unpacked/downloader` lists them) and signs macOS after flipping. A fuse lives in the Electron binary, so `npm start` / `npm test` from the source keep cookies in plain text; only a built app encrypts. One-way: turning the fuse off again makes encrypted cookies unreadable.
- How Chromium marks an encrypted cookie: `encrypted_value` starts with `v10` or `v11`, and the `value` column is empty. Linux: `v11` = key from the system's key store (GNOME keyring / libsecret, KWallet), `v10` = Chromium's fixed key (only obfuscation). Windows `v10` = DPAPI; macOS `v10` = key in the Keychain.
- Linux key: one entry per app in the login keyring, label `downloader Safe Storage`, attribute `application=downloader`, schema `chrome_libsecret_os_crypt_password_v2` (read over D-Bus without the secret). Window and agent profiles share it; it is the app's own key, not one of mine, so it has no row in the system README's "Keys and tokens". Removing it (e.g. Seahorse) logs the app out everywhere.
- Logins from before the change: still work. Chromium reads plain cookies and encrypts a cookie the next time it is written. Proven: a login made by the old AppImage was still sent by the new one, and stayed plain in the file until the site set it again; after a new login it was `v11` and the old value was gone from the file. So nobody has to log in again, but an old login stays in plain text on disk until the site renews it (or a new login).
- No key store (no D-Bus session, no desktop, e.g. a bare Linux or a CI runner; simulated with `env -u XDG_CURRENT_DESKTOP DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent`): the app starts and works, logins survive restarts, and cookies are stored with the fixed key (`v10`), so they are not readable as plain text but anyone with the file can decrypt them. Trap: a cookie stored with the keyring (`v11`) and read once without the keyring (e.g. the app started over SSH, or by an agent launched with no D-Bus session) cannot be decrypted and is dropped for good: that login has to be made again, even after the keyring is back. Chromium picks the Linux backend from the desktop (`XDG_CURRENT_DESKTOP`); `--password-store=basic|gnome-libsecret|kwallet5|kwallet6` overrides it.
- macOS (researched, unproven until 2.4's run): the key is a Keychain item "Downloader Safe Storage". Its access list is tied to the app's signature; an ad hoc signature is the binary's hash, so after every update macOS likely asks once "Downloader wants to use your confidential information..." (Always Allow), not on every start (inference; Electron's safeStorage docs warn about prompts on updates without consistent signing). Electron PR 53790 (backported to 45) says unsigned apps in tests can hang on this prompt, raised by the network service reading the cookie key, and recommends Chromium's `--use-mock-keychain` there. If the key can't be read, Chromium has no plain-text fallback on macOS: cookies are lost, the app still runs (inference from Chromium's source). Windows: DPAPI, no prompt.
- Tests: the fixture server's login cookie now has a random value per run, so the tests byte-search the profile's cookie files for it (`Partitions/browser/Cookies` plus `-journal`; on Windows `Partitions/browser/Network/Cookies`) and read the row with `node:sqlite` (Node 24, no warning, no new dependency; `sqlite3` isn't installed here). The login test now also logs in in the window, quits (SIGTERM, a clean shutdown that flushes cookies) and restarts. `test/smoke.mjs` ends with a login, a restart and the same check, bounded to 5 minutes; on macOS a hang saves `screen-macos.png` (uploaded with the window screenshot).
- Flaky trap: right after the view loads a new page, `/json/list` can briefly list the view with an empty URL (seen only on the AppImage, always on the 403 → `/login` step), so a DevTools lookup by URL fails; the login test retries the lookup.

### 2026-12-06 — Task 2.10 (tabs, several downloads at once)

- One `WebContentsView` per tab, all on the `persist:browser` session (one profile: cookies and logins shared). Only the tab in front is visible (`view.setVisible`); the others keep running (`backgroundThrottling: false`), so a video in a background tab keeps loading. Closing a tab: `removeChildView`, then `webContents.close()` (a view's page is not destroyed with the view). Closing the last tab leaves one empty tab instead of closing the window (closing the window quits the app and would stop downloads).
- `Core` keeps a page per tab (`addPage`/`removePage`, `listVideos(wc)`, `reset(wc)`); video ids stay global (`v1`, `v2`, …) so a download finds its video in any tab. A session has one `webRequest` listener per event, so the core routes each response by `details.webContentsId`; responses without one (workers, the login window) go to the tab in front. The app's own requests (playlists, segments) now carry a marker header that `onBeforeSendHeaders` strips; their responses are skipped. Before, a tab could have picked up a playlist that another tab's download was fetching. A page that moves on while its HLS/DASH manifest is still being read no longer gets the old page's video (a generation counter per page).
- Downloads already belonged to the core, not to a page: `ses.downloadURL` and `ses.fetch` are session-wide, so switching or closing the tab doesn't touch them. No queue: both run at once.
- Proving "at the same time" needs samples over time, not one snapshot. The first version of the test saw the file at 11 % and the stream at 0 %, and nothing moved across the tab close: not a bug, the test was too fast. The old fixture stream was the 720p HLS with three 1.7 MB parts; all three are fetched at once and a stream's bytes count only parts written in order, so it sat at 0 MB for about 5 s and then jumped to the end. Now the tabs test has its own stream (`tabs/stream/`, 360p, 12 s, 24 parts of 0.5 s, about 130 KB each, key frames forced every 0.5 s) and the site sends at 128 KB/s per connection (`serve(dir, { slow: <bytes per second> })`; `true` is still about 320 KB/s). It samples the app's state every 0.4 s: both above 0 MB and running in 5 samples, the file grew in 6 sample steps and the stream in 3 while both ran (e.g. 1.3 s: file 0.1 MB, stream 0.5 MB … 3.1 s: file 0.4 MB, stream 1.5 MB). Then it closes tab two mid-stream (1.5 MB, then 1.9 MB while still running) and tab one, the last tab, mid-file (0.5 MB, then 0.7 MB); both finish (about 11 s) and decode with ffmpeg. Same numbers from the source and the AppImage.
- A stream's progress still moves a part at a time (parts are fetched whole, up to 6 at once), so one with few big parts sits at 0 % and then jumps; fine for real streams with many small parts. Chromium allows 6 connections per host, shared by the page's video, the file download and the stream's parts, which likely explains why the stream moved in steps of about 0.5 MB here (about 4 parts at a time; not measured).
- UI choice: the panel shows the videos of the tab in front, each with its own download line (as before); below, "Other downloads" lists every download whose video isn't listed there (other tabs, closed tabs, earlier pages), file name and progress. It shows only when there is one. The panel only rewrites a part when its HTML changed; before, every progress event rebuilt the whole list, so with two downloads running a click on Download could land between a mousedown and a rebuild and get lost.
- Shortcuts: Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+Shift+Tab, in `ui.js` (focus in the window's bar, tested over DevTools) and in each tab's `before-input-event` (focus in a page, real key presses only, as 2.8: unproven here). The agent (`--mcp`) has one page, no tab strip, and no tab shortcuts; its state has `tabs: null`.
- Links with `target=_blank` and `window.open` open a new tab in front, only for http(s) and only within 5 s of a click or key press in that page (`webContents` `input-event`, then the allowance is used up), like Chromium's user activation. A pop-up a page opens by itself is refused (`window.open` returns null) and logged on stderr. Electron has no pop-up blocker of its own. Mouse events sent over DevTools (`Input.dispatchMouseEvent`) do reach `input-event`, unlike keys and `before-input-event`. The new tab gets the same web preferences (sandbox, context isolation, no Node.js); the window test checks every page process is under seccomp with three tabs.
- The tab strip is 36 px, so the page view now starts at 84 px (112 with the bookmarks bar); `test/nav.test.mjs` checks those numbers.
- A `div` with `display: contents` keeps the tab list and the "+" button in one flex row while only the list is rewritten.
- README picture retaken after 2.10 (`docs/window.png`, 99 KB, 1282×765): the 2.3 throwaway script, now with a second local page (Game of Life, rendered with ffmpeg's `life` source) in tab one, the Mandelbrot page in tab two, starred, and its MP4 downloading. The local server sends the MP4 slowly (200 KB/s) only for requests without a `Range` header: the video element always asks with `Range`, the app's download doesn't, so the page plays while the download sits at about 30 % for the shot. The page capture goes under the UI capture at the panel's top (112 px with tabs and the bookmarks bar). `-dither None -colors 128` brings the PNG8 to 99 KB (256 colors with dithering: 123 KB).

### 2026-12-06 — Task 2.11 (Vimeo's JSON stream format, a line for unknown formats)

- Vimeo's player config (`player.vimeo.com/video/<id>`, `files.dash.cdns.<cdn>.avc_url` / `.url`) points at `.../v2/playlist/av/primary/prot/<b64>/playlist.json?pathsig=…` on `vod-adaptive-ak.vimeocdn.com` (Akamai) or `skyfire.vimeocdn.com` (Fastly). yt-dlp never reads this JSON: it swaps `master.json` for `master.mpd` and reads DASH. A real public one (video 1084537, fetched 2026-12-06) looks like: `{ clip_id, base_url: "../../../../../remux/avf/", video: [...], audio: [...] }`. Each track: `id`, `avg_id`, `base_url: "<id>/"`, `format`, `mime_type` (`video/mp4`, `audio/mp4`), `codecs`, `bitrate`, `avg_bitrate`, `duration`, `framerate`/`width`/`height` (video) or `channels`/`sample_rate`/`audio_primary` (audio), `max_segment_duration`, `init_segment` (the fMP4 init in base64), `init_segment_url` (empty there), `segments: [{ start, end, url: "segment.m4s?pathsig=…&sid=<n>&st=video", size }]`. A part's address: the playlist URL, then the top `base_url`, then the track's `base_url`, then the segment `url` (standard URL resolution; the playlist's query is dropped). The parts answer `video/mp4` (audio parts too), which is what the Skool log showed as `xhr video/mp4`. Video and audio of one `avf` id share a folder; any audio joins any video, so the best audio is used, as with DASH.
- DRM: a protected video's config points at `.../v2/playlist/drm/cenc,derivedv2,…/playlist.mpd` (DASH with `ContentProtection`); asking for `playlist.json` on that path gives 403 (the `pathsig` signs the path), so the JSON form of a DRM video was not seen. The app treats a JSON manifest as DRM when its path has `/playlist/drm/`, when an init segment holds `encv`, `enca`, `pssh`, `tenc` or `sinf` boxes (an init given as a URL is fetched for this), or when the JSON has a `drm`, `encryption`, `pssh` or `key_id` field.
- Detection: a response is read as a Vimeo manifest when its path ends in `/playlist.json` or `/master.json`, or it is JSON from `*.vimeocdn.com` with `/playlist/` in the path; it is only listed if it parses as this format. The download reuses the DASH path; a part may now come inline (`data`), for the base64 init.
- The public embeds and vimeo.com pages tried (1084537, 22439234) play HLS in this app, so no public page using the JSON was found for `test/real-sites.json`. Proven on the real format instead with a throwaway local page that fetched a fresh real `playlist.json` (from 1084537's player config) like the player does: the app listed it as `vimeo 720p/360p/272p 596.5 s`, downloaded 272p (28.5 MB, 596.5 s, 480x272, with audio), and ffmpeg decoded it with no errors. On the same embed playing HLS, the HLS parts (`xhr video/mp4`) did not trigger the "not supported yet" line.
- "Not supported yet" rule: a page that gets 3 or more `xhr` responses (fetch counts as `xhr` in Electron) of type `video/*` or `audio/*` while it has no HLS, DASH or Vimeo stream, and no manifest is still being read, gets one entry of kind `unsupported` (`can_download: false`, reason "A video is playing, but its format isn't supported yet."). It goes away as soon as a stream is found on the page. A plain file found by a `<video>` element doesn't hide it (those are `media` requests, not parts). The app's own requests never count. Known gap: a page with a known stream and a second, unknown one shows no line. YouTube-style players (parts with no manifest) will show this line, which is true.
- A single-quoted JS string with an apostrophe in `src/mcp.js` broke the app at start; only running it caught it (`node --check src/*.js` is a quick guard).

### 2026-12-06 — Big-sites sweep (before 2.12–2.15)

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

### 2026-12-06 — Task 2.12 (files a player fetches in pieces, no manifest)

- What the four real pages do (probe with `DOWNLOADER_DEBUG=2`, which now prints whole URLs, the request's `Range` and the `Content-Range`):
  - Facebook (CNN video): `xhr video/mp4`, status 200, the range in the query (`bytestart`/`byteend`). Per piece `_nc_enc` and `oh` change too; the path stays. The URL without `bytestart`/`byteend` answers a `Range` header with 206 and the total in `Content-Range` (checked with curl), so the app fetches the whole file its usual way (8 MB ranges). Files: VP9 360p and 1080p video-only, one AAC audio-only. The player starts at 360p and moves to 1080p only some runs, so the list has 360p or 1080p/360p. The query's `efg` (base64 JSON) names the encoding and the length; not read (per-site).
  - Instagram reel: the same CDN style. Six video-only files (`dash_high_1`…`6`); the player fetches only each file's index (bytes 845–900) and then pieces of one. It never fetches an audio file: not while muted, and not after "Decline optional cookies" and a click on the video in a shown window (`--show`). So it downloads without sound (5 s, 472x840). The audio is likely only in the page's JSON (yt-dlp reads a DASH MPD from it); reading page JSON is not built.
  - TikTok: no pieces: whole progressive MP4s by `fetch`, status 200, no `Range`, from `v16/v19-webapp-prime.tiktok.com`: the page's video and prefetched recommendations, six files of different lengths, each listed as its own entry. `real.mjs` picks the longest, which may be a recommendation; showing the main one first is 2.13 (with the login-dialog promo clip). Some `tiktokcdn-eu.com` responses come as `text/plain` and are ignored.
  - Bilibili: two `.m4s` files, both `video/mp4` (the audio too), `Range` header, 206 with `Content-Range`. Logged out it plays 360p (`-30016`) and 64 kbps audio (`-30216`), so only 360p is listed; the other qualities are only in the page's JSON `dash` object (sweep notes): not built.
- How it works (`src/pieces.js`, `notePiece`/`probePiece`/`updatePieces` in `core.js`): every `xhr` response of type `video/*` or `audio/*` (not MPEG-TS) is a piece of a file; a file is its origin plus path (the query changes per piece). Its address is the latest piece's URL without the range parameters (`bytestart`/`byteend`, `start`/`end`, `byte_start`/`byte_end`, or `range`/`bytes` = `a-b`). Each file is read once through the session: the first 64 KB, then a jump from box to box until the `moov` and some media (`mdat`/`moof`) are found (a `moov` at the end costs 3 requests). From the `moov`: video or audio (`hdlr`), height (`tkhd`), length (`sidx`, else `mvhd`/`mehd`/`mdhd`); DRM boxes refuse it. An init segment alone, a fragment alone, WebM or TS is not a file, so those parts still give the "not supported yet" line.
- Grouping: files whose lengths match (within 1 s or 2 %) play together. Each file with video is a quality (by height, then bitrate = size / length); a video-only one gets the audio-only file with the highest bitrate. Different lengths stay separate entries (TikTok's recommendations, the 3 s clip in stand-in (a)). An entry keeps its id while files join it. Kind `pieces`, shown as "File (via the player)". Download: each file whole, through the session, then ffmpeg joins them (VP9 + AAC into MP4 works).
- Limits: not on a page with an HLS/DASH/Vimeo stream, nor while a manifest is being read (so a DASH single-file player's byte ranges don't become a second entry); at most 24 files per page; a read gives up after 20 s. The "not supported yet" line waits while files are being read and goes when a `pieces` entry appears. Labels use the height, as elsewhere, so portrait videos read 1280p/840p.
- Trap: the fixture server answered an open-ended `Range` past the end with a `Content-Length` larger than the body, and the read hung forever (the unknown-format page lost its line). Fixed in the server (end clamped); the 20 s limit is the guard in the app.
- Real pages, 2026-12-06, `node test/real.mjs <the four pages>` (lowest quality):

| site | found | downloaded | quality | length | note |
|---|---|---|---|---|---|
| Facebook (CNN video) | yes (pieces) | yes | 360x360 | 44 s | pieces, 1.4 MB |
| Instagram reel | yes (pieces) | yes | 472x840 | 5 s | pieces, 0.1 MB, no audio (the player never fetches one, see above) |
| TikTok | yes (file, pieces) | yes | 720x1280 | 63 s | pieces, 9.9 MB (the longest of six; maybe a recommendation, 2.13) |
| Bilibili | yes (pieces) | yes | 640x360 | 314 s | pieces, 6.7 MB |

### 2026-12-06 — Task 2.13 (fewer wrong offers: ads, previews, audio only, signed parts)

- Ad list: Anudeep's Blacklist, `adservers.txt` (https://github.com/anudeepND/blacklist), MIT (Copyright (c) 2018 Anudeep ND), last commit to the file `5179d7e` (2025-12-27), fetched 2026-12-06; 42,531 host names, about 1 MB as `src/adlist/adservers.txt` (only the `0.0.0.0 ` prefix and the header dropped), license next to it. Why this one: the only maintained list found with a permissive, attribution-only license that covers the named networks. Peter Lowe's list (3,579 entries, covers nearly all of them) has no license text anywhere; AdAway (CC BY 3.0) misses ExoClick, JuicyAds; EasyList and most others are GPL or CC BY-SA; StevenBlack mixes sources. The list names subdomains only (`ads.exoclick.com`, `s0.2mdn.net`, not `2mdn.net`), so `src/adlist/extra.txt` (ours) adds the networks' whole domains and their creative CDNs: doubleclick.net, 2mdn.net, googlesyndication.com, ExoClick (exoclick.com, exosrv.com, exdynsrv.com, magsrv.com, realsrv.com, afcdn.net), TrafficJunky (trafficjunky.net/.com, adtng.com), juicyads.com, plus two path rules: `gvt1.com/videoplayback/` (Google Ad Manager's video creatives, from what I know of IMA; not seen live) and `ttwstatic.com/obj/tiktok_web_login_static/` (TikTok's login-dialog promo clip). Matching: the host and each parent domain; a path rule also needs the path start. Video CDNs checked not to match (googlevideo, tiktok, cloudfront, jwplayer, boltdns, loom, twimg, cdninstagram): the list has 67 single `*.cloudfront.net` hosts (none of the ones above) and `metrics.brightcove.com`, nothing that serves page videos.
- TikTok's promo clip is handled by the list, not by a "video in a login dialog" rule: the clip (`playback1.mp4`) is loaded by a `<video>` element that is gone from the page by the time the dialog shows (`role=dialog` holds no video; `performance` shows the load with initiator `video`). One line in `extra.txt` is the honest fix.
- Tried and dropped: treating a response as an ad when its frame or Referer is an ad host (ad iframes). In this app a cross-site iframe on the local test server never rendered (127.0.0.1 page, iframe on `localhost` or a mapped ad host: the subframe answered 200, its script never ran; not a permission prompt). Unproven, so not built; matching is by the response's host only. The stand-in's fifth ad is an MP4 fetched by script instead.
- Main video: every second (and right when a page gets its second video) the app reads the page's `<video>` elements in every frame (`webFrameMain.executeJavaScript`: `currentSrc`, `duration`, `muted`, `loop`, `volume`, `paused`, the part on screen) and ranks: playing with sound first, then not a muted loop (a preview), then the most on screen, the longest, the sharpest, the order found. A plain file is matched to its element by address; a stream (its element plays a `blob:`) by length, within 1 s or 2 %. A plain file's length now comes from its element (previews show "2 s"). `list_videos` returns that order with `main: true` on the first; the panel shows the first and folds the rest under a closed `<details>` "N more on this page" (it closes again on every new page). Closed `<details>` content has no `innerText` in Chromium (tests read it after opening). The main can change once the element is read (a second after the second video): the test waits for it.
- Real pages, before the change (probe in a shown window): TikTok has two `<video>` elements: the playing one, with sound, 21.4 s, inside `#xgwrapper-0-7047596209028074758` (the page's own video id), and the next feed video below the fold, paused, muted, 62.8 s. So 2.12's 63 s pick was a recommendation; the page's own video is 21.4 s. Loom: one `blob:` element 27.1 s (the HLS) and a 0.9 MB thumbnail clip with no element. Business Insider's JW Player master: the last variant is `BANDWIDTH=120000,CODECS="mp4a.40.2"`, no RESOLUTION. Loom's media playlist is `binary/octet-stream`, VOD, parts named bare (`<id>-0.ts`); the player asks for each with the playlist's `?Policy=…&Signature=…&Key-Pair-Id=…`.
- Audio only: an HLS variant whose CODECS name no video codec (avc1/3, hvc1, hev1, dvh1, vp09, av01, mp4v), or with no CODECS and no RESOLUTION next to variants that have one, becomes one "audio only" quality at the end; it downloads as an MP4 with sound only. Other formats unchanged (DASH/Vimeo/pieces list video qualities only).
- Signed parts: a relative address in a playlist (variant, part, `EXT-X-MAP`) with no query of its own, on the playlist's own server, gets the playlist's query. Absolute addresses and parts with their own query are left alone.
- Labels: the shorter side of the picture (`labelOf(width, height)`), so TikTok's 576x1024 is 576p and 720x1280 is 720p (2.12 showed 1024p/1280p).
- Stand-ins: `offers/` (main 6 s with sound; 3 ads as `<video>` from `s0.2mdn.net`, `ads.trafficjunky.net`, `hw-cdn2.adtng.com`, one MP4 fetched by script from `syndication.exoclick.com`, one HLS from `ads.juicyads.com`; 3 previews 2 s, muted loops), `audioonly/`, `signed/` (403 under `signed/` without the signature). The ad host names reach the local server through Chromium's `--host-resolver-rules="MAP <host> 127.0.0.1,…"`, which the tests now pass to the app (source and AppImage); with `DOWNLOADER_DEBUG=1` the log marks each skipped response `AD` (all 5 seen and skipped). The test server sends `Access-Control-Allow-Origin: *` under `offers/ads/`: without it the cross-origin `fetch` failed CORS and the app never saw the response.
- `test/real.mjs` now downloads the main video (the first listed) at its lowest quality with a picture (skips "audio only").
- Real pages, 2026-12-06, `node test/real.mjs <Loom> <Business Insider> <TikTok>` (lowest video quality):

| site | main entry | downloaded | quality | length | note |
|---|---|---|---|---|---|
| Loom | hls, 27 s | yes | 1280x720 | 27 s | 8.8 MB; the 4.2 s thumbnail clip folded |
| Business Insider | hls 1080p/720p/406p/270p/180p/audio only | yes | 320x180 | 3209 s | 89.1 MB; lowest is a video |
| TikTok | pieces 576p, 21.4 s | yes | 576x1024 | 21 s | the page's own video; 5 recommendations folded, no promo clip |

- Al Jazeera, in a shown window (Reject all, then Play; also once with Allow all), 4 runs: the panel shows one entry, the HLS stream (5 qualities, 2848 s), nothing folded. No pre-roll played in any run (IMA's `s0.2mdn.net/instream/video/client.js` loads and is marked `AD`; no ad video came), so where its ad video comes from is still unseen; the sweep didn't log its host.

### 2026-12-06 — Task 2.14 (clicks in the agent's hidden window)

- Two causes, both proven on a local stand-in against the old code (button found in the screenshot, clicked there: nothing happened; clicked at its page position: still nothing):
  - Wrong scale. The hidden agent page renders offscreen at the window's size (1280x800, 1 pixel per page pixel), not at the view's bounds (920 wide). The `screenshot` tool shrank that frame to 920 wide, so screenshot pixels were 0.72 of page pixels and every click landed up and left of its target. This was Dailymotion's whole problem (its dialog is in the top page). Now an offscreen screenshot keeps its size (1280x800): its pixels are page pixels. A shown window's capture is still scaled to the view (HiDPI).
  - No input into cross-site iframes. `webContents.sendInputEvent` always lands in the top page, also in a shown window (site isolation puts a cross-site iframe in its own process; that call skips Chromium's routing). The DevTools protocol's `Input.dispatchMouseEvent` routes into the iframe in a shown window, but not offscreen (no hit-testing across frames there): the top page gets the click. Fix (`src/click.js`): the app attaches the page's debugger (`wc.debugger`), auto-attaches every out-of-process iframe (`Target.setAutoAttach`, flatten; an iframe's target id is its frame id), finds the frame under the point itself (`DOM.getNodeForLocation`; an iframe hit goes one level down, minus its content box from `DOM.getBoxModel`) and sends the click to that frame's session in its own coordinates. Trusted events, same path shown and hidden. `DOWNLOADER_DEBUG=1` logs where each click went (`[click] x,y -> page|iframe <url> at x,y`).
- Tried and dropped: a hidden window without offscreen rendering. Clicks route there, but it paints nothing (`requestAnimationFrame` 0 per second, `capturePage` and CDP `Page.captureScreenshot` time out). `incrementCapturerCount` is gone from Electron 45; `capturePage(undefined, { stayHidden: true })` worked once, then hung. Turning site isolation off would also fix the iframes, at a security cost; not done.
- 2.13's "cross-site iframes never render on the local test server" did not come back: a `localhost` iframe and one on a mapped ad host (`s0.2mdn.net`) on a `127.0.0.1` page both rendered and ran their script, hidden and shown. Likely it was the click or the scale above, not the frame.
- Stand-in `consent/`: a full-page overlay holds a cross-site iframe (from the test's second server on `localhost`) with a green "Reject all"; behind it a magenta Play. Both act only on trusted clicks. The test finds each button by its color in the screenshot (ffmpeg to raw RGB), clicks there, and gets the video listed. Screenshots: `.proof/2.14/`.
- `test/real.mjs`: `click` may be a list of points (`[[x, y], ...]`, 3 s apart), `wait` sets the seconds after the last one (default 6); a URL given on the command line that is in `real-sites.json` keeps its clicks. Clicks are in the hidden window's pixels (1280x800).
- Real pages, 2026-12-06, `node test/real.mjs <Dailymotion> <Al Jazeera>`, hidden (no `--show`), lowest video quality:

| site | clicks | found | downloaded | quality | length | note |
|---|---|---|---|---|---|---|
| Dailymotion | Continue without accepting (640, 608) | hls 576p/480p/384p, 106 s | yes | 512x416 | 106 s | 6.3 MB; plays by itself after the click |
| Al Jazeera (Brightcove) | Reject all (1122, 690), Play (432, 347), wait 25 s | hls 1080p…270p, 2848 s (main), and the pre-roll | yes | 480x270 | 2848 s | 186.1 MB |

- Al Jazeera's pre-roll is now seen: after Play, IMA plays an ad from `rr1---sn-….googlevideo.com/videoplayback?…`, listed as a plain file (folded, not main once the HLS arrives about 10 s later; for those 10 s it is the only, so the main, entry). Not blocked by the ad list: `googlevideo.com` is also YouTube's own CDN (2.16 needs it). Telling the two apart (e.g. the ad's query or its IMA initiator) is open; left as is.

### 2026-12-06 — Task 2.18 (streams named only in the page's data)

- Where the real pages name their streams (probe of every HTML/JSON body, logged out): all in the page's own HTML, none in a later API answer. Facebook (CNN video): `videoDeliveryLegacyFields.dash_manifest_xml_string`; Instagram and Threads: `video_dash_manifest`; all JSON-escaped (`\u003CMPD ...`), one file per track (`SegmentBase`, absolute signed `BaseURL`). Bilibili: `window.__playinfo__ = {..., data: {dash: {duration, video: [...], audio: [...]}}}`.
- Instagram reel `Chunk8-jurw`: its own data says `"has_audio":false`, and its MPD has no audio track and lasts 4.967 s. So 2.12's 5 s, silent file was the whole reel: it has no sound. Proven with sound on an official account's reel instead: NASA JPL `instagram.com/reel/DgYb8u4OtaR/` (107 s, 720p/360p, audio).
- Bilibili logged out: the `dash` object holds 480p and 360p (ids 32 and 16, each in AVC and HEVC) and three audio files; `accept_quality` also names 720p, 1080p, 1080p+ (64, 80, 112), which need a login. So "more than 360p" logged out is 480p.
- How bodies are read (`src/bodies.js`, on the page's DevTools protocol, shared with the clicks through `src/cdp.js`): documents are held for a moment as they arrive (`Fetch.enable` at the Response stage, `Fetch.getResponseBody`, then `Fetch.continueRequest`); script requests (XHR, fetch) are read once loaded (`Network.getResponseBody`). Only text types (HTML, JSON, JavaScript-typed answers, plain text), at most 8 MB, never scripts or media; only bodies with a marker (`<MPD`, `\u003CMPD`, `%3CMPD`, `&lt;MPD`, `"dash":{`) are parsed (`src/embedded.js`: JSON strings, also nested, URL-encoding and HTML entities are decoded).
- Traps found: a CDP command to a page that has never loaded anything waits until its first navigation, and `Network.enable` then comes too late to keep the first document's body ("No resource with given identifier found"). Fetching that document again through the session is no fix: Facebook sent a different page (478 KB instead of 968 KB, no MPD). The Fetch domain works from the start, so documents go through it.
- Entries: each MPD (or `dash` object) is one `dash` entry with every quality and the best audio; DRM is refused (a `ContentProtection` element, a DRM field in the `dash` object, or DRM boxes in the first 4 KB of the best file). Files the player already fetched in pieces with the same path are dropped from the pieces entry, and are never grouped again. The same manifest found twice (Bilibili redirects to `/en/video/...`, two documents) is listed once.
- Referer: Bilibili's CDN answers 403 to the whole page address as Referer and 206 to `https://www.bilibili.com/` (curl). That is what the player sends (a browser's default policy gives a file on another site only the page's origin). Files named in page data now get that Referer; the page's own requests (pieces) keep theirs.
- Bug found on the way: after leaving a page whose player was still fetching (Bilibili), its pieces became an entry on the next page (a 314 s "pieces" entry on Facebook). Between the start of a navigation and the new page's commit, the app now ignores everything but the new document.
- Threads: its page also carries an MPD, so it lists two entries for one video: the plain file (main, 39.3 s, what plays) and the `dash` one (720p/360p, 39.2 s). The plain file still downloads as before; folding the two into one is left open.
- Real pages, 2026-12-06, `node test/real.mjs` (lowest video quality; `--best` where it says best):

| site | found | downloaded | quality | length | note |
|---|---|---|---|---|---|
| Facebook (CNN video), 7 runs | dash 1080p/720p/540p/360p, 44.5 s, in all 7 | yes | 360x360; best 1080x1080 | 44 s | 1.4 MB; best 7.4 MB; with audio |
| Instagram reel Chunk8-jurw | dash 720p/472p, 5 s | yes | 472x840 | 5 s | no audio: the reel has none (`has_audio:false`) |
| Instagram reel DgYb8u4OtaR (NASA JPL) | dash 720p/360p, 107 s | yes | 360x640; best 720x1280 | 107 s | 2.6 MB; best 13.2 MB; with audio |
| Bilibili | dash 480p/360p, 314 s | yes | 640x360; best 852x480 | 314 s | 16.1 MB; best 14.6 MB; with audio |
| Threads | file 39.3 s (main), dash 720p/360p 39.2 s | yes | 1276x720 | 39 s | the plain file, as before; 3.8 MB |

### 2026-12-06 — Task 2.15 (the big-sites check, repeatable)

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

## Ideas

- Plain AES-128 encrypted HLS (no DRM): decide whether it is legal to support.
- Live streams: right now only what the playlist holds at that moment is downloaded.
- Grow the real-site list (news sites, social video, more players) and track the rate over time; add the pages where yt-dlp fails.
- Live DASH, multi-period DASH (only the first period is downloaded now).
- MCP progress notifications for long downloads, so clients don't time out while waiting.
- Sign the Windows build for free through SignPath Foundation (open-source projects), so Smart App Control stops blocking it.
- A macOS build for Intel Macs (runner `macos-15-intel`).
- Auto-update (electron-updater), off by default so nothing phones home unasked.
- More Linux formats: .rpm, Flatpak.
- The downloader on the blog's `/projects` (a blog task).
