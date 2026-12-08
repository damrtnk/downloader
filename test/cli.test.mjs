// 2.23: agent first. Each agent's line (no app); the command line `get` and
// `list` against the local test site (exit codes, one JSON line, History);
// download_video with page_url over MCP; an agent started with no screen; the Settings card "Use from an agent"
// with this copy's real command (screenshots in .proof/2.23/).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, serve, BUILT_APP, DURATION } from './fixtures.mjs';
import { connect, probe } from './mcp.test.mjs';
import { launch, windowShot } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { agentLines, quote, mcpJson } from '../src/agents.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, '.proof', '2.23');
const COMMAND = BUILT_APP ?? path.join(root, 'bin/downloader');
// What the Settings card shows: for an AppImage its launcher (src/launcher.cjs;
// fixtures.mjs puts it in a temp folder for the tests), else the app's command.
const CARD_COMMAND = BUILT_APP && process.platform === 'linux' && BUILT_APP.endsWith('.AppImage') ? process.env.DOWNLOADER_LAUNCHER : COMMAND;

// Runs the command line; resolves with its exit code, stdout and stderr.
// On Windows, Electron writes an empty line (\r\n) to stdout at every start;
// lines drops it.
export function cli(args, { env = {}, cwd, killAfter } = {}) {
  return new Promise((resolve) => {
    const p = spawn(COMMAND, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const started = Date.now();
    if (killAfter) killAfter(p);
    p.on('exit', (code) => resolve({ code, out, err, lines: out.split('\n').map((l) => l.trim()).filter(Boolean), ms: Date.now() - started }));
  });
}
const result = (r) => (r.lines.length === 1 ? JSON.parse(r.lines[0]) : null);

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  // --- Each agent's line, no app ---
  const posix = agentLines('/opt/My Apps/Downloader.AppImage', 'linux');
  const line = (lines, id) => lines.find((x) => x.id === id).text;
  check(`a line for each agent (${posix.map((x) => x.name).join(', ')})`, () =>
    assert.deepEqual(posix.map((x) => x.id), ['claude-code', 'codex', 'claude-desktop', 'cursor', 'gemini', 'opencode', 'pi', 'hermes', 'other', 'cli'])
  );
  check(`a path with a space is quoted for the shell: ${line(posix, 'claude-code')}`, () => {
    assert.equal(line(posix, 'claude-code'), `claude mcp add --scope user downloader -- '/opt/My Apps/Downloader.AppImage' --mcp`);
    assert.equal(line(posix, 'codex'), `codex mcp add downloader -- '/opt/My Apps/Downloader.AppImage' --mcp`);
    assert.equal(line(posix, 'gemini'), `gemini mcp add -s user downloader '/opt/My Apps/Downloader.AppImage' -- --mcp`);
    assert.equal(line(posix, 'opencode'), `opencode mcp add downloader --global -- '/opt/My Apps/Downloader.AppImage' --mcp`);
    assert.equal(line(posix, 'pi'), `pi mcp add downloader -- '/opt/My Apps/Downloader.AppImage' --mcp`);
    assert.equal(line(posix, 'hermes'), `hermes mcp add downloader --command '/opt/My Apps/Downloader.AppImage' --args --mcp`);
    assert.equal(quote('downloader', 'linux'), 'downloader');
    assert.equal(quote(`/it's/app`, 'linux'), `'/it'\\''s/app'`);
  });
  const winExe = 'C:\\Users\\Ann Lee\\AppData\\Local\\Programs\\downloader\\Downloader.exe';
  const win = agentLines(winExe, 'win32');
  check(`Windows: double quotes, JSON with escaped backslashes, PowerShell's & for the command line (${line(win, 'cli')})`, () => {
    assert.equal(line(win, 'claude-code'), `claude mcp add --scope user downloader -- "${winExe}" --mcp`);
    assert.deepEqual(JSON.parse(line(win, 'claude-desktop')), { mcpServers: { downloader: { command: winExe, args: ['--mcp'] } } });
    assert.equal(line(win, 'cli'), `& "${winExe}" get <page-url> --json`);
    assert.ok(win.find((x) => x.id === 'claude-desktop').how.includes('%APPDATA%\\Claude\\claude_desktop_config.json'));
  });
  check('macOS: Claude Desktop\'s file under Application Support', () =>
    assert.ok(agentLines('/Applications/Downloader.app/Contents/MacOS/Downloader', 'darwin').find((x) => x.id === 'claude-desktop').how.includes('~/Library/Application Support/Claude/'))
  );

  // --- The command line ---
  const fixtures = path.join(root, 'test/.fixtures');
  build(fixtures);
  const site = await serve(fixtures);
  const slow = await serve(fixtures, { slow: 64 * 1024 });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-cli-'));
  const env = { DOWNLOADER_DIR: path.join(tmp, 'downloads'), DOWNLOADER_PROFILE: path.join(tmp, 'profile') };

  try {
    let r = await cli(['help']);
    check(`help prints the usage and exits 0 (${r.lines.length} lines)`, () => assert.ok(r.code === 0 && /downloader get <page-url>/.test(r.out) && /Exit codes/.test(r.out)));
    r = await cli(['get', '--json']);
    check(`get with no address exits 2 with one JSON line: ${r.out.trim()}`, () => assert.ok(r.code === 2 && result(r)?.ok === false && result(r).exit === 2));

    r = await cli(['list', site.url, '--json'], { env });
    const listed = result(r);
    const main = listed?.videos?.[0];
    check(`list prints one JSON line, exits 0, in ${(r.ms / 1000).toFixed(1)} s: ${listed?.videos?.length} videos, main first (${main?.kind} ${main && new URL(main.url).pathname}); stderr empty`, () => {
      assert.ok(r.code === 0 && listed.ok && listed.videos.length === 8 && main.main && main.can_download);
      assert.equal(r.err.trim(), '');
    });
    const drm = listed.videos.find((v) => v.url.endsWith('/drm/master.m3u8'));
    const hls = listed.videos.find((v) => v.url.endsWith('hls/master.m3u8'));
    check(`list says why a video is refused: "${drm?.reason}"`, () => assert.ok(drm && !drm.can_download && /DRM/.test(drm.reason)));

    r = await cli(['list', site.url], { env });
    check(`list without --json prints a line per video (${r.lines.length})`, () => assert.ok(r.code === 0 && r.lines.length === 8 && /main/.test(r.lines[0])));

    // A relative --dir is from where the command runs.
    r = await cli(['get', site.url, '--json', '--dir', 'clips', '--name', 'My clip'], { env, cwd: tmp });
    let got = result(r);
    check(`get saves the main video where asked, exits 0: ${got?.file} (${got?.size_mb} MB)`, () => {
      assert.ok(r.code === 0 && got.ok && got.file === path.join(tmp, 'clips', 'My clip.mp4') && fs.existsSync(got.file));
      assert.ok(Math.abs(probe(got.file).duration - DURATION) < 0.5);
    });

    r = await cli(['get', site.url, '--json', '--video', hls.url, '--quality', '360p'], { env });
    got = result(r);
    const p = got?.file && probe(got.file);
    check(`get --video <url from list> --quality 360p: an HLS stream at ${p?.video?.height}p, ${p?.duration} s, in the default folder`, () =>
      assert.ok(r.code === 0 && got.quality === '360p' && p.video.height === 360 && Math.abs(p.duration - DURATION) < 0.5 && got.folder === env.DOWNLOADER_DIR)
    );

    r = await cli(['get', site.url, '--json', '--video', drm.url], { env });
    check(`a DRM video exits 3: ${result(r)?.error}`, () => assert.ok(r.code === 3 && /DRM/.test(result(r).error)));
    r = await cli(['get', 'data:text/html,<h1>No video here</h1>', '--json', '--wait', '3'], { env });
    check(`a page with no video exits 3 after --wait: ${result(r)?.error?.slice(0, 40) ?? `${r.code} ${r.out} ${r.err}`}…`, () => assert.ok(r.code === 3 && result(r).ok === false));
    r = await cli(['get', 'http://127.0.0.1:9/', '--json'], { env });
    check(`a page that does not open exits 4: ${result(r)?.error}`, () => assert.ok(r.code === 4 && result(r).ok === false));
    r = await cli(['get', site.url, '--json', '--video', hls.url, '--quality', '4320p'], { env });
    check(`a quality the video does not have exits 1: ${result(r)?.error}`, () => assert.ok(r.code === 1 && result(r).ok === false));

    // Interrupted mid-download (a plain file at 64 KB/s): the partial file goes, nothing is left paused.
    const partDir = path.join(tmp, 'part');
    r = await cli(['get', slow.url, '--json', '--dir', partDir], {
      env,
      killAfter: (proc) => {
        // The file is reserved (empty) when the download starts; 22 s at this rate.
        const t = setInterval(() => {
          if (!fs.existsSync(partDir) || !fs.readdirSync(partDir).length) return;
          clearInterval(t);
          setTimeout(() => proc.kill('SIGTERM'), 2000);
        }, 100);
        proc.on('exit', () => clearInterval(t));
      },
    });
    check(`SIGTERM mid-download exits 130 and deletes the partial file (${result(r)?.error ?? `${r.code} ${r.out} ${r.err} ${fs.readdirSync(partDir)}`})`, () =>
      assert.ok(r.code === 130 && result(r).ok === false && fs.readdirSync(partDir).length === 0 && !fs.existsSync(path.join(env.DOWNLOADER_PROFILE, 'unfinished-agent.json')))
    );

    const history = JSON.parse(fs.readFileSync(path.join(env.DOWNLOADER_PROFILE, 'downloads.json'), 'utf8'));
    check(`the command line's downloads are in History as the agent's (${history.map((e) => `${e.name} by ${e.by}${e.thumb ? ', thumbnail' : ''}`).join('; ')})`, () =>
      assert.ok(history.length === 2 && history.every((e) => e.by === 'agent' && e.thumb && e.duration_s))
    );

    // --- download_video with page_url: one call, for agents (and the MCP Inspector's one-shot calls) ---
    const agent = await connect();
    try {
      const tools = (await agent.client.listTools()).tools;
      const size = JSON.stringify(tools).length;
      check(`the 13 tools' definitions take ${size} characters; every wait says "at most"`, () =>
        assert.ok(tools.length === 13 && size < 9000 && tools.filter((t) => t.inputSchema.properties?.wait_seconds).every((t) => /at most/.test(t.inputSchema.properties.wait_seconds.description)))
      );
      const started = Date.now();
      const d = await agent.once('download_video', { page_url: site.url, wait_seconds: 30 });
      check(`download_video with page_url alone downloads the main video in one call (${d.data.state}, ${d.data.name}, ${((Date.now() - started) / 1000).toFixed(1)} s)`, () =>
        assert.ok(!d.isError && d.data.state === 'done' && fs.existsSync(d.data.file))
      );
      const none = await agent.once('download_video', {});
      check(`download_video with neither says what to give: "${none.data}"`, () => assert.ok(none.isError && /video_id/.test(none.data)));
    } finally {
      await agent.client.close();
    }

    // --- No screen: a client that passes only a few environment variables (the
    // MCP SDK's default, like the MCP Inspector) gives no DISPLAY on Linux ---
    if (process.platform === 'linux') {
      const bare = await connect({ DISPLAY: undefined, WAYLAND_DISPLAY: undefined, XAUTHORITY: undefined });
      try {
        const d = await bare.once('download_video', { page_url: site.url, wait_seconds: 30 });
        const shot = await bare.once('screenshot', {});
        check(`with no DISPLAY or WAYLAND_DISPLAY the agent starts (headless), downloads (${d.data.state}) and takes a screenshot (${shot.data.data ? Buffer.from(shot.data.data, 'base64').length : 0} bytes)`, () =>
          assert.ok(d.data.state === 'done' && shot.data.type === 'image' && Buffer.from(shot.data.data, 'base64').length > 5000)
        );
      } finally {
        await bare.client.close();
      }
    }

    // --- The Settings card ---
    const winTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-agentcard-'));
    const app = await launch({ DOWNLOADER_DIR: path.join(winTmp, 'downloads'), DOWNLOADER_PROFILE: path.join(winTmp, 'profile') });
    try {
      fs.mkdirSync(shots, { recursive: true });
      await app.ui.evaluate((u) => window.api.navigate(u), site.url);
      await app.ui.click('#open-settings');
      await app.ui.waitForFunction(() => document.querySelector('#agent-pick').options.length > 0);
      await app.ui.evaluate(() => document.querySelector('#card-agent').scrollIntoView());
      const shown = () => app.ui.evaluate(() => ({ how: document.querySelector('#agent-how').textContent, line: document.querySelector('#agent-line').textContent }));
      const first = await shown();
      check(`the card shows Claude Code's line with this app's real command${CARD_COMMAND === COMMAND ? '' : ' (the AppImage\'s launcher)'}: ${first.line}`, () =>
        assert.equal(first.line, `claude mcp add --scope user downloader -- ${quote(CARD_COMMAND)} --mcp`)
      );
      const copied = await app.ui.evaluate(() => window.api.copyText(document.querySelector('#agent-line').textContent));
      await app.ui.click('#agent-copy');
      const label = await app.ui.textContent('#agent-copy');
      check('Copy puts the line on the clipboard and says Copied', () => assert.ok(copied === first.line && label === 'Copied'));
      await app.ui.emulateMedia({ colorScheme: null }); // Playwright's own light scheme off: the app's theme shows
      for (const theme of ['light', 'dark']) {
        await app.ui.click(`#theme [data-theme="${theme}"]`);
        await app.ui.waitForFunction((t) => matchMedia(`(prefers-color-scheme: ${t})`).matches, theme);
        await app.ui.evaluate(() => document.querySelector('#card-agent').scrollIntoView());
        await windowShot(app, site.url, path.join(shots, `card-${theme}.png`));
      }
      await app.ui.selectOption('#agent-pick', 'codex');
      const codex = await shown();
      await app.ui.selectOption('#agent-pick', 'cursor');
      const cursor = await shown();
      check(`picking an agent shows its line (Codex: ${codex.line}; Cursor: JSON for ~/.cursor/mcp.json)`, () => {
        assert.equal(codex.line, `codex mcp add downloader -- ${quote(CARD_COMMAND)} --mcp`);
        assert.ok(/ChatGPT desktop app/.test(codex.how));
        assert.equal(cursor.line, mcpJson(CARD_COMMAND));
      });
      await windowShot(app, site.url, path.join(shots, 'card-cursor-dark.png'));
      await app.ui.evaluate(() => window.api.setSettings({ theme: 'system' }));
    } finally {
      await quit(app);
    }
  } finally {
    site.close?.();
    slow.close?.();
  }
  return results;
}
