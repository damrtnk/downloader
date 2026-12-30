// The command line, for agents that prefer a shell to MCP:
//   downloader get <page-url> [--quality=720p] [--name=..] [--dir=..] [--video=<url>] [--wait=20] [--json]
//   downloader list <page-url> [--wait=20] [--json]
//   downloader posts <profile-url> [--count=12] [--json]
// Options take their value after '=': on Windows, Electron quits at once (exit
// code -1, before any of this code runs) when a separate word follows the page
// address (CVE-2018-1000006 guard, shell/app/command_line_args.cc).
// It runs the app's own core hidden, on the agent's profile (logins made in
// show_window count), and prints one result: a JSON line with --json. Its
// downloads go to History as the agent's. Also: the helpers open_page and
// download_video (with page_url) share with it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import launcher from './launcher.cjs';
import { listPosts } from './posts.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const EXIT = { ok: 0, failed: 1, usage: 2, novideo: 3, noopen: 4, interrupted: 130 };

const USAGE = `Downloader: download the video a web page plays.

Usage:
  downloader get <page-url> [options]   download the page's main video
  downloader list <page-url> [options]  list the videos the page plays
  downloader posts <profile-url>        list a profile's or channel's latest
                                        videos; then "get" each
  downloader --mcp                      run as an MCP server (stdin/stdout)
  downloader                            open the window

Options:
  --json             print one JSON line as the result
  --quality=<q>      e.g. 720p (default: Settings, 1080p or the next lower)
  --name=<name>      file name without extension (default: the page title)
  --dir=<folder>     folder to save into (default: Settings, ~/Downloads)
  --video=<url>      download this video (its url from "list") instead of
                     the main one
  --count=<n>        how many posts (default 12)
  --wait=<seconds>   wait at most this long for videos to show up (default 20)
  --show             show the window while it works

Write each option's value after "=" (--dir=<folder>, not --dir <folder>):
on Windows the app quits at once, with exit code -1, when a separate word
follows the page address.

Exit codes: 0 done, 1 download failed, 2 bad arguments, 3 no video to
download (none found, DRM or unsupported), 4 the page did not open,
130 interrupted (the partial file is deleted).`;

const OPTIONS = { quality: true, name: true, dir: true, video: true, count: true, wait: true, json: false, show: false };

// argv: the arguments after the app (and after "." from the source). Returns
// null when the app was not started as a command; prints help or a usage error
// and exits on its own.
export function parseCli(argv) {
  const words = argv.filter((a) => !a.startsWith('-'));
  const cmd = words[0];
  if (cmd === 'help' || (argv.includes('--help') && !argv.includes('--mcp'))) exitNow(USAGE, EXIT.ok);
  if (!['get', 'list', 'posts'].includes(cmd)) return null;
  const opts = {};
  const rest = [];
  for (let i = argv.indexOf(cmd) + 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      rest.push(a);
      continue;
    }
    const [key, inline] = a.slice(2).split(/=(.*)/s);
    // Anything else starting with -- is Chromium's or Electron's (e.g. --host-resolver-rules).
    if (!(key in OPTIONS)) continue;
    if (!OPTIONS[key]) opts[key] = true;
    else if (inline !== undefined) opts[key] = inline;
    else if (i + 1 < argv.length) opts[key] = argv[++i];
    else usage(`--${key} needs a value.`, opts);
  }
  if (rest.length !== 1) usage(rest.length ? `Unexpected: ${rest.slice(1).join(' ')}` : `${cmd} needs a page address.`, opts);
  if (opts.wait !== undefined && !(Number(opts.wait) >= 0)) usage('--wait takes seconds, e.g. --wait=30', opts);
  if (opts.count !== undefined && !(Number.isInteger(Number(opts.count)) && Number(opts.count) >= 1 && Number(opts.count) <= 100)) usage('--count takes a number from 1 to 100, e.g. --count=5', opts);
  return { cmd, url: rest[0], ...opts, wait: opts.wait !== undefined ? Number(opts.wait) : 20 };
}

function usage(error, opts) {
  if (opts.json) exitNow(JSON.stringify({ ok: false, error, exit: EXIT.usage }), EXIT.usage);
  exitNow(`${error} Run "downloader help" for the options.`, EXIT.usage, true);
}

function exitNow(text, code, stderr = false) {
  (stderr ? process.stderr : process.stdout).write(text + '\n');
  process.exit(code);
}

// Opens a page and waits at most loadMs for it to load (a heavy page may never
// finish: the videos it plays count before that). Throws when it can't open.
export async function openWithin(api, url, loadMs) {
  const opening = api.openPage(url);
  opening.catch(() => {});
  await Promise.race([opening, sleep(loadMs)]);
}

// Waits for the page's videos: at least minMs, then until one can be downloaded
// and the list has not changed for settleMs (the main one may still change), at
// most maxMs. Returns api.state().
export async function waitForVideos(api, { minMs = 3000, maxMs = 20000, settleMs = 2000 } = {}) {
  const start = Date.now();
  let last = null;
  let changed = start;
  for (;;) {
    const s = api.state();
    const key = s.videos.map((v) => `${v.id}:${v.can_download}`).join();
    const now = Date.now();
    if (key !== last) {
      last = key;
      changed = now;
    }
    const ready = s.videos.some((v) => v.can_download) && now - start >= minMs && now - changed >= settleMs;
    if (ready || now - start >= maxMs) return s;
    await sleep(250);
  }
}

// The video to download: the one asked for (its url from "list", or its id;
// ids are given in the order videos show up, so they can differ between runs),
// else the main one (first).
const bare = (u) => String(u).split(/[?#]/)[0];
export function pickVideo(videos, id) {
  const v = id ? (videos.find((x) => x.url === id) ?? videos.find((x) => x.id === id) ?? videos.find((x) => bare(x.url) === bare(id))) : videos[0];
  if (!v)
    return {
      error: id
        ? `No video "${id}" on the page (found ${videos.length}; run "list" for their urls).`
        : 'No video found on the page. It may need a click on Play or a cookie banner: use the MCP tools (screenshot, click) or the window.',
    };
  if (!v.can_download) return { error: `Cannot download ${v.id}: ${v.reason}` };
  return { video: v };
}

// How an agent starts this copy of the app: the AppImage's launcher (it keeps
// working when the AppImage is renamed or moved; launcher.cjs), the .deb's
// "downloader" on PATH, the installed app, or bin/downloader in the source.
export function agentCommand(here) {
  if (process.defaultApp) return path.resolve(here, '..', 'bin', 'downloader');
  const appimage = launcher.agentCommandFor();
  if (appimage) return appimage;
  if (process.platform === 'linux') {
    try {
      if (fs.realpathSync('/usr/bin/downloader') === fs.realpathSync(process.execPath)) return 'downloader';
    } catch {}
  }
  return process.execPath;
}

const mb = (bytes) => Math.round((bytes / 1048576) * 10) / 10;

export async function runCli(api, cli) {
  const { core } = api;
  let dl = null;
  let done = false;
  const finish = async (code, result, human) => {
    if (done) return;
    done = true;
    const line = cli.json ? JSON.stringify({ ...result, exit: code }) : human;
    // The JSON line always goes to stdout; a person's error message to stderr.
    // Written before exiting: pipes are asynchronous on Windows.
    const out = cli.json || code === EXIT.ok ? process.stdout : process.stderr;
    if (line) await new Promise((r) => out.write(line + '\n', () => r()));
    await api.settle();
    app.exit(code);
  };
  const fail = (code, error) => finish(code, { ok: false, error }, `Error: ${error}`);

  // Ctrl+C, or an agent's shell giving up: stop the download and delete what it fetched.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(sig, () => {
      if (dl && ['queued', 'downloading', 'paused'].includes(dl.state)) core.cancel(dl.id);
      fail(EXIT.interrupted, `Interrupted (${sig})${dl ? '; the partial file was deleted' : ''}.`);
    });

  if (cli.cmd === 'posts') {
    try {
      const found = await listPosts(api, cli.url, { count: Number(cli.count ?? 12) });
      return finish(EXIT.ok, { ok: true, ...found }, found.posts.join('\n'));
    } catch (e) {
      return fail(/^Could not open/.test(e.message) ? EXIT.noopen : EXIT.novideo, e.message);
    }
  }

  try {
    await openWithin(api, cli.url, 30000);
  } catch (e) {
    return fail(EXIT.noopen, `Could not open ${cli.url}: ${e.message}`);
  }
  const s = await waitForVideos(api, { maxMs: cli.wait * 1000, minMs: Math.min(3000, cli.wait * 1000) });

  if (cli.cmd === 'list') {
    const human = s.videos.length
      ? s.videos
          .map((v) => [v.id, v.main ? 'main' : '    ', v.kind, v.can_download ? (v.qualities?.join(',') ?? v.quality ?? '') : `refused: ${v.reason}`, v.duration_s ? `${v.duration_s} s` : '', v.name ?? ''].join('  '))
          .join('\n')
      : 'No video found on the page.';
    const code = s.videos.length ? EXIT.ok : EXIT.novideo;
    if (!cli.json && code !== EXIT.ok) return fail(code, 'No video found on the page.');
    return finish(code, { ok: code === EXIT.ok, url: s.url, title: s.title, videos: s.videos }, human);
  }

  const pick = pickVideo(s.videos, cli.video);
  if (pick.error) return fail(EXIT.novideo, pick.error);
  const v = pick.video;
  // --dir is a path from where the command runs (or ~/...), like any shell tool.
  const folder = cli.dir ? path.resolve(cli.dir.replace(/^~(?=$|[\\/])/, os.homedir())) : undefined;
  try {
    dl = core.download(v.id, { quality: cli.quality, name: cli.name, folder });
  } catch (e) {
    return fail(EXIT.failed, e.message);
  }
  // Progress only for a person at a terminal; an agent reads the result line.
  const tty = process.stderr.isTTY;
  const ticker = tty && setInterval(() => process.stderr.write(`\r${dl.state} ${Math.round(dl.progress * 100)} % (${mb(dl.bytes)} MB)   `), 500);
  await core.waitForDownload(dl.id, 2 ** 31 - 1);
  if (ticker) {
    clearInterval(ticker);
    process.stderr.write('\n');
  }
  if (done) return; // interrupted meanwhile
  if (dl.state !== 'done') {
    const error = dl.error || `The download ended ${dl.state}.`;
    if (dl.state !== 'cancelled') core.cancel(dl.id); // no partial file, nothing left paused
    return fail(EXIT.failed, error);
  }
  const size = fs.existsSync(dl.file) ? fs.statSync(dl.file).size : dl.bytes;
  return finish(
    EXIT.ok,
    {
      ok: true,
      file: dl.file,
      name: path.basename(dl.file),
      folder: path.dirname(dl.file),
      quality: dl.quality,
      size_mb: mb(size),
      duration_s: v.duration_s,
      kind: v.kind,
      video_id: v.id,
      page_url: s.url,
      page_title: s.title,
    },
    `${dl.file}  (${[dl.quality, `${mb(size)} MB`].filter(Boolean).join(', ')})`
  );
}
