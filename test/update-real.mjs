// The check for a new version against the real GitHub (needs the internet;
// not in npm test, which uses a stand-in release server): starts the window on
// a throwaway profile with DOWNLOADER_DEBUG=1 and prints the "[update]" line
// and whether the note shows.
//
//   node test/update-real.mjs            the app from the source
//   DOWNLOADER_APP=<app> node test/update-real.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch } from './gui.test.mjs';
import { quit } from './nav.test.mjs';
import { BUILT_APP } from './fixtures.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-update-real-'));
// DOWNLOADER_UPDATE_URL empty: the real address (launch() points it at a closed port otherwise).
const win = await launch({ DOWNLOADER_UPDATE_URL: '', DOWNLOADER_DEBUG: '1', DOWNLOADER_PROFILE: path.join(tmp, 'profile'), DOWNLOADER_DIR: path.join(tmp, 'downloads') }, [], { log: true });
let line;
try {
  await win.ui.waitForSelector('#url');
  for (let i = 0; i < 75 && !(line = win.log.find((l) => l.startsWith('[update]'))); i++) await sleep(200);
  await sleep(500);
  const st = await win.ui.evaluate(() => window.api.state());
  const note = await win.ui.evaluate(() => (document.querySelector('#update-note').hidden ? 'nothing shown' : `the note shows "${document.querySelector('#update-note .what').textContent}"`));
  console.log(`${BUILT_APP ?? 'the app from the source'}, v${st.version}:\n  ${line ?? 'no [update] line in 15 s'}\n  ${note}`);
} finally {
  await quit(win);
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(line ? 0 : 1);
