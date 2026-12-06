// A click on a page, like a person's mouse (trusted events), through the
// DevTools protocol (CDP) on the page's own debugger.
//
// Why not webContents.sendInputEvent: it always lands in the top page, never
// inside a cross-site iframe (site isolation puts those in their own process),
// and consent dialogs often are one. The CDP's own routing fixes that in a
// shown window, but not in the agent's hidden window: a page rendered
// offscreen has no hit-testing across frames, so every click lands in the top
// page there too. So the app finds the frame under the point itself and sends
// the click to that frame's own CDP session, in that frame's coordinates.
// Same path in both modes, so the hidden window acts like a shown one.

import { cdp } from './cdp.js';

async function attach(wc) {
  const s = cdp(wc);
  await s.ready;
  return s;
}

// The frame (CDP session) under a point and the point in its coordinates. An
// iframe whose page runs in its own process has its own session (its target id
// is its frame id); any other iframe is handled by its parent's process.
async function frameAt(wc, s, x, y) {
  let sessionId; // undefined: the top page
  for (let depth = 0; depth < 8; depth++) {
    const send = (method, params) => wc.debugger.sendCommand(method, params, sessionId);
    let hit;
    try {
      hit = await send('DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: true });
    } catch {
      break; // nothing there (outside the page) or the frame went away
    }
    const { node } = await send('DOM.describeNode', { backendNodeId: hit.backendNodeId });
    const child = node.frameId && s.sessions.get(node.frameId);
    if (!/^i?frame$/i.test(node.nodeName) || !child) break;
    const { model } = await send('DOM.getBoxModel', { backendNodeId: hit.backendNodeId });
    x -= model.content[0];
    y -= model.content[1];
    sessionId = child;
  }
  return { sessionId, x, y };
}

export async function click(wc, x, y) {
  const s = await attach(wc);
  const at = await frameAt(wc, s, x, y);
  const send = (type, extra = {}) =>
    wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', ...extra }, at.sessionId);
  await send('mouseMoved', { button: 'none' });
  await send('mousePressed', { clickCount: 1, buttons: 1 });
  await send('mouseReleased', { clickCount: 1, buttons: 0 });
  if (process.env.DOWNLOADER_DEBUG) console.error(`[click] ${x},${y} -> ${at.sessionId ? `iframe ${s.urls.get(at.sessionId)?.slice(0, 100)}` : 'page'} at ${Math.round(at.x)},${Math.round(at.y)}`);
  return at;
}
