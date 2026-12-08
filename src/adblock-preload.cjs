// The ad blocker's page scripts (scriptlets, e.g. "set-constant" or
// "json-prune" from uBlock Origin's lists), run in each page once, before the
// page's own scripts, as browser ad blockers do (2.27). adblock.js registers
// this file for the browser session's pages and answers the question below:
// the scriptlets for this page, or none where blocking is off.
//
// A preload runs when the page's document is created, before its first
// script; the question is synchronous and webFrame.executeJavaScript runs the
// code in the page's own world at once, so the scriptlets are in place before
// the page's first inline script.
//
// Each scriptlet comes with its helpers (safeSelf, proxyApplyFn, ...) as
// function declarations, and some helpers keep state on themselves (the
// proxies they made). Run as plain global scripts, the second scriptlet's
// helpers would replace the first one's, and two json-prune scriptlets then
// call each other's Function.prototype.toString wrapper in a loop: YouTube
// never started (found while building 2.27). Inside a block, each scriptlet
// keeps its own helpers, and the try around it catches its errors, as
// Ghostery's own content script does (autoRemoveScript); one that throws stops
// only itself and never reaches the app.
const { ipcRenderer, webFrame } = require('electron');

if (/^https?:$/.test(location.protocol)) {
  let scripts = [];
  try {
    scripts = ipcRenderer.sendSync('downloader/adblock/scriptlets', location.href) || [];
  } catch {
    // No answer: the page runs without them.
  }
  for (const code of scripts) webFrame.executeJavaScript(`try{${code}\n}catch(e){}`).catch(() => {});
}
