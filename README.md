<p align="center">
  <img src="src/icon.png" width="80" height="80" alt="">
</p>

<h1 align="center">Downloader</h1>

<p align="center">
  A desktop browser that downloads the videos a page plays.<br>
  You click, or your AI agent does.
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="#use-it">Use it</a> ·
  <a href="#use-it-from-an-agent">From an agent</a> ·
  <a href="#what-it-wont-do">What it won't do</a> ·
  <a href="#run-from-source">Source</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/window-dark.png">
  <img src="docs/window-light.png" alt="The Downloader window: a page with a Mandelbrot zoom video on the left; on the right, a card for each video the page plays, the first one downloading">
</picture>

<p align="center">
  Free and open source. Linux, Windows and macOS.<br>
  No account, no analytics. Besides the pages you open,<br>
  one check for a new version at start, which Settings turns off.
</p>

## Download

| System | Download |
|---|---|
| **Windows** (x64) | [Installer (.exe)](https://github.com/damrtnk/downloader/releases/latest/download/downloader-windows-x64-setup.exe) |
| **macOS** (Apple Silicon) | [Disk image (.dmg)](https://github.com/damrtnk/downloader/releases/latest/download/downloader-macos-arm64.dmg) |
| **Ubuntu, Debian** (x64) | [Package (.deb)](https://github.com/damrtnk/downloader/releases/latest/download/downloader-linux-x64.deb) |
| **Other Linux** (x64) | [AppImage](https://github.com/damrtnk/downloader/releases/latest/download/downloader-linux-x64.AppImage) |

Every version: [Releases](https://github.com/damrtnk/downloader/releases). The Windows and macOS builds are not signed, so both systems warn you the first time. Here is how to get past that.

### Windows

1. Run the installer. It installs for your user only, no admin needed.
2. SmartScreen says it protected your PC. Click **More info**, then **Run anyway**.

If Smart App Control is on, Windows blocks unsigned apps and has no exception for a single app, so Downloader won't run there.

### macOS

1. Open the .dmg and drag Downloader into Applications.
2. Open Downloader. macOS refuses.
3. Go to **System Settings → Privacy & Security**, scroll down, click **Open Anyway** next to Downloader and confirm.

Right-click → Open no longer does this since macOS 15.

### Linux

On Ubuntu and Debian, use the .deb (on Ubuntu 24.04 and later, it is the one that runs):

```sh
sudo apt install ./downloader-linux-x64.deb
```

Then open Downloader from the app menu, or run `downloader`.

On other distributions, use the AppImage:

```sh
chmod +x downloader-linux-x64.AppImage
./downloader-linux-x64.AppImage
```

Or in your file manager: right-click it → Properties → Executable as Program, then double-click it.

The AppImage refuses to start without Chromium's sandbox. Ubuntu 24.04 and later block that sandbox for AppImages, so there you need the .deb.

## Use it

1. Paste a page address and press Enter, or type words to search DuckDuckGo.
2. The videos the page plays show up on the right, one card each: a picture of the video, its length, the site's icon and the file name.
3. Press **Download**. The MP4 goes to your Downloads folder, at 1080p or the next lower quality the video has.

Nothing shows up? Press play on the page. Some players load the video only then.

- **Plain files, HLS, DASH and YouTube.** Streams are fetched part by part and joined into one MP4 by the bundled ffmpeg.
- **Your quality, your file name.** The menu next to MP4 picks another quality. The pencil renames the file before you download it.
- **Tabs and a queue.** Open more pages with Ctrl+T. Up to 3 downloads run at once and the rest wait their turn. They keep going when you close their tab.
- **Pause, resume, retry.** A paused download goes on from where it stopped, also after a restart. A dropped connection is tried again on its own; if it still fails, press Retry.
- **History.** Everything you and your agent downloaded, and the pages and searches you opened. It stays on your computer.
- **Ad and pop-up blocker.** On by default. One click on the shield turns it off for a site that won't play with it.
- **Logins stay.** Log in on the page like anywhere else. The login is remembered, stored encrypted with your system's key store.
- **Light and dark.** Or follow the system.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/panels-dark.png">
  <img src="docs/panels-light.png" alt="Two views of the side panel: History with a finished download and one in progress, and Settings with the card that gives an agent its line">
</picture>

<details>
<summary><b>The panel, Settings and History in detail</b></summary>

<br>

At the bottom of the panel, the folder button opens your download folder and the trash button clears the list (the files stay). The star in the address bar saves a page to the bar under it.

The gear opens Settings: light or dark look (or the system's), the download folder, the default quality (Highest, 1080p, 720p or 480p; the next lower one when a video doesn't have it), how many downloads run at once, a notification when one is done, ad blocking for new sites, and what History keeps. An agent uses the same settings: it saves to the same folder at the same quality.

The clock opens History. Downloads lists everything you and your agent downloaded, newest first. Click one to play it, or show it in its folder. A file you deleted or moved shows as missing. Pages lists the pages you opened and the searches you typed, by day; search it, click one to open it again, or clear the last hour, the last day or all of it. The address bar suggests from it as you type. Each list has its own switch in Settings. It all stays on your computer, and an agent's browsing is never added.

</details>

### Ad blocker

It blocks ad scripts, ad pictures and ad videos, and hides the empty ad boxes. It is [Ghostery's ad blocker](https://github.com/ghostery/adblocker) with the lists uBlock Origin uses for ads: EasyList, Peter Lowe's list and uBlock Origin's own filters. The lists ship inside the app and update with each release; the app never downloads them.

It also stops pop-up and pop-under ads: a page opens a new tab only when you click a link that goes there (or Ctrl+click or middle-click one). When it stops one, the address bar says "Pop-up blocked", with "Open it" and "Always allow on this site".

A site that won't play, or says to turn off your ad blocker: click the shield in the address bar. Ads are allowed on that site from then on, also after a restart, and the page reloads. Click it again to block them again. An agent does the same with `set_ad_blocking`. To start with ads allowed everywhere, turn off "Block ads on new sites" in Settings; the shield still blocks them on one site.

## Use it from an agent

Your agent opens a page, sees the videos, and downloads the one you want. The window stays hidden. It works in any agent that runs local tools: over MCP, or as a plain command.

[![damrtnk/downloader MCP server](https://glama.ai/mcp/servers/damrtnk/downloader/badges/score.svg)](https://glama.ai/mcp/servers/damrtnk/downloader)

**The easy way:** open Settings in the app, go to "Use from an agent", pick your agent and copy its line. The path to the app is already filled in.

**By hand:** below, `downloader` is the app's command, as the .deb installs it. Anywhere else, use the app's full path:

| Installed from | The app's command |
|---|---|
| Linux, AppImage | `~/.local/share/downloader/downloader`, made when you first start the AppImage. It keeps working when the AppImage is renamed, moved or downloaded again. |
| Windows | `"C:\Users\<you>\AppData\Local\Programs\downloader\Downloader.exe"` |
| macOS | `/Applications/Downloader.app/Contents/MacOS/Downloader` |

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

Then ask, for example: "Download the video on https://example.com/watch/123".

Add `--show` after `--mcp` to watch what the agent does. ChatGPT on the web (chatgpt.com) can't use apps on your computer: use the ChatGPT desktop app or Codex.

<details>
<summary><b>Claude Desktop, Cursor and other MCP clients (JSON)</b></summary>

<br>

Claude Desktop (`claude_desktop_config.json`, then restart Claude), Cursor (`~/.cursor/mcp.json`) and most other MCP clients take this JSON:

```json
{ "mcpServers": { "downloader": { "command": "downloader", "args": ["--mcp"] } } }
```

Claude Desktop's file is `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS and `%APPDATA%\Claude\claude_desktop_config.json` on Windows.

</details>

<details>
<summary><b>Codex's config file (TOML)</b></summary>

<br>

Codex's own file, `~/.codex/config.toml`, if you'd rather edit it. The ChatGPT desktop app reads the same file, or add it there in Settings, MCP servers.

```toml
[mcp_servers.downloader]
command = "downloader"
args = ["--mcp"]
```

</details>

<details>
<summary><b>The MCP tools</b></summary>

<br>

- `open_page`: open a page and list the videos found on it, main one first
- `list_videos`: list them again, for players that load late
- `download_video`: download one, at the default quality or the one you pick, with the file name and folder you give if you like. Or give it just a page address: it takes that page's main video.
- `download_status`: follow a download. No call waits more than 50 seconds, so agents that give up on a tool after a minute (Codex, Pi) never do.
- `pause_download`, `resume_download`, `cancel_download`: pause one and go on later (also after a restart), retry a failed one, or stop it and delete what it fetched
- `list_downloads`: past downloads, yours and the agent's, newest first, with their paths
- `screenshot`, `click`: see the page, press play, close a cookie banner
- `show_window`, `window_status`: a visible window for what only you can do, like a login or a captcha. The login is kept.
- `set_ad_blocking`: turn the ad blocker off for a site that won't play with it, or back on

</details>

### Without MCP

Some agents do better with a plain command than with tools. The same app is one:

```sh
downloader get https://example.com/watch/123 --json
downloader list https://example.com/watch/123 --json
```

`get` saves the page's main video and prints one JSON line with the file's path. `list` prints the videos on the page.

Options: `--quality=720p`, `--name="File name"`, `--dir=<folder>`, `--video=<url from list>`, `--wait=<seconds>`. Write each value after `=`: on Windows the app quits at once (exit code -1) when a separate word follows the page address.

Exit codes: 0 done, 1 download failed, 2 bad arguments, 3 no video to download, 4 the page didn't open, 130 interrupted. `downloader help` has the rest. On Windows, in PowerShell: `& "C:\...\Downloader.exe" get <page-url> --json`.

### The skill

A skill tells your agent all of this: [`skills/downloader/SKILL.md`](skills/downloader/SKILL.md).

- Most agents at once: `npx skills add damrtnk/downloader` ([on skills.sh](https://skills.sh/damrtnk/downloader/downloader))
- Claude Code: copy the `downloader` folder into `~/.claude/skills/`
- Pi and other agents that read the shared Agent Skills folder: copy it into `~/.agents/skills/`

## What it won't do

- **No DRM, no decryption.** It never breaks or gets around any protection or encryption. DRM-protected videos and encrypted streams are refused.
- **Only what the page already plays.** On YouTube too: YouTube's own player fetches the video, the app keeps what it receives.
- **No piracy.** No links to piracy sites, nothing that points you to them.
- **No account, no analytics.** Besides the pages you open, one check for a new version at start, which Settings turns off. No auto-update: when a new version is out, the window says so and "Download" opens its release page.

## How it works

It is an Electron app. It watches what its built-in browser loads and spots video files and HLS and DASH streams. It fetches a stream's parts itself, with the page's cookies, and the bundled ffmpeg joins them into one MP4. On YouTube it keeps what YouTube's player fetches, which takes about 10 seconds per minute of video.

## Run from source

Needs Node 24.

```sh
git clone https://github.com/damrtnk/downloader
cd downloader
npm install
npm start                              # the window
bin/downloader-mcp                     # the MCP server
bin/downloader get <page-url> --json   # the command line
npm test                               # tests against a local test site
npm run dist                           # installers for this system, into dist/
```

The app refuses to start without Chromium's sandbox. A throwaway container (a directory's check such as Glama's, or CI) can't give it one, so there, and only there, start the MCP server with `DOWNLOADER_IN_CONTAINER=1 bin/downloader-mcp`: it turns the sandbox off and says so on stderr. It works only for an agent, never for the window. Don't use it on a computer you use.

## Contact

Questions, bugs or a takedown request: [d@damrtnk.com](mailto:d@damrtnk.com).

## License

MIT. The bundled ffmpeg is GPL; its license ships next to it inside the app. The ad blocker ([@ghostery/adblocker-electron](https://github.com/ghostery/adblocker)) is MPL-2.0. Its filter lists keep their own licenses: EasyList (GPLv3 or CC BY-SA 3.0), uBlock Origin's filters (GPLv3), Peter Lowe's list (its terms at pgl.yoyo.org).

Made by [damrtnk](https://damrtnk.com).
