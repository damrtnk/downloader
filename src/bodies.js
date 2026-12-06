// Reads the text a page gets (its HTML, the JSON its scripts ask for), because
// some sites name their streams only there (see embedded.js). Electron's
// webRequest gives no bodies, so this uses the page's DevTools protocol: what
// the page really got, also answers to POST requests (GraphQL), with no second
// request.
//   - Documents (the page's HTML, an iframe's): held for a moment as they
//     arrive (Fetch domain), read, and let through unchanged. This also works
//     for a tab's very first page, which the Network domain misses (it only
//     starts once the page has a renderer, see cdp.js).
//   - Script requests (XHR, fetch): read once loaded (Network.getResponseBody).
// Bounded: only documents and script requests, never scripts or media; only
// text types (HTML, JSON, JavaScript-typed JSON answers, plain text); at most
// MAX_BODY; only bodies holding a marker are passed on.

import { cdp } from './cdp.js';
import { MARKERS } from './embedded.js';

const MAX_BODY = 8 * 1048576;
const TEXT = /html|json|javascript|text\/plain/i;
const SCRIPT_TYPES = new Set(['XHR', 'Fetch']);

// wc: the page. hooks: generation(isDocument) (the page's current generation;
// null for a script request while a new page is on its way), body({ url,
// text, gen }) for a body with a marker.
export function watchBodies(wc, { generation, body }) {
  let s;
  try {
    s = cdp(wc);
  } catch (e) {
    console.error('[bodies] no access to the page:', e.message);
    return;
  }
  const send = (method, params, sessionId) => wc.debugger.sendCommand(method, params, sessionId);
  const enable = (sessionId) => {
    send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Response' }] }, sessionId).catch(() => {});
    send('Network.enable', { maxResourceBufferSize: MAX_BODY, maxTotalBufferSize: 4 * MAX_BODY }, sessionId).catch(() => {});
  };
  enable(undefined);
  s.onSession.add(enable);
  const found = (type, url, text, gen) => {
    if (!text || text.length > MAX_BODY || !MARKERS.test(text)) return;
    if (process.env.DOWNLOADER_DEBUG) console.error('[bodies] marker in', type, url.slice(0, 120));
    body({ url, text, gen });
  };
  const pending = new Map(); // session + request id -> { url, gen }
  wc.debugger.on('message', async (_e, method, params, sessionId) => {
    const sid = sessionId || undefined;
    if (method === 'Fetch.requestPaused') {
      // A document on its way to the page: read it if it is text, then always let it through.
      const gen = generation(true);
      let text = null;
      try {
        const h = Object.fromEntries((params.responseHeaders || []).map(({ name, value }) => [name.toLowerCase(), value]));
        const ok = params.responseStatusCode === 200 && TEXT.test(h['content-type'] || '') && !(Number(h['content-length']) > MAX_BODY) && /^https?:/.test(params.request.url);
        if (ok) {
          const b = await send('Fetch.getResponseBody', { requestId: params.requestId }, sid);
          text = b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body;
        }
      } catch {}
      send('Fetch.continueRequest', { requestId: params.requestId }, sid).catch(() => {});
      found('Document', params.request.url, text, gen);
      return;
    }
    const key = `${sid || ''}/${params?.requestId}`;
    if (method === 'Network.responseReceived') {
      const r = params.response;
      if (!SCRIPT_TYPES.has(params.type) || !TEXT.test(r.mimeType || '') || r.status >= 400 || !/^https?:/.test(r.url)) return;
      const gen = generation(false);
      if (gen == null) return;
      pending.set(key, { url: r.url, gen });
      if (pending.size > 500) pending.delete(pending.keys().next().value);
    } else if (method === 'Network.loadingFailed') {
      pending.delete(key);
    } else if (method === 'Network.loadingFinished') {
      const r = pending.get(key);
      if (!r) return;
      pending.delete(key);
      if (params.encodedDataLength > MAX_BODY) return;
      try {
        const b = await send('Network.getResponseBody', { requestId: params.requestId }, sid);
        found('XHR', r.url, b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body, r.gen);
      } catch {}
    }
  });
}
