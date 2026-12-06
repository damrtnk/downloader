// Videos from ad networks are never listed. The bundled list (adlist/) names
// ad-serving hosts; a URL is an ad when its host, or one of its parent
// domains, is on it. A line in extra.txt may add a path start: then only
// addresses under that path match.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const hosts = new Set();
const paths = new Map(); // host -> [path start]

function load(name) {
  const text = fs.readFileSync(fileURLToPath(new URL(`./adlist/${name}`, import.meta.url)), 'utf8');
  for (const raw of text.split('\n')) {
    const line = raw.trim().toLowerCase();
    if (!line || line.startsWith('#')) continue;
    const slash = line.indexOf('/');
    if (slash < 0) hosts.add(line);
    else {
      const host = line.slice(0, slash);
      paths.set(host, [...(paths.get(host) ?? []), line.slice(slash)]);
    }
  }
}
load('adservers.txt');
load('extra.txt');

// The host and its parent domains: a.b.example.com, b.example.com, example.com.
function* domainsOf(host) {
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i++) yield labels.slice(i).join('.');
}

export function isAdUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  const path = u.pathname.toLowerCase();
  for (const d of domainsOf(u.hostname.toLowerCase())) {
    if (hosts.has(d)) return true;
    if (paths.get(d)?.some((p) => path.startsWith(p))) return true;
  }
  return false;
}

export const adListSize = () => hosts.size + [...paths.values()].reduce((s, p) => s + p.length, 0);
