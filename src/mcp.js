// The MCP server: the main way to use the app. An agent opens a page, sees the
// videos the page plays, and downloads them.

import { app } from 'electron';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { click } from './click.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });

export async function startMcp(api) {
  const { core, view } = api;
  const server = new McpServer(
    { name: 'downloader', version: '0.1.0' },
    {
      instructions:
        'A video downloader with its own built-in browser. Typical flow: open_page(url) → look at the videos it returns ' +
        '(call list_videos again after a few seconds if the player loads late) → download_video(id) → download_status(id, wait_seconds). ' +
        'Videos are found by watching what the page loads, so a video only shows up once the page starts loading it. ' +
        'If nothing shows up, take a screenshot: the page may need a click on a play button or a cookie banner (use click). ' +
        'If the page needs a login or a captcha, use show_window and let the user do it; the login is remembered. ' +
        'The list starts with the page\'s main video (main: true): the one playing with sound, else the biggest on screen or the longest; the rest are other clips and previews. Videos from ad networks are never listed. ' +
        'A stream quality labelled "audio only" has no picture. ' +
        'Ads are blocked by default (open_page and list_videos say so in ad_blocking); if a page will not play or asks to turn off the ad blocker, call set_ad_blocking with on: false for its site, which reloads the page. ' +
        'DRM-protected and encrypted streams are refused on purpose. ' +
        'An entry of kind "pieces" is a file the page\'s player fetches by script, often in pieces (sometimes a video file and an audio file side by side); it downloads as one MP4. ' +
        'An entry of kind "youtube" is a YouTube video: downloading it plays it in a hidden page with YouTube\'s own player (sound off, sped up) and keeps what the player receives, so it takes a while (about 10 seconds per minute of video, sometimes more); by default at the default quality from Settings (or the nearest lower one the player offers). ' +
        'pause_download, resume_download and cancel_download control a download; a paused one keeps what it has and goes on from there (also after the app restarts: unfinished downloads come back paused). ' +
        'A dropped connection is tried again by itself a few times; then the state is "failed" and resume_download tries again from where it stopped. ' +
        'list_downloads lists past downloads (the window\'s too), newest first, with their paths. ' +
        'An entry of kind "unsupported" means the page plays a video whose format the app cannot read yet; it cannot be downloaded.',
    }
  );

  server.registerTool(
    'open_page',
    {
      title: 'Open a page',
      description:
        'Open a web page in the built-in browser and return the videos found on it after waiting. Opening a new page clears the previous list.',
      inputSchema: {
        url: z.string().describe('The page address, e.g. https://example.com/watch/123'),
        wait_seconds: z.number().min(0).max(60).default(5).describe('How long to wait after the page loads for players to start (default 5)'),
      },
    },
    async ({ url, wait_seconds }) => {
      try {
        await api.openPage(url);
      } catch (e) {
        return fail(`Could not open ${url}: ${e.message}`);
      }
      await sleep(wait_seconds * 1000);
      const s = api.state();
      return json({ url: s.url, title: s.title, ad_blocking: s.ad_blocking.on, videos: s.videos });
    }
  );

  server.registerTool(
    'list_videos',
    {
      title: 'List found videos',
      description: 'List the videos found on the current page so far, the main one first (main: true); ads are left out. Each has an id for download_video, and can_download/reason.',
      inputSchema: {
        wait_seconds: z.number().min(0).max(60).default(0).describe('Wait this long before listing (default 0)'),
      },
    },
    async ({ wait_seconds }) => {
      await sleep(wait_seconds * 1000);
      const s = api.state();
      return json({ url: s.url, title: s.title, ad_blocking: s.ad_blocking.on, videos: s.videos });
    }
  );

  server.registerTool(
    'set_ad_blocking',
    {
      title: 'Turn the ad blocker on or off for a site',
      description:
        'The built-in ad blocker is on for every site by default. Turn it off for one site (e.g. when the page will not play, or says to turn off the ad blocker), or back on. ' +
        'Remembered across restarts. When the open page is on that site, it reloads; then call list_videos after a few seconds.',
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
        'Start downloading a found video. Streams (HLS, DASH, Vimeo JSON, YouTube) are saved as MP4; plain files keep their format. ' +
        'With no quality given it takes the default from the app\'s Settings (default_quality in list_videos: 1080p unless changed, else the nearest lower one). ' +
        'With no folder given it saves to the folder in Settings (the Downloads folder unless changed); a folder that does not exist is created. ' +
        'With no name given the file is named after the page title (the name field in list_videos). The answer has the saved file\'s path (file, folder). ' +
        'Only so many downloads run at once (Settings); the rest are "queued" until their turn. Returns a download id; ' +
        'use download_status to follow it, or set wait_seconds to wait here.',
      inputSchema: {
        video_id: z.string().describe('The id from open_page or list_videos, e.g. "v1"'),
        quality: z.string().optional().describe('One of the video\'s qualities from list_videos, e.g. "720p" (default: default_quality, from Settings)'),
        name: z.string().optional().describe('File name, without folder, e.g. "Launch day" (the extension is added; characters a file system refuses are replaced). Default: the page title'),
        folder: z
          .string()
          .optional()
          .describe('Folder to save into: an absolute path, "~/..." or a folder inside the download folder from Settings, e.g. "clips" (created if missing; default: the folder in Settings)'),
        wait_seconds: z.number().min(0).max(600).default(0).describe('Wait up to this long for the download to finish (default 0)'),
      },
    },
    async ({ video_id, quality, name, folder, wait_seconds }) => {
      let dl;
      try {
        dl = core.download(video_id, { folder, quality, name });
      } catch (e) {
        return fail(e.message);
      }
      dl = await core.waitForDownload(dl.id, wait_seconds * 1000);
      return json(api.publicDownload(dl));
    }
  );

  server.registerTool(
    'download_status',
    {
      title: 'Download status',
      description:
        'Progress of one download, or of all downloads if no id is given. state: queued (waiting for its turn), downloading, paused, failed (error says why; resume_download retries), cancelled or done (file is the saved file). ' +
        'note: a retry under way, or that it had to start over. wait_seconds waits until it is no longer queued or downloading.',
      inputSchema: {
        download_id: z.string().optional().describe('The id from download_video, e.g. "d1"'),
        wait_seconds: z.number().min(0).max(600).default(0).describe('Wait up to this long for the download to finish (default 0)'),
      },
    },
    async ({ download_id, wait_seconds }) => {
      if (!download_id) return json(core.listDownloads().map(api.publicDownload));
      try {
        const dl = await core.waitForDownload(download_id, wait_seconds * 1000);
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
  control('pause_download', 'Pause a download', 'Pause a running or queued download. It keeps what it has fetched; resume_download goes on from there.', 'pause');
  control(
    'resume_download',
    'Resume or retry a download',
    'Resume a paused download, or retry a failed one, from where it stopped (it waits for its turn if others are running). A queued download starts now. YouTube downloads start over.',
    'resume'
  );
  control('cancel_download', 'Cancel a download', 'Stop a download for good and delete what it had fetched. A finished download is not touched.', 'cancel');

  server.registerTool(
    'list_downloads',
    {
      title: 'List past downloads',
      description:
        'The download history, newest first: every finished download, by this agent or by the person in the app\'s window (by: "agent" or "window"), ' +
        'with the saved file\'s path (file), whether it is still there (exists), the page it came from, quality, size and time. Kept across restarts; ' +
        'with History off in Settings (history_on: false) nothing new is added. For downloads still running, use download_status.',
      inputSchema: {
        limit: z.number().int().min(1).max(2000).default(50).describe('At most this many, newest first (default 50)'),
      },
    },
    async ({ limit }) => json(api.history(limit))
  );

  server.registerTool(
    'screenshot',
    {
      title: 'Screenshot the page',
      description: 'See the current page as an image. Its pixel coordinates are the ones click uses.',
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
        'Click at a point of the page, in screenshot pixels: to press a play button or close a cookie banner. Returns the videos found after the click. ' +
        'A link that opens a new tab opens here instead; a pop-up or pop-under ad the click set off is refused (popup_blocked: its address) while the ad blocker is on for the site.',
      inputSchema: {
        x: z.number().describe('Pixels from the left of the screenshot'),
        y: z.number().describe('Pixels from the top of the screenshot'),
        wait_seconds: z.number().min(0).max(60).default(2).describe('Wait after the click before listing videos (default 2)'),
      },
    },
    async ({ x, y, wait_seconds }) => {
      const before = api.refusedPopups().count;
      try {
        await click(view.webContents, x, y);
      } catch (e) {
        return fail(`Could not click: ${e.message}`);
      }
      await sleep(wait_seconds * 1000);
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
        'Open a visible browser window on the same browser profile, for things only the user can do: log in, solve a captcha, accept terms. ' +
        'Tell the user what to do and to close the window when done. The login is kept (also after a restart), like in a normal browser. ' +
        'When the window closes, the current page reloads with the login. Returns right away.',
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
      description: 'Whether the window from show_window is still open. With wait_seconds, waits up to that long for the user to close it.',
      inputSchema: {
        wait_seconds: z.number().min(0).max(600).default(0).describe('Wait up to this long for the window to close (default 0)'),
        close: z.boolean().default(false).describe('Close the window now instead (the login made so far is kept)'),
      },
    },
    async ({ wait_seconds, close }) => {
      if (close) await api.closeWindow();
      const until = Date.now() + wait_seconds * 1000;
      while (api.isWindowOpen() && Date.now() < until) await sleep(500);
      return json({ open: api.isWindowOpen() });
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // When the agent goes away, so does the app.
  process.stdin.on('end', () => app.quit());
  process.stdin.on('close', () => app.quit());
  console.error('[mcp] downloader ready');
}
