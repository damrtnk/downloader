# Downloader

A desktop browser that downloads the videos a page plays. You click, or your AI agent does.

![The Downloader window: two tabs, a page with a video on the left, the videos it found on the right, one of them downloading](docs/window.png)

Free and open source. Linux, Windows and macOS.

## Download

- Linux: [AppImage](https://github.com/damrtnk/downloader/releases/latest/download/downloader-linux-x64.AppImage) or [.deb](https://github.com/damrtnk/downloader/releases/latest/download/downloader-linux-x64.deb) (Ubuntu, Debian)
- Windows: [installer](https://github.com/damrtnk/downloader/releases/latest/download/downloader-windows-x64-setup.exe)
- macOS, Apple Silicon: [.dmg](https://github.com/damrtnk/downloader/releases/latest/download/downloader-macos-arm64.dmg)

All 64-bit. The Windows and macOS builds are not signed, so both systems warn you once. Steps below.

## Install

**Ubuntu, Debian:** the .deb. On Ubuntu 24.04 and later, use this one.

```sh
sudo apt install ./downloader-linux-x64.deb
```

Then open Downloader from the app menu, or run `downloader`.

**Other Linux:** the AppImage.

```sh
chmod +x downloader-linux-x64.AppImage
./downloader-linux-x64.AppImage
```

It refuses to start without Chromium's sandbox. Ubuntu 24.04 and later block that sandbox for AppImages, so there you need the .deb.

**Windows:** run the installer. SmartScreen says it protected your PC: click More info, then Run anyway. It installs for your user only, no admin needed. If Smart App Control is on, Windows blocks unsigned apps and has no exception for a single app, so Downloader won't run there.

**macOS:** open the .dmg and drag Downloader into Applications. Open it once and macOS refuses. Then go to System Settings, Privacy & Security, scroll down, click Open Anyway next to Downloader and confirm. Right-click, Open no longer does this since macOS 15.

## Use it

Paste a page address and press Enter, or type words to search DuckDuckGo. The videos the page plays show up on the right, each as a card: a picture of the video, its length, the site's icon and the file name. Press Download. Files go to your Downloads folder, at 1080p or the next lower quality the video has. To pick another quality, use the menu next to MP4. To name the file yourself, click the pencil before you download.

If nothing shows up, press play on the page. Some players load the video only then.

Open more pages in tabs (Ctrl+T). Up to 3 downloads run at once, the rest wait their turn, and they keep going when you close their tab. The star saves a page to the bar under the address.

At the bottom of the panel, the folder button opens your download folder and the trash button clears the list (the files stay). The gear opens Settings: light or dark look (or the system's), the download folder, the default quality (Highest, 1080p, 720p or 480p; the next lower one when a video doesn't have it), how many downloads run at once, a notification when one is done, ad blocking for new sites, and what History keeps. An agent uses the same settings: it saves to the same folder at the same quality.

The clock opens History. Downloads lists everything you and your agent downloaded, newest first. Click one to play it, or show it in its folder. A file you deleted or moved shows as missing. Pages lists the pages you opened and the searches you typed, by day; search it, click one to open it again, or clear the last hour, the last day or all of it. The address bar suggests from it as you type. Each list has its own switch in Settings. It all stays on your computer, and an agent's browsing is never added.

To log in somewhere, just log in on the page. The login is remembered, stored encrypted with your system's key store.

## Ad blocker

On by default. It blocks ad scripts, ad pictures and ad videos, and hides the empty ad boxes. It is [Ghostery's ad blocker](https://github.com/ghostery/adblocker) with the lists uBlock Origin uses for ads: EasyList, Peter Lowe's list and uBlock Origin's own filters. The lists ship inside the app and update with each release; the app never downloads them.

It also stops pop-up and pop-under ads: a page opens a new tab only when you click a link that goes there (or Ctrl+click or middle-click one). When it stops one, the address bar says "Pop-up blocked", with "Open it" and "Always allow on this site".

A site that won't play, or says to turn off your ad blocker: click the shield in the address bar. Ads are allowed on that site from then on, also after a restart, and the page reloads. Click it again to block them again. An agent does the same with `set_ad_blocking`. To start with ads allowed everywhere, turn off "Block ads on new sites" in Settings; the shield still blocks them on one site.

## Use it from an agent

Your agent opens a page, sees the videos, and downloads the one you want. The window stays hidden. It works in any agent that runs local tools: over MCP, or as a plain command.

The easy way: open Settings in the app, go to "Use from an agent", pick your agent and copy its line. The path to the app is already filled in.

By hand: below, `downloader` is the app's command, as the .deb installs it. Anywhere else, use the app's full path:

- Linux, AppImage: `/path/to/downloader-linux-x64.AppImage`
- Windows: `"C:\Users\<you>\AppData\Local\Programs\downloader\Downloader.exe"`
- macOS: `/Applications/Downloader.app/Contents/MacOS/Downloader`

```sh
# Claude Code
claude mcp add --scope user downloader -- downloader --mcp

# Codex, and the ChatGPT desktop app (it reads the same ~/.codex/config.toml)
codex mcp add downloader -- downloader --mcp

# Gemini CLI
gemini mcp add -s user downloader downloader -- --mcp

# OpenCode
opencode mcp add downloader --global -- downloader --mcp

# Pi
pi mcp add downloader -- downloader --mcp

# Hermes
hermes mcp add downloader --command downloader --args --mcp
```

Claude Desktop (`claude_desktop_config.json`, then restart Claude), Cursor (`~/.cursor/mcp.json`) and most other MCP clients take this JSON:

```json
{ "mcpServers": { "downloader": { "command": "downloader", "args": ["--mcp"] } } }
```

Codex's own file, `~/.codex/config.toml`, if you'd rather edit it:

```toml
[mcp_servers.downloader]
command = "downloader"
args = ["--mcp"]
```

ChatGPT on the web (chatgpt.com) can't use apps on your computer. Use the ChatGPT desktop app or Codex.

Add `--show` after `--mcp` to watch what the agent does.

Tools:

- `open_page`: open a page and list the videos found on it, main one first
- `list_videos`: list them again, for players that load late
- `download_video`: download one, at the default quality or the one you pick, with the file name and folder you give if you like. Or give it just a page address: it takes that page's main video.
- `download_status`: follow a download. No call waits more than 50 seconds, so agents that give up on a tool after a minute (Codex, Pi) never do.
- `pause_download`, `resume_download`, `cancel_download`: pause one and go on later (also after a restart), retry a failed one, or stop it and delete what it fetched
- `list_downloads`: past downloads, yours and the agent's, newest first, with their paths
- `screenshot`, `click`: see the page, press play, close a cookie banner
- `show_window`, `window_status`: a visible window for what only you can do, like a login or a captcha. The login is kept.
- `set_ad_blocking`: turn the ad blocker off for a site that won't play with it, or back on

Then ask, for example: "Download the video on https://example.com/watch/123".

### Without MCP

Some agents do better with a plain command than with tools. The same app is one:

```sh
downloader get https://example.com/watch/123 --json
downloader list https://example.com/watch/123 --json
```

`get` saves the page's main video and prints one JSON line with the file's path. `list` prints the videos on the page. Options: `--quality=720p`, `--name="File name"`, `--dir=<folder>`, `--video=<url from list>`. Write each value after `=`: on Windows the app quits at once (exit code -1) when a separate word follows the page address. Exit codes: 0 done, 1 download failed, 2 bad arguments, 3 no video to download, 4 the page didn't open. `downloader help` has the rest. On Windows, in PowerShell: `& "C:\...\Downloader.exe" get <page-url> --json`.

A skill tells your agent all of this: [`skills/downloader/SKILL.md`](skills/downloader/SKILL.md). Claude Code: copy the `downloader` folder into `~/.claude/skills/`. Pi and other agents that read the shared Agent Skills folder: into `~/.agents/skills/`. Or for most agents at once: `npx skills add damrtnk/downloader`.

## What it won't do

- No DRM. Videos protected by Widevine, PlayReady or FairPlay, and encrypted streams, are refused.
- No links to piracy sites.
- Nothing phones home. No account, no analytics, no auto-update. Its only traffic is the pages you open.
- No cracking YouTube. On YouTube the app does nothing clever. YouTube's own player, running in the app's browser, works out its addresses, signatures and tokens and fetches the video. The app keeps what that player receives. To get the whole video, it plays it in a hidden page, muted and sped up, through the player's normal controls. It never deciphers a signature, never makes a token, never calls YouTube's API and never sends a request of its own to YouTube's video servers. Why: getting around YouTube's cipher is the line a German court drew in the youtube-dl case (OLG Hamburg, 2024). If YouTube asks me to drop it, it goes.

## How it works

It is an Electron app. It watches what its built-in browser loads and spots video files and HLS and DASH streams. It fetches a stream's parts itself, with the page's cookies, and the bundled ffmpeg joins them into one MP4. YouTube is the exception: there it only keeps what YouTube's player fetches (see above), which takes about 10 seconds per minute of video, sometimes more.

## Run from source

Needs Node 24.

```sh
git clone https://github.com/damrtnk/downloader
cd downloader
npm install
npm start              # the window
bin/downloader-mcp     # the MCP server
bin/downloader get <page-url> --json   # the command line
npm test               # tests against a local test site
npm run dist           # installers for this system, into dist/
```

## Contact

Questions, bugs or a takedown request: [d@damrtnk.com](mailto:d@damrtnk.com).

## License

MIT. The bundled ffmpeg is GPL; its license ships next to it inside the app. The ad blocker ([@ghostery/adblocker-electron](https://github.com/ghostery/adblocker)) is MPL-2.0. Its filter lists keep their own licenses: EasyList (GPLv3 or CC BY-SA 3.0), uBlock Origin's filters (GPLv3), Peter Lowe's list (its terms at pgl.yoyo.org).

Site: [downloader.damrtnk.com](https://downloader.damrtnk.com). Made by [damrtnk](https://damrtnk.com).
