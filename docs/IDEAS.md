# Ideas

Later features and checks, not planned yet.

- `npm run test:dist` flakes (2026-12-08, task 2.28): two runs each failed once on a window download that never finished in an older test (the YouTube stand-in's window download; the settings test's `waitForSelector('#list .dl.ok')`, 60 s); each passed alone against the same AppImage. Logs: `.proof/2.28/test-dist-{1,2}-flaky.log`.
- More places for agents (2.24 research, 2026-12-08): Cline's MCP marketplace (an issue with a 400x400 logo; reviewed on adoption, so better with some stars); the official MCP Registry (one `.mcpb` bundle per system with the app inside, ~140 MB each, a URL with "mcp" in it, `server.json` with `registryType: "mcpb"` and SHA-256, `mcp-publisher login github`; a published version can't be deleted; PulseMCP picks servers up from it once it reopens); mcp.so ($39 form); Smithery (also wants `.mcpb`).
- `npm run test:dist` doesn't rebuild: it tests whatever is in `dist/`. It could warn when `dist/` is older than `src/` (2026-12-08: a stale AppImage made the new sandbox test fail).
- `npm test` flake (2026-12-08, end of milestone 2; also once in 2.28): "page.screenshot: Timeout 30000ms exceeded" after the cards test's trash-button check (and once in the control test); the full rerun passed (`.proof/m2-end/test.log`, `test-2.log`).
- The `test:dist` window-download flake (`#list .dl.ok`) again on 2026-12-09, 1 of 2 runs (`.proof/launcher/test-dist-run1-flake.log`).
- PeerTube (video.blender.org, 2026-12-26): the app offers only the file the player plays, 480p there, with no quality menu, though the site has better ones. The page's own API lists them.
- An interrupted `downloader get` can leave its parts behind (2027-01-01, v0.1.5, the installed AppImage, a 10-minute YouTube video at 360p, SIGTERM after 90 s from `timeout`): it says "the partial file was deleted", but the `.mp4` and the `.parts` folder stayed. The test covers it only on a short stand-in video. Cause not looked for yet; the app should say so only when they are gone.
