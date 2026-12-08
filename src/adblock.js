// The ad blocker: Ghostery's (@ghostery/adblocker-electron, MPL-2.0), on by
// default, off per site.
//
// The filter lists come built into the app: adblock/engine.bin is the engine,
// built from EasyList, Peter Lowe's list and uBlock Origin's filters by
// `npm run lists` (build/adblock-lists.mjs). The app only reads that file and
// never fetches a list.
//
// Electron allows one listener per webRequest event and session, and core.js
// already listens to onBeforeSendHeaders, onSendHeaders and onResponseStarted.
// So the blocker's own enableBlockingInSession() is not used: this file
// listens to onBeforeRequest and onHeadersReceived (core.js uses neither) and
// asks the blocker only for pages whose site has blocking on. A blocked request
// never starts, so core.js never sees it; everything else reaches it as before.
//
// Ad boxes are hidden by the blocker's preload script, which runs in each page's
// isolated world (pages cannot reach it) and asks the handlers below for the
// page's hiding rules. The lists' page scripts (scriptlets) run from our own
// preload, adblock-preload.cjs, once per document before the page's own
// scripts (2.27).
//
// A site is a page's host name without "www.". Blocking is on or off for a
// site by its own choice, else by the default in Settings ("Block ads on new
// sites", on unless turned off; settings.js). The sites' own choices are kept
// in adblock.json in the profile folder (the window's and the agent's profiles
// each have their own): { off: [...], on: [...], popups: [...] }. popups: the
// sites where pop-ups are always allowed ("Always allow on this site", 2.26;
// popups.js decides the rest).

import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ipcMain, webContents } from 'electron';
import { ElectronBlocker, Request } from '@ghostery/adblocker-electron';

const ENGINE = new URL('./adblock/engine.bin', import.meta.url);
const PRELOAD = createRequire(import.meta.url).resolve('@ghostery/adblocker-electron-preload');
const SCRIPTLETS = fileURLToPath(new URL('./adblock-preload.cjs', import.meta.url));

// "https://www.example.com/x" or "example.com" -> "example.com"; null when there is no web site.
export function siteOf(text) {
  if (!text) return null;
  let host;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    if (!/^https?:$/.test(u.protocol)) return null;
    host = u.hostname;
  } catch {
    return null;
  }
  return host.toLowerCase().replace(/^www\./, '') || null;
}

export class AdBlock {
  // defaultOn(): whether sites with no choice of their own block ads.
  constructor(sitesFile, defaultOn = () => true) {
    this.file = sitesFile;
    this.defaultOn = defaultOn;
    this.engine = ElectronBlocker.deserialize(fs.readFileSync(ENGINE));
    // For tests only: more filter lines from a file (e.g. a scriptlet that throws).
    if (process.env.DOWNLOADER_EXTRA_FILTERS) this.engine.updateFromDiff({ added: fs.readFileSync(process.env.DOWNLOADER_EXTRA_FILTERS, 'utf8').split('\n').filter((l) => l.trim()) });
    this.off = new Set();
    this.on = new Set();
    this.popups = new Set();
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const s of saved.off ?? []) if (siteOf(s)) this.off.add(siteOf(s));
      for (const s of saved.on ?? []) if (siteOf(s)) this.on.add(siteOf(s));
      for (const s of saved.popups ?? []) if (siteOf(s)) this.popups.add(siteOf(s));
    } catch {
      // No file yet: the default everywhere.
    }
  }

  // Is blocking on for the page at this URL? Pages with no web site (a file, a
  // blank page) count as on.
  isOn(url) {
    const site = siteOf(url);
    if (!site || this.on.has(site)) return true;
    return !this.off.has(site) && this.defaultOn();
  }

  set(site, on) {
    site = siteOf(site);
    if (!site) throw new Error('not a web site');
    (on ? this.on : this.off).add(site);
    (on ? this.off : this.on).delete(site);
    this.save();
    return site;
  }

  // Pop-ups on a site: always allowed, or decided by popups.js (the default).
  popupsAllowed(url) {
    return this.popups.has(siteOf(url));
  }

  allowPopups(site) {
    site = siteOf(site);
    if (!site) throw new Error('not a web site');
    this.popups.add(site);
    this.save();
    return site;
  }

  save() {
    const data = { off: [...this.off].sort(), on: [...this.on].sort() };
    if (this.popups.size) data.popups = [...this.popups].sort();
    fs.writeFileSync(this.file, JSON.stringify(data, null, 2));
  }

  // The top page of the tab or window a request comes from. Requests with no
  // page (the app's own, through session.fetch; service workers) are left alone.
  pageUrl(webContentsId) {
    if (webContentsId == null) return null;
    const wc = webContents.fromId(webContentsId);
    return wc && !wc.isDestroyed() ? wc.getURL() : null;
  }

  attach(ses) {
    const engine = this.engine;
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
      const page = this.pageUrl(d.webContentsId);
      if (page === null || !this.isOn(page)) return cb({});
      engine.onBeforeRequest(d, (r) => {
        if (process.env.DOWNLOADER_DEBUG && (r.cancel || r.redirectURL)) console.error('[adblock]', r.cancel ? 'blocked' : 'replaced', d.resourceType, d.url.slice(0, 160));
        cb(r);
      });
    });
    // Filters may add a Content-Security-Policy to a page.
    ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => {
      const page = d.resourceType === 'mainFrame' ? d.url : this.pageUrl(d.webContentsId);
      if (page === null || !this.isOn(page)) return cb({});
      engine.onHeadersReceived(d, cb);
    });
    // Hiding the ad boxes: only for this session's pages, and only where blocking is on.
    const ours = (e) => e.sender.session === ses && this.isOn(e.sender.getURL());
    ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD });
    // The blocker's own handler would also run the page's scriptlets, through
    // webContents.executeJavaScript: that waits until the page has stopped
    // loading (one did-stop-loading listener per scriptlet), so they patched a
    // player that was already starting, and their errors went unhandled (2.27).
    // Here it only adds the CSS; the scriptlets run from SCRIPTLETS instead.
    const cssOnly = (e) => ({ frameId: e.frameId, processId: e.processId, sender: { insertCSS: (css, o) => e.sender.insertCSS(css, o).catch(() => {}), executeJavaScript: () => {} } });
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (e, url, msg) => (ours(e) ? engine.onInjectCosmeticFilters(cssOnly(e), url, msg) : undefined));
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', (e) => ours(e) && engine.config.enableMutationObserver);
    // The scriptlets: asked once per document by SCRIPTLETS before the page's
    // first script; the answer must always be set (the page waits for it).
    ses.registerPreloadScript({ type: 'frame', filePath: SCRIPTLETS });
    // (Setting e.returnValue sends the answer, so it is set once.)
    ipcMain.on('downloader/adblock/scriptlets', (e, url) => {
      let scripts = [];
      try {
        if (e.sender.session === ses && this.isOn(e.senderFrame?.parent ? e.sender.getURL() : url)) {
          const { hostname, domain } = Request.fromRawDetails({ url, type: 'main_frame' });
          scripts = engine.getCosmeticsFilters({ url, hostname, domain: domain || '', getBaseRules: false, getExtendedRules: false, getRulesFromDOM: false }).scripts;
        }
      } catch (err) {
        console.error('[adblock] scriptlets:', err.message);
      }
      e.returnValue = scripts;
    });
  }
}
