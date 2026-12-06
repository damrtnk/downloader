// One DevTools protocol (CDP) connection per page, shared by the clicks
// (click.js) and the reader of the page's own data (bodies.js). It attaches to
// the page and, automatically, to every iframe that runs in its own process
// (site isolation puts a cross-site iframe there); an iframe's target id is its
// frame id.
//
// Trap: a command to a page that has never loaded anything waits until its
// first navigation starts, so nothing here may be awaited before that.

const state = new WeakMap(); // webContents -> { sessions, urls, onSession, ready }

// Throws when the page can't be debugged (e.g. its DevTools are open).
export function cdp(wc) {
  let s = state.get(wc);
  if (s && wc.debugger.isAttached()) return s;
  // sessions: iframe target id -> session id; urls: session id -> url;
  // onSession: called with each new iframe session id.
  s = { sessions: new Map(), urls: new Map(), onSession: new Set(), ready: null };
  state.set(wc, s);
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  const autoAttach = (sessionId) =>
    wc.debugger.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
  wc.debugger.on('message', (_e, method, params) => {
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
      s.sessions.set(params.targetInfo.targetId, params.sessionId);
      s.urls.set(params.sessionId, params.targetInfo.url);
      autoAttach(params.sessionId); // iframes inside that iframe
      for (const fn of s.onSession) fn(params.sessionId);
    } else if (method === 'Target.detachedFromTarget') {
      for (const [id, sid] of s.sessions) if (sid === params.sessionId) s.sessions.delete(id);
      s.urls.delete(params.sessionId);
    }
  });
  wc.debugger.on('detach', () => state.delete(wc));
  s.ready = autoAttach(undefined);
  return s;
}
