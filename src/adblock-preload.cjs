// The ad blocker's page scripts (scriptlets, e.g. "set-constant" or
// "json-prune" from uBlock Origin's lists), run in each page once, before the
// page's own scripts, as browser ad blockers do (2.27). adblock.js registers
// this file for the browser session's pages and answers the question below:
// the scriptlets for this page, or none where blocking is off.
//
// A preload runs when the page's document is created, before its first
// script; the question is synchronous and webFrame.executeJavaScript runs the
// code in the page's own world at once, so the scriptlets are in place before
// the page's first inline script. Each runs on its own: one that throws stops
// only itself, and its error is caught here (it never reaches the app).
const { ipcRenderer, webFrame } = require('electron');

if (/^https?:$/.test(location.protocol)) {
  let scripts = [];
  try {
    scripts = ipcRenderer.sendSync('downloader/adblock/scriptlets', location.href) || [];
  } catch {
    // No answer: the page runs without them.
  }
  for (const code of scripts) webFrame.executeJavaScript(code).catch(() => {});
}
