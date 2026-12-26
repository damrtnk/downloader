# Research: what we learned

## 2026-12-06 — Research round 1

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

## 2026-12-06 — Research for milestone 2 (downloadable)

- Packaging: electron-builder 26.18.0 (npm, 2026-12-06). Windows targets from Linux need Wine and macOS targets need a Mac, so GitHub Actions builds each system on its own runner: `ubuntu-24.04`, `windows-latest`, `macos-latest` (arm64; Intel runners `macos-15-intel` and `macos-26-intel` still exist, `macos-13` is gone). Free for public repos. ffmpeg-static downloads the binary for the machine it installs on (it has macOS arm64 and Windows x64 builds), so native runners get the right one; inside the package it must be unpacked from asar (`asarUnpack`) and its path changed from `app.asar` to `app.asar.unpacked`. Fixed file names (`artifactName`) keep `releases/latest/download/<file>` links stable. Unverified until the first CI run: the ESM main with electron-builder, the asar pattern, a GUI on the Windows and macOS runners.
- Unsigned apps: electron-builder does not sign by default, not even ad hoc; `mac.identity: "-"` (docs also say `mac.sign.identity`) signs ad hoc, without which an arm64 app is "damaged". Opening it: open once, then System Settings → Privacy & Security → Open Anyway (Apple's guide); right-click → Open is gone since macOS 15; `xattr -dr com.apple.quarantine` is the fallback. Windows: SmartScreen → More info → Run anyway; Smart App Control blocks unsigned apps with no per-app bypass (Microsoft FAQ). Linux: the default AppImage runtime needs no FUSE 2, but on Ubuntu 24.04 AppArmor may block the sandbox (untested); the .deb installs an AppArmor profile and works with the sandbox on.
- Hosting: Workers static assets take at most 25 MiB a file (20,000 files on Free), so installers go on GitHub Releases (under 2 GiB a file, no limit on bandwidth). Workers Builds has Settings → Build → Root directory (where the build runs and `wrangler.jsonc` lives) and Build watch paths (e.g. include `site/*`). Unclear in the docs: whether `.node-version` is read from the root directory or the repo root (put it in both), and where the create form shows the root directory.
- License: ffmpeg-static ships `ffmpeg.LICENSE` (GPL) and `ffmpeg.README` next to the binary; the installers carry both.

Sources: electron.build (multi-platform-build, code-signing-mac, appimage), github.com/eugeneware/ffmpeg-static, docs.github.com (github-hosted-runners, about-releases, linking-to-releases), support.apple.com (mchleab3a043), support.microsoft.com (Smart App Control FAQ), electron-builder `templates/linux/after-install.tpl`, developers.cloudflare.com (workers/ci-cd/builds configuration, advanced-setups, build-watch-paths; workers/platform/limits).
