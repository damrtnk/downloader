// Pop-up and pop-under ads (2.26): which new tabs or windows a page may open.
//
// Where the ad blocker is on for a site (adblock.js, the shield), a page opens a
// new tab only when the person clearly asked for it:
//   - no click or key press in the page in the last 5 s: blocked;
//   - an ad address (the lists' pop-up rules, src/adblock/popups.txt, or our ad
//     host list, ads.js): blocked;
//   - the click was on a link that goes there (its address, or the same site),
//     or on a form button whose form goes there: allowed;
//   - the page's own site: allowed;
//   - anything else (a click anywhere that opens another site, the usual
//     pop-under trick): blocked.
// One click opens at most one tab. With the shield off, or pop-ups allowed for
// the site ("Always allow on this site"), every http(s) one opens.
//
// What was clicked: a small script in every frame of the page (also cross-site
// iframes) notes the last pointer or key event's target, in an isolated world
// of its own that the page can neither see nor change. It is put there through
// the page's DevTools protocol (cdp.js) and read back only when the page tries
// to open something. The Page domain is enabled (without it the script never
// reaches a new document); the Runtime domain is not, so a page can't tell
// (Runtime.enable is a known way sites spot automation).

import fs from 'node:fs';
import { FiltersEngine, Request } from '@ghostery/adblocker-electron';
import { cdp } from './cdp.js';
import { isAdUrl } from './ads.js';

const WORLD = 'downloader-clicks';
const RECENT = 5000; // ms a click or key press allows a new tab, like Chromium's user activation

// Runs in each frame's isolated world. Capture listeners on window run before
// the page's own (they are added before any page script).
const RECORDER = `(() => {
  if (globalThis.__clicks) return;
  globalThis.__clicks = 1;
  const note = (e) => {
    if (!e.isTrusted) return;
    // The path, not e.target: a link inside a shadow root shows as its host there.
    const path = e.composedPath().filter((n) => n instanceof Element);
    const link = path.find((n) => n.matches('a[href], area[href]'));
    const submit = path.find((n) => n.matches('button, input[type=submit], input[type=image]'));
    const form = submit && submit.form && (submit.type === 'submit' || submit.type === 'image') ? (submit.formAction || submit.form.action) : null;
    globalThis.__lastInput = { t: Date.now(), type: e.type, button: e.button ?? null, href: link ? (typeof link.href === 'string' ? link.href : new URL(link.href.baseVal, document.baseURI).href) : null, form, frame: location.href };
  };
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'auxclick', 'keydown']) addEventListener(type, note, true);
})();`;

// The ids of a session's frames: its top frame and the iframes it runs itself.
async function framesOf(send) {
  const frames = [];
  const walk = (node) => {
    frames.push(node.frame.id);
    for (const c of node.childFrames || []) walk(c);
  };
  walk((await send('Page.getFrameTree', {})).frameTree);
  return frames.slice(0, 40);
}

// Runs an expression in our world of a frame.
async function inWorld(send, frameId, expression) {
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: WORLD });
  return (await send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true })).result?.value;
}

// Puts the recorder into a page and every iframe it gets: into each new
// document, and once into the documents already there (a page that has never
// loaded answers only once its first navigation starts, so the first document
// may already exist by then). Nothing is awaited.
export function watchClicks(wc) {
  let s;
  try {
    s = cdp(wc);
  } catch {
    return; // its DevTools are open: the clicks aren't known, see lastClick
  }
  const install = (sessionId) => {
    const send = (method, params) => wc.debugger.sendCommand(method, params, sessionId);
    send('Page.enable', {}).catch(() => {}); // or the script below runs in no new document
    send('Page.addScriptToEvaluateOnNewDocument', { source: RECORDER, worldName: WORLD })
      .then(() => framesOf(send))
      .then((frames) => Promise.all(frames.map((id) => inWorld(send, id, RECORDER).catch(() => {}))))
      .catch((e) => process.env.DOWNLOADER_DEBUG && console.error('[popup] no recorder:', e.message));
  };
  install(undefined);
  s.onSession.add(install);
}

// The newest click or key press noted in any frame of the page, or null.
export async function lastClick(wc) {
  let s;
  try {
    s = cdp(wc);
  } catch {
    return null;
  }
  const read = async (sessionId) => {
    const send = (method, params) => wc.debugger.sendCommand(method, params, sessionId);
    const found = [];
    for (const id of await framesOf(send)) {
      const v = await inWorld(send, id, 'globalThis.__lastInput').catch(() => null);
      if (v) found.push(v);
    }
    return found;
  };
  const all = await Promise.all([undefined, ...s.sessions.values()].map((id) => read(id).catch(() => [])));
  return all.flat().sort((a, b) => b.t - a.t)[0] ?? null;
}

// The lists' pop-up rules, read on the first pop-up (about 30 ms).
let rules = null;
function popupRules() {
  rules ??= FiltersEngine.parse(fs.readFileSync(new URL('./adblock/popups.txt', import.meta.url), 'utf8'), { loadCosmeticFilters: false, loadNetworkFilters: true });
  return rules;
}

// Is this the address of an ad, opened by a page at pageUrl?
export function isAdPopup(url, pageUrl) {
  if (isAdUrl(url)) return true;
  try {
    return popupRules().match(Request.fromRawDetails({ url, sourceUrl: pageUrl || '', type: 'sub_frame' })).match;
  } catch {
    return false;
  }
}

// "news.example.co.uk" -> "example.co.uk"; "" for no web address.
export function domainOf(url) {
  try {
    return Request.fromRawDetails({ url }).domain || new URL(url).hostname;
  } catch {
    return '';
  }
}

// The decision. url: what the page tries to open; pageUrl: the tab's page;
// shield: the ad blocker is on for the page's site; allowed: pop-ups are
// allowed there; click: lastClick's answer (null: none noted); input: the time
// of the last mouse or key input the app saw in the page (0: none), for a
// click the recorder missed; used: the time of the click that already opened
// a tab; ad: isAdPopup(url, pageUrl).
// Returns { allow, reason, at } (at: the click's time, to mark it used).
export function judgePopup({ url, pageUrl, shield, allowed, click, input = 0, used = 0, ad = false, now = Date.now() }) {
  if (!/^https?:\/\//i.test(url)) return { allow: false, reason: 'not a web page' };
  if (!shield) return { allow: true, reason: 'ad blocker off' };
  if (allowed) return { allow: true, reason: 'pop-ups allowed on this site' };
  const fresh = (t) => t && now - t < RECENT && t > used;
  const c = click && fresh(click.t) ? click : null;
  const at = c ? c.t : fresh(input) ? input : 0;
  if (!at) return { allow: false, reason: used && click && now - click.t < RECENT ? 'second pop-up from one click' : 'no click' };
  if (ad) return { allow: false, reason: 'ad address', at };
  const domain = domainOf(url);
  if (c?.href && (c.href === url || domainOf(c.href) === domain)) return { allow: true, reason: 'link', at };
  if (c?.form && domainOf(c.form) === domain) return { allow: true, reason: 'form', at };
  if (domain && domain === domainOf(pageUrl)) return { allow: true, reason: 'same site', at };
  return { allow: false, reason: c?.href ? 'link goes elsewhere' : 'click not on a link there', at };
}
