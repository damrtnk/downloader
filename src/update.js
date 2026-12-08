// A new version: the window asks once at start which release is the latest,
// and the panel shows a note when it is newer than the running one. Settings
// turns it off ("Check for new versions"); the agent (MCP) and the command line
// never ask. Nothing is downloaded or installed: "Download" opens the release page.
//
// How: one request to github.com/<repo>/releases/latest, which answers with a
// redirect to /releases/tag/vX.Y.Z. Its Location names the version, so the
// redirect is not followed and nothing else is fetched. That is GitHub's web
// page, not its API, so it does not count against the API's limit of 60
// requests an hour per address (shared by everyone behind one NAT).
// DOWNLOADER_UPDATE_URL points the check elsewhere (the tests' stand-in server).
//
// The version the person closed the note for is kept in update.json in the
// window's profile folder, and not shown again; a newer one shows again.

import fs from 'node:fs';
import path from 'node:path';

export const LATEST_URL = 'https://github.com/damrtnk/downloader/releases/latest';

const parse = (v) => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null);

// Is version a newer than b ("1.2.3")? Anything that isn't x.y.z is never newer.
export function newer(a, b) {
  const x = parse(a);
  const y = parse(b) ?? [0, 0, 0];
  if (!x) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// The latest release, from where /releases/latest redirects: { version, url },
// url being the release's page. Throws when there is no such answer.
export async function latestRelease(url = process.env.DOWNLOADER_UPDATE_URL || LATEST_URL, { timeout = 10000 } = {}) {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeout), headers: { accept: 'text/html' } });
  res.body?.cancel().catch(() => {});
  if (res.status < 300 || res.status >= 400) throw new Error(`answered ${res.status}`);
  const page = new URL(res.headers.get('location') ?? '', url);
  const m = /\/releases\/tag\/v(\d+\.\d+\.\d+)\/?$/.exec(page.pathname);
  if (!m || !/^https?:$/.test(page.protocol)) throw new Error(`no version in ${page.href}`);
  return { version: m[1], url: page.href };
}

export class Updates {
  // file: update.json in the window's profile; current: the running version.
  constructor(file, current) {
    this.file = file;
    this.current = current;
    this.offer = null; // { version, url } while the note shows
    this.checked = false;
  }

  dismissed() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')).dismissed ?? null;
    } catch {
      return null;
    }
  }

  // Asks once; true when the note should show. Never throws: no answer, offline
  // or an error only writes a line with DOWNLOADER_DEBUG.
  async check(log = () => {}) {
    if (this.checked) return false;
    this.checked = true;
    try {
      const latest = await latestRelease();
      const show = newer(latest.version, this.current) && newer(latest.version, this.dismissed());
      log(`latest v${latest.version} (${latest.url}); running v${this.current}${show ? ': the note shows' : ': nothing to show'}`);
      if (show) this.offer = latest;
      return show;
    } catch (e) {
      log(`no answer: ${e.cause?.code || e.message}`);
      return false;
    }
  }

  // Close: this version is not shown again, also after a restart.
  dismiss() {
    if (!this.offer) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ dismissed: this.offer.version }, null, 2));
    this.offer = null;
  }
}
