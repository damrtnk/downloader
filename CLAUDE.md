# downloader

Mode: `LAB`. Shared rules load from `~/Projects/damrtnk/CLAUDE.md`. The repo is public: nothing private in any file.

- The simplest thing that works, no polish; still run it before calling it done.
- Where we are: [docs/PLAN.md](docs/PLAN.md). Later, not now: `docs/IDEAS.md`. Finished work: `docs/archive/`.
- What we learned: [NOTES.md](NOTES.md) lists the subjects; read the one you are about to change, write what you learn there at once. Something another project could use goes to the cookbook.
- Where things are in the code: [docs/code-map.md](docs/code-map.md). How each part works (agents, command line, settings, history, ad lists, env): [docs/how-it-works.md](docs/how-it-works.md).
- Every test, also those that need the internet: [docs/testing.md](docs/testing.md). Building installers and releasing: [docs/releasing.md](docs/releasing.md).

## How to run

| What | Command |
|---|---|
| Set up | `npm install` (Node 24) |
| The window | `npm start` |
| For agents, over MCP | `bin/downloader-mcp` (`--show` to watch) |
| Command line | `bin/downloader get <page-url>`, `bin/downloader list <page-url>` |
| Tests | `npm test`; a built app: `npm run test:dist` |
| Installers | `npm run dist` |
| Ad lists, before a release | `npm run lists` |
