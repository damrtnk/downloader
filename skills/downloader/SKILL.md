---
name: downloader
description: Download the video a web page plays (YouTube, X, Instagram, TikTok, HLS and DASH players, plain files) with the Downloader desktop app, from the shell or over its MCP tools. Use when the user asks to download, save or grab a video from a page, or to list the videos on a page.
---

# Downloader

Downloader is a desktop app with its own browser. It opens a page, sees the videos the page plays, and saves one as a file. It runs hidden for an agent. It refuses DRM-protected and encrypted videos on purpose; say so to the user and stop.

## Find the app

Use the first one that exists:

- `downloader` on PATH (Linux, the .deb)
- `/Applications/Downloader.app/Contents/MacOS/Downloader` (macOS)
- `C:\Users\<user>\AppData\Local\Programs\downloader\Downloader.exe` (Windows; run it as `& "<path>" ...` in PowerShell)
- `~/.local/share/downloader/downloader` (Linux, the AppImage, once it has been started; it finds the AppImage after a rename or move)
- An AppImage the user names, e.g. `~/Downloads/downloader-linux-x64.AppImage`
- From the source: `<repo>/bin/downloader`

If none is there, ask the user where it is, or point them to https://github.com/damrtnk/downloader to install it.

## From the shell

```sh
downloader get <page-url> --json                 # the page's main video
downloader list <page-url> --json                # the videos on the page
downloader get <page-url> --video=<url> --json   # one from list, by its url
downloader posts <profile-url> --count=5 --json  # a profile's latest videos, then get each
```

Options for `get`: `--quality=720p` (one of the video's qualities from `list`), `--name="File name"`, `--dir=<folder>`, `--wait=<seconds>` (how long to wait for videos to show up, default 20). Without `--quality`, `--dir` or `--name` it uses the app's Settings: 1080p or the next lower, the Downloads folder, the page title. Always write the value after `=`: on Windows the app quits at once (exit code -1, no output) when a separate word follows the page address.

The result is one JSON line on stdout (on Windows an empty line comes first: skip blank lines, or parse all of stdout as JSON). `get` gives `file` (the saved path), `quality`, `size_mb`, `duration_s`. `list` gives `videos`, main one first (`main: true`), each with `url`, `kind`, `qualities`, `can_download` and, when it can't, `reason`.

Exit codes: 0 done, 1 download failed (`error` says why), 2 bad arguments, 3 no video to download (none found, DRM or unsupported), 4 the page did not open, 130 interrupted. A download runs until it is done: a long video takes minutes (YouTube about 10 s per minute of video), so give the command a long timeout or run it in the background. `downloader help` lists everything.

Exit 3 with "No video found" usually means the page waits for a click on Play or a cookie banner. Use the MCP tools for that (below), or ask the user.

## Over MCP

If the `downloader` MCP tools are there, the usual flow:

1. `open_page(url)` lists the videos, main one first, each with an `id`.
2. `download_video(video_id)` starts it and answers at once with a download `id` and the `file` path. Or `download_video(page_url)` alone: opens the page and takes its main video in one call.
3. `download_status(download_id, wait_seconds: 30)` until `state` is `done`. Every wait stops after 50 s so no call times out; just call again.

Several videos of one creator: `list_posts(profile_url, count)` gives page addresses, newest first; `download_video(page_url, name)` each of them, with a name of your own (some sites give every page the same title).

When nothing shows up: `screenshot`, then `click` at the Play button or the cookie banner's button (screenshot pixels), then `list_videos`. If a click set off a pop-up ad, the ad blocker refused it and `popup_blocked` has its address; `open_page` it only if you need that page. A page that won't play with the ad blocker: tell the user, and turn it off for that site (`set_ad_blocking(on: false)`) only if they say so.

A login or captcha: `show_window(url)` opens a window for the user. Tell them to log in and close it; the login is kept for next time.

`pause_download`, `resume_download` and `cancel_download` control a download. `list_downloads` is the history of past downloads (the user's and yours), not the videos on a page: for those, use `list_videos`.

## Add it to an agent

The app's Settings, "Use from an agent", shows the line for each agent with the app's real path. The README lists them too.
