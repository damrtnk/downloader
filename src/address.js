// The window's address bar takes an address or search words. This decides which
// one was typed and returns the URL to open.

export const SEARCH_URL = 'https://duckduckgo.com/?q=';

const search = (text) => SEARCH_URL + encodeURIComponent(text).replaceAll('%20', '+');

export function addressOrSearch(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;
  // A scheme (https:, file:, about:, ...) means an address, typed in full.
  // "localhost:8642" is a host and port, not a scheme.
  const scheme = /^([a-z][a-z0-9+.-]*):(?!\d)/i.exec(text);
  if (scheme && (/^(https?|file|about|data)$/i.test(scheme[1]) || !/\s/.test(text))) return text;
  if (/\s/.test(text)) return search(text);
  const hostPort = text.split(/[/?#]/)[0];
  const host = hostPort.replace(/:\d+$/, '').toLowerCase();
  // This computer and IP addresses: plain http, like a browser does for them.
  if (host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^\[[0-9a-f:.]+\]$/.test(host)) return `http://${text}`;
  // A name with a dot and a top-level domain made of letters (example.org, prehraj.to).
  if (/^([\p{L}\p{N}-]+\.)+(\p{L}{2,}|xn--[a-z0-9-]+)$/u.test(host)) return `https://${text}`;
  return search(text);
}
