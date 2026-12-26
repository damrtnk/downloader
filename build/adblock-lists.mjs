// Refreshes the ad blocker's filter lists: `npm run lists`.
// Fetches the lists uBlock Origin uses for ads (EasyList, Peter Lowe's list and
// uBlock Origin's filters) from their own authors, and uBlock Origin's resources
// (stand-in scripts for blocked ad scripts) as Ghostery packs them for its
// engine, builds the engine and writes it to src/adblock/engine.bin. The app
// only reads that file: it never fetches a list itself. Run it before a release
// and commit the file.
//
// Not Ghostery's copies of the lists (its `adsLists`): they stopped being
// updated on 2026-08-14 without any error. So a list whose own date is more than
// MAX_AGE days old stops this script.
//
// The same lists' pop-up rules ($popup) go to src/adblock/popups.txt (2.26):
// Ghostery's engine drops them (it has no pop-up type), so they are written as
// $subdocument rules, which the app asks with the type sub_frame for the
// address a page tries to open (src/popups.js). Only rules whose other options
// the engine understands the same way are kept (third-party, domain=, from=,
// badfilter, important, match-case); rules that rewrite or redirect are left out.
import fs from 'node:fs';
import path from 'node:path';
// From the Electron package, so the engine's format matches the one the app reads.
import { ElectronBlocker as FiltersEngine } from '@ghostery/adblocker-electron';

const UBLOCK = 'https://ublockorigin.github.io/uAssets/filters';
const YEAR = new Date().getFullYear();
const adsLists = [
  'https://easylist.to/easylist/easylist.txt',
  'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=1&mimetype=plaintext',
  // The main file, the ones it includes by year, and the rest.
  ...['badware', ...Array.from({ length: YEAR - 2019 }, (_, i) => `filters-${2020 + i}`), 'filters', 'quick-fixes', 'resource-abuse', 'unbreak'].map((n) => `${UBLOCK}/${n}.txt`),
];
const MAX_AGE = 30; // days

const dir = path.resolve(import.meta.dirname, '..', 'src', 'adblock');
const out = path.join(dir, 'engine.bin');
// Keeps each list's text for the pop-up rules.
const texts = new Map();
const keep = (url, init) =>
  fetch(url, init).then((r) => {
    // A year's file may not exist yet in its first days.
    if (r.status === 404 && String(url).endsWith(`/filters-${YEAR}.txt`)) return new Response('! none yet');
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    if (!adsLists.includes(String(url))) return r;
    const clone = r.clone();
    return clone.text().then((t) => (texts.set(String(url), t), r));
  });
const engine = await FiltersEngine.fromLists(keep, adsLists, { loadCosmeticFilters: true, loadNetworkFilters: true });
const dated = [...texts].map(([url, t]) => [url, Date.parse(t.slice(0, 2000).match(/^! ?Last modified: (.+)$/m)?.[1] ?? '')]).filter(([, d]) => d);
for (const [url, t] of texts) if (/^\s*</.test(t)) throw new Error(`${url}: a web page, not a list`);
for (const main of ['easylist.txt', '/filters.txt']) if (!dated.some(([url]) => url.endsWith(main))) throw new Error(`${main}: no date in the list`);
for (const [url, d] of dated) {
  const days = Math.floor((Date.now() - d) / 864e5);
  console.log(`${String(days).padStart(4)} days old  ${url}`);
  if (/(easylist|\/filters|quick-fixes)\.txt$/.test(url) && days > MAX_AGE) throw new Error(`${url} was last changed ${days} days ago: has its source moved?`);
}
const bytes = engine.serialize();
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(out, bytes);
const filters = engine.getFilters();
console.log(`${adsLists.length} lists: ${filters.networkFilters.length} network filters, ${filters.cosmeticFilters.length} cosmetic filters`);
console.log(`src/adblock/engine.bin  ${(bytes.length / 1048576).toFixed(1)} MB  (${new Date().toISOString().slice(0, 10)})`);

// --- Pop-up rules ---
const TYPES = new Set(['script', 'image', 'stylesheet', 'css', 'object', 'xmlhttprequest', 'xhr', 'subdocument', 'frame', 'ping', 'websocket', 'document', 'doc', 'font', 'media', 'other', 'popup', 'all', 'fetch', 'beacon']);
const KEEP = /^(~?third-party|~?3p|~?first-party|~?1p|domain=.+|from=.+|badfilter|important|match-case)$/;
function popupRule(line) {
  line = line.trim();
  if (!line || line.startsWith('!') || line.startsWith('[') || /#[@?$%]*#/.test(line)) return null;
  const at = line.lastIndexOf('$');
  if (at <= 0) return null;
  const opts = line.slice(at + 1).split(',');
  if (!opts.some((o) => o === 'popup' || o === 'all')) return null;
  const kept = [];
  for (const o of opts) {
    if (TYPES.has(o)) continue;
    if (!KEEP.test(o)) return null; // ~popup, redirect=, csp=, to=, header=, ...: not a plain pop-up rule
    kept.push(o);
  }
  return `${line.slice(0, at)}$${['subdocument', ...kept].join(',')}`;
}
if (texts.size < adsLists.length - 1) throw new Error(`only ${texts.size} of ${adsLists.length} lists were read`);
const rules = [...new Set([...texts.values()].flatMap((t) => t.split('\n').map(popupRule).filter(Boolean)))];
const popups = FiltersEngine.parse(rules.join('\n'), { loadCosmeticFilters: false, loadNetworkFilters: true });
fs.writeFileSync(
  path.join(dir, 'popups.txt'),
  `! Pop-up rules from ${adsLists.length} lists (EasyList, Peter Lowe's list, uBlock Origin's filters), as $subdocument rules.\n` +
    `! Written by \`npm run lists\` (build/adblock-lists.mjs), ${new Date().toISOString().slice(0, 10)}; read by src/popups.js.\n` +
    rules.join('\n') +
    '\n'
);
console.log(`src/adblock/popups.txt  ${rules.length} pop-up rules (${popups.getFilters().networkFilters.length} the engine reads)`);
