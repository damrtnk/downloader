// The MCP server: the main way to use the app. An agent opens a page, sees the
// videos the page plays, and downloads them.

import net from 'node:net';
import fs from 'node:fs';
import { app } from 'electron';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { click } from './click.js';
import { openWithin, waitForVideos, pickVideo } from './cli.js';
import { listPosts } from './posts.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// No tool call blocks for longer than this: many agents give up on a call after
// 60 s (Codex, Pi). A longer wait_seconds is cut to it; the agent asks again.
export const MAX_WAIT = 50;
const capped = (s, max = MAX_WAIT) => Math.min(Math.max(Number(s) || 0, 0), max) * 1000;
const waitArg = (what, def = 0) => z.number().min(0).default(def).describe(`Wait up to this many seconds ${what} (default ${def}, at most ${MAX_WAIT})`);
const json = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });

export async function startMcp(api) {
  const { core, view } = api;
  const server = new McpServer(
    { name: 'downloader', version: '0.1.0' },
    {
      instructions:
        'A video downloader with its own browser. Flow: open_page(url) → download_video(video_id) → download_status(download_id) until done. ' +
        'Or in one call: download_video(page_url) downloads the page\'s main video. ' +
        'Several videos of one creator: list_posts(profile_url), then download_video(page_url) for each. ' +
        'Videos show up as the page loads them; if none do, take a screenshot and click Play or a cookie banner, then list_videos. ' +
        'The list starts with the main video (main: true); ads are left out. DRM-protected and encrypted videos are refused on purpose. ' +
        'Waits stop after ' + MAX_WAIT + ' s per call so no call times out: then call download_status again. ' +
        'Login or captcha: show_window lets the user do it; the login is kept. A page that will not play with the ad blocker: ask the user before set_ad_blocking(on: false). ' +
        'list_downloads is the history of past downloads, not the videos on a page.',
    }
  );

  server.registerTool(
    'open_page',
    {
      title: 'Open a page',
      description: 'Open a web page and list the videos it plays, main one first. Each has an id for download_video, its qualities and can_download/reason.',
      inputSchema: {
        url: z.string().describe('The page address, e.g. https://example.com/watch/123'),
        wait_seconds: z.number().min(0).default(5).describe('Seconds to wait after the page loads for players to start (default 5, at most 30)'),
      },
    },
    async ({ url, wait_seconds }) => {
      try {
        await openWithin(api, url, 20000); // a page still loading after 20 s is listed as it is
      } catch (e) {
        return fail(`Could not open ${url}: ${e.message}`);
      }
      await sleep(capped(wait_seconds, 30));
      const s = api.state();
      return json({ url: s.url, title: s.title, ad_blocking: s.ad_blocking.on, videos: s.videos });
    }
  );

  server.registerTool(
    'list_videos',
    {
      title: 'List found videos',
      description: 'List the videos found on the open page so far, main one first. Call it again when a player loads late.',
      inputSchema: {
        wait_seconds: waitArg('before listing'),
      },
    },
    async ({ wait_seconds }) => {
      await sleep(capped(wait_seconds));
      const s = api.state();
      return json({ url: s.url, title: s.title, ad_blocking: s.ad_blocking.on, videos: s.videos });
    }
  );

  server.registerTool(
    'list_posts',
    {
      title: "List a profile's latest videos",
      description:
        "The latest videos of a profile or a channel (YouTube, Instagram; X lists posts, also those without a video; TikTok often refuses), newest first, as page addresses: give each to download_video as page_url. When the site wants a login, it says so.",
      inputSchema: {
        profile_url: z.string().describe('The profile or channel, e.g. https://www.instagram.com/nasa/'),
        count: z.number().int().min(1).max(100).default(12).describe('At most this many (default 12)'),
      },
    },
    async ({ profile_url, count }) => {
      try {
        return json(await listPosts(api, profile_url, { count }));
      } catch (e) {
        return fail(e.message);
      }
    }
  );

  server.registerTool(
    'set_ad_blocking',
    {
      title: 'Turn the ad blocker on or off for a site',
      description:
        'The ad blocker is on for every site by default. Turn it off for a site whose page will not play, only when the user agrees, or back on. Remembered; the open page reloads.',
      inputSchema: {
        on: z.boolean().describe('true: block ads on the site; false: allow them'),
        site: z.string().optional().describe('The site, as a host name or a page address, e.g. "example.com" (default: the open page\'s site)'),
      },
    },
    async ({ on, site }) => {
      try {
        return json(api.setAdBlocking(site, on));
      } catch (e) {
        return fail(`Could not change the ad blocker: ${e.message} (open a page first, or name the site)`);
      }
    }
  );

  server.registerTool(
    'download_video',
    {
      title: 'Download a video',
      description:
        'Start downloading a video; answers at once with a download id and the file path (follow it with download_status). ' +
        'Give video_id from open_page, or page_url alone to open a page and take its main video. Streams are saved as MP4. ' +
        'Defaults come from the app\'s Settings: quality default_quality (1080p or the next lower), the Downloads folder, the page title as the name. ' +
        'YouTube takes about 10 s per minute of video.',
      inputSchema: {
        video_id: z.string().optional().describe('The id from open_page or list_videos, e.g. "v1"'),
        page_url: z.string().optional().describe('Instead of video_id: a page address; opens it and downloads its main video'),
        quality: z.string().optional().describe('One of the video\'s qualities from list_videos, e.g. "720p" (default: default_quality, from Settings)'),
        name: z.string().optional().describe('File name, without folder, e.g. "Launch day" (the extension is added; characters a file system refuses are replaced). Default: the page title'),
        folder: z
          .string()
          .optional()
          .describe('Folder: an absolute path, "~/..." or a folder inside the download folder, e.g. "clips" (created if missing)'),
        wait_seconds: waitArg('for the download to finish'),
      },
    },
    async ({ video_id, page_url, quality, name, folder, wait_seconds }) => {
      const until = Date.now() + capped(wait_seconds);
      let dl;
      try {
        if (!video_id && !page_url) return fail('Give video_id (from open_page) or page_url.');
        if (!video_id) {
          await openWithin(api, page_url, 15000);
          const pick = pickVideo((await waitForVideos(api, { maxMs: 15000 })).videos);
          if (pick.error) return fail(pick.error);
          video_id = pick.video.id;
        }
        dl = core.download(video_id, { folder, quality, name });
      } catch (e) {
        return fail(e.message);
      }
      dl = await core.waitForDownload(dl.id, until - Date.now());
      return json(api.publicDownload(dl));
    }
  );

  server.registerTool(
    'download_status',
    {
      title: 'Download status',
      description:
        'Progress of a download (or of all, with no id). state: queued, downloading, paused, failed (error says why; resume_download retries), cancelled or done (file is the saved file).',
      inputSchema: {
        download_id: z.string().optional().describe('The id from download_video, e.g. "d1"'),
        wait_seconds: waitArg('for it to finish'),
      },
    },
    async ({ download_id, wait_seconds }) => {
      if (!download_id) return json(core.listDownloads().map(api.publicDownload));
      try {
        const dl = await core.waitForDownload(download_id, capped(wait_seconds));
        return json(api.publicDownload(dl));
      } catch (e) {
        return fail(e.message);
      }
    }
  );

  // Pause, resume, cancel: one tool each, the same answer as download_status.
  const control = (name, title, description, action) =>
    server.registerTool(
      name,
      { title, description, inputSchema: { download_id: z.string().describe('The id from download_video or download_status, e.g. "d1"') } },
      async ({ download_id }) => {
        try {
          return json(api.publicDownload(core[action](download_id)));
        } catch (e) {
          return fail(e.message);
        }
      }
    );
  control('pause_download', 'Pause a download', 'Pause a download; it keeps what it has (also after a restart).', 'pause');
  control('resume_download', 'Resume or retry a download', 'Resume a paused download or retry a failed one from where it stopped. A queued one starts now.', 'resume');
  control('cancel_download', 'Cancel a download', 'Stop a download and delete what it fetched. A finished one is not touched.', 'cancel');

  server.registerTool(
    'list_downloads',
    {
      title: 'List past downloads',
      description:
        'Past downloads, newest first, by an agent or the person in the window (by), with the file path and whether it still exists. Not the videos on a page (list_videos).',
      inputSchema: {
        limit: z.number().int().min(1).max(2000).default(50).describe('At most this many (default 50)'),
      },
    },
    async ({ limit }) => json(api.history(limit))
  );

  server.registerTool(
    'screenshot',
    {
      title: 'Screenshot the page',
      description: 'See the open page as an image; click takes its pixel coordinates.',
      inputSchema: {},
    },
    async () => {
      const { width } = view.getBounds();
      // A hidden window paints lazily, so a capture can fail or hang: retry with a time limit.
      let img = null;
      let lastError = 'nothing painted yet';
      if (api.offscreen) {
        const f = api.lastFrame();
        if (f && !f.isEmpty()) img = f;
      }
      for (let i = 0; i < 5 && !img; i++) {
        try {
          view.webContents.invalidate();
          const shot = await Promise.race([view.webContents.capturePage(), sleep(2000).then(() => null)]);
          if (shot && !shot.isEmpty()) img = shot;
          else lastError = shot ? 'empty image' : 'capture timed out';
        } catch (e) {
          lastError = e.message;
        }
        if (!img) await sleep(300);
      }
      if (!img) return fail(`Could not take a screenshot (${lastError}). Try again in a moment.`);
      // A shown window's capture is in screen pixels (2x on a HiDPI screen): scale it to
      // the page's. The offscreen page paints at 1 pixel per page pixel already, and
      // at its own size (the window's, not the view's), so it is left as it is.
      if (!api.offscreen && img.getSize().width !== width) img = img.resize({ width });
      return { content: [{ type: 'image', data: img.toPNG().toString('base64'), mimeType: 'image/png' }] };
    }
  );

  server.registerTool(
    'click',
    {
      title: 'Click on the page',
      description:
        'Click a point of the page, in screenshot pixels (Play, a cookie banner) and list the videos after it. A pop-up ad the click opened is refused: popup_blocked has its address (open_page it if you need it).',
      inputSchema: {
        x: z.number().describe('Pixels from the left of the screenshot'),
        y: z.number().describe('Pixels from the top of the screenshot'),
        wait_seconds: z.number().min(0).default(2).describe('Seconds to wait after the click (default 2, at most 30)'),
      },
    },
    async ({ x, y, wait_seconds }) => {
      const before = api.refusedPopups().count;
      try {
        await click(view.webContents, x, y);
      } catch (e) {
        return fail(`Could not click: ${e.message}`);
      }
      await sleep(capped(wait_seconds, 30));
      const s = api.state();
      const refused = api.refusedPopups();
      return json({ url: s.url, title: s.title, videos: s.videos, popup_blocked: refused.count > before ? refused.url : null });
    }
  );

  server.registerTool(
    'show_window',
    {
      title: 'Show a browser window to the user',
      description:
        'Open a visible browser window for what only the user can do (log in, a captcha). Tell them to close it when done; the login is kept and the page reloads.',
      inputSchema: {
        url: z.string().optional().describe('Page to open in the window, e.g. the site\'s login page (default: the current page)'),
      },
    },
    async ({ url }) => json({ ...api.showWindow(url), hint: 'Ask the user to finish in the window and close it, then continue (window_status tells if it is still open).' })
  );

  server.registerTool(
    'window_status',
    {
      title: 'Is the window still open?',
      description: 'Whether the window from show_window is still open.',
      inputSchema: {
        wait_seconds: waitArg('for the user to close it'),
        close: z.boolean().default(false).describe('Close the window now instead (the login made so far is kept)'),
      },
    },
    async ({ wait_seconds, close }) => {
      if (close) await api.closeWindow();
      const until = Date.now() + capped(wait_seconds);
      while (api.isWindowOpen() && Date.now() < until) await sleep(500);
      return json({ open: api.isWindowOpen() });
    }
  );

  const input = stdin();
  const transport = new StdioServerTransport(input, process.stdout);
  await server.connect(transport);
  // When the agent goes away, so does the app.
  input.on('end', () => app.quit());
  input.on('close', () => app.quit());
  console.error('[mcp] downloader ready');
}

// On Windows, Electron's process.stdin is a stand-in that ends at once (its
// main process doesn't recognise the pipe an agent starts it with), so the
// server reads the pipe itself (proven on the windows-latest runner, task 2.4).
function stdin() {
  if (process.platform !== 'win32') return process.stdin;
  try {
    return new net.Socket({ fd: 0, readable: true, writable: false });
  } catch {
    return fs.createReadStream(null, { fd: 0, autoClose: false });
  }
}
