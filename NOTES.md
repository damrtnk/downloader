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

## What we learned

One file per subject, with the task numbers it covers. Before you change something, read its subject; what you learn goes into the same file, at once.

| Subject | What it holds |
|---|---|
| [Research](docs/notes/research.md) | the first research, and what going downloadable needs |
| [First versions](docs/notes/first-versions.md) | v0.1, more sites, the sweep of big sites |
| [Stream formats](docs/notes/stream-formats.md) | Vimeo's JSON format (2.11), files fetched in pieces (2.12) |
| [Which videos](docs/notes/which-videos.md) | fewer wrong offers (2.13) |
| [Hidden pages](docs/notes/hidden-pages.md) | clicks in the agent's hidden window (2.14), streams named only in the page's data (2.18) |
| [Big sites check](docs/notes/big-sites-check.md) | the repeatable check of big sites (2.15) |
| [Youtube](docs/notes/youtube.md) | YouTube (2.16) |
| [Ad blocker](docs/notes/ad-blocker.md) | the ad blocker (2.19) and its scriptlets (2.27) |
| [Pop ups](docs/notes/pop-ups.md) | pop-up and pop-under ads (2.26) |
| [Browser](docs/notes/browser.md) | search (2.7), back, forward and bookmarks (2.8), encrypted logins (2.9) |
| [Tabs](docs/notes/tabs.md) | tabs, several downloads at once (2.10) |
| [Settings](docs/notes/settings.md) | settings and appearance (2.20), a new version shows in the app (2.28) |
| [History](docs/notes/history.md) | History (2.22) |
| [Downloads](docs/notes/downloads.md) | stop, pause, resume, retry (2.25) |
| [Agents](docs/notes/agents.md) | agents (2.23), where they find the app (2.24) |
| [Sandbox](docs/notes/sandbox.md) | Chromium's sandbox and its one switch (2.24), the AppImage's launcher |
| [Builds](docs/notes/builds.md) | Linux builds (2.1), going public (2.3) |
| [Release](docs/notes/release.md) | the release workflow (2.4) |
| [Landing page](docs/notes/landing-page.md) | the landing page (2.2), the README |
| [Video cards](docs/notes/video-cards.md) | the cards, names, renaming (2.21) |
| [Card pictures](docs/notes/card-pictures.md) | pictures on the cards: frames, posters, YouTube (2.21) |

- A line that is no longer true is corrected or removed as soon as you notice it, without asking; git remembers the old one. What I decided changes only when I say so.
- Subjects may be renamed, joined or split (a file over 1,500 words must be); keep the list in step.

## Ideas

- Open the window bigger on big screens (say 80 % of the screen), and remember its size: Facebook, logged out, lays out with no player under about 1000 px of page width (2.21; its card now takes a frame from the video itself).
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
- YouTube embeds on other sites: the same capture, with the embed's video id on youtube.com/watch.
- Size and speed (asked by me 2026-12-06, after v0.1.0): a much smaller app (AppImage 142 MB today; unpacked 368 MB, of which the ffmpeg binary is about 77 MB), an app that feels extremely fast (start, page loads, the panel), and faster downloads (more parts at once, YouTube faster than about 10 s per minute of video). A candidate for the next milestone.
