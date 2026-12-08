// The app's first code (package.json "main"). It runs before Chromium sets up
// its display, which an ES module (main.js) is too late for.
//
// An agent's hidden app needs no screen. Some MCP clients start servers with
// only a few environment variables (the MCP SDK's default: HOME, PATH, USER...;
// the MCP Inspector does), so on Linux there may be no DISPLAY or
// WAYLAND_DISPLAY, and Chromium would quit. Then the app starts itself again
// with --ozone-platform=headless and waits for it (stdin, stdout and stderr
// pass straight through).
const { spawnSync } = require('node:child_process');

const args = process.argv.slice(process.defaultApp ? 2 : 1);
const agent = args.includes('--mcp') || ['get', 'list'].includes(args.find((a) => !a.startsWith('-')));
if (
  agent &&
  !args.includes('--show') &&
  process.platform === 'linux' &&
  !process.env.DISPLAY &&
  !process.env.WAYLAND_DISPLAY &&
  !args.some((a) => a.startsWith('--ozone-platform'))
) {
  const r = spawnSync(process.execPath, [...process.argv.slice(1), '--ozone-platform=headless', '--ozone-override-screen-size=1920,1080'], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

// An AppImage keeps a stable command for agents (launcher.cjs).
require('./launcher.cjs').atStart(require('electron').app.getVersion());

require('./main.js');
