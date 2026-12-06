# downloader

Mode: `LAB` — an experiment on a blog subdomain. Shared rules for these experiments load automatically from `~/Projects/damrtnk/CLAUDE.md`.

- Speed over perfection: build the simplest thing that works and skip the polish.
- Plan first, light: `docs/PLAN.md` holds the milestones. When I start working here and it has no task list yet, the first step is `/milestone` for milestone 0, the MVP (research, the stack, the tasks). Then build it in a fresh session with `/finish-milestone`. Every later milestone goes the same way.
- Checking that it works is still required: run it and see it behave before calling anything done.
- Commit straight to `main` and push.
- Write what we learn to `NOTES.md` as we go.
- When something here turns out reusable, propose a recipe for `~/.claude/system/cookbook/`. Add it only after my OK.

## How to run

- Install: `npm install` (Node 24).
- Window app, for people: `npm start`.
- MCP server, for agents: `bin/downloader-mcp` (stdin/stdout; the window stays hidden, add `--show` to watch). Add it to Claude Code: `claude mcp add downloader -- <repo>/bin/downloader-mcp`.
- Tests: `npm test` runs the agent path over MCP, the login, the safety checks and the window, against a local test site (it briefly opens windows). Screenshots go to `.proof/`.
- Real pages (needs the internet): `node test/real.mjs --list` runs `test/real-sites.json` and prints a table (`--best` for the best quality); `node test/real.mjs <page-url> ...` tries any pages.
- Env: `DOWNLOADER_DIR` (download folder, default ~/Downloads), `DOWNLOADER_PROFILE` (browser profile folder), `DOWNLOADER_DEBUG=1` (log every response to stderr).
- Code map: `src/core.js` finds videos and downloads them; `src/hls.js` and `src/dash.js` read stream manifests; `src/segments.js` downloads segmented streams; `src/mcp.js` holds the MCP tools; `src/main.js` holds the window and the entry point.
- Deploy: none yet. No installers, no download page.
