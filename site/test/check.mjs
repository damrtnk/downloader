// Checks every page in public/:
//   1. The main link: every landing page links https://github.com/damrtnk/downloader,
//      and nothing is downloaded from the site (no links to installers or
//      release files; downloads happen on GitHub).
//   2. Nothing loads from another site: no script, style, font, image, frame
//      or request that leaves this site. Links (<a href>) may point anywhere.
//   3. Contrast (WCAG AA, at least 4.5:1) of every text color on every
//      background, in light and dark.
//
// How a stylesheet must write its colors, so check 3 can be sure:
//   - Colors are defined only as custom properties in `:root { … }` (light,
//     or the only mode) and in `@media (prefers-color-scheme: dark) { :root
//     { … } }` (dark), as opaque hex colors.
//   - Text colors are named --fg or --fg-*; backgrounds --bg or --bg-*.
//     Every --fg* is checked on every --bg*.
//   - A filled surface (a button) is --fill-<x>, its text --on-<x> (or
//     --on-<x>-<more>); they are checked as pairs, and a rule that paints a
//     --fill-<x> background also sets color: var(--on-<x>…).
//   - `color:` uses only --fg*/--on-* variables; `background:` only --bg* or
//     --fill-*. Every other color variable (lines, art that is not text) is
//     free, but no color is written out anywhere else.
//   - No opacity, filter or blend mode, except in @keyframes.
//   4. One screen: each landing page fits in 1280×800 and 390×844 without
//      scrolling (otherwise it says how far it scrolls). This needs a browser:
//      it uses Playwright and its Chromium from the app's own dev
//      dependencies (../node_modules), and says "skipped" where they aren't
//      installed (Cloudflare's build installs only site/).
//
// Checks 1–3 need no browser and no dependency.
// Run: npm test (from site/). Exits 1 with a list of problems.

import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../public');
const GITHUB = 'https://github.com/damrtnk/downloader';
const SCREENS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];
const AA = 4.5;

const problems = [];
const fail = (where, what) => problems.push(`${where}: ${what}`);
let passed = 0;
const ok = (line) => {
  passed++;
  console.log(`ok   ${line}`);
};

// ---------- files ----------

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else out.push(path);
  }
  return out;
}
const files = (await walk(root)).map((p) => relative(root, p)).sort();
const read = (rel) => readFile(join(root, rel), 'utf8');
const exists = async (rel) => {
  try {
    return (await stat(join(root, rel))).isFile();
  } catch {
    return false;
  }
};

// ---------- small parsers ----------

const stripHtmlComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
const stripCssComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

function blocks(html, tag) {
  return [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, 'gi'))].map((m) => ({
    attrs: m[1],
    body: m[2],
  }));
}

function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([^\s=/>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    out[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
  }
  return out;
}

function tags(html) {
  // Script and style bodies may hold "<"; they are checked on their own.
  const clean = stripHtmlComments(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/>[\s\S]*<\//, '></'))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>');
  return [...clean.matchAll(/<([a-zA-Z][\w-]*)(\s[^>]*)?>/g)].map((m) => ({
    name: m[1].toLowerCase(),
    attrs: attrs(m[2] ?? ''),
  }));
}

// A CSS parser just big enough for hand-written stylesheets: rules with their
// selector, declarations, the @media they sit in and whether they are keyframes.
function parseCss(css, media = '', inKeyframes = false) {
  const rules = [];
  const statements = [];
  let i = 0;
  let prelude = '';
  while (i < css.length) {
    const c = css[i];
    if (c === '"' || c === "'") {
      const end = css.indexOf(c, i + 1);
      prelude += css.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (c === ';') {
      if (prelude.trim()) statements.push(prelude.trim());
      prelude = '';
      i++;
      continue;
    }
    if (c === '{') {
      let depth = 1;
      let j = i + 1;
      while (j < css.length && depth) {
        if (css[j] === '{') depth++;
        else if (css[j] === '}') depth--;
        j++;
      }
      const body = css.slice(i + 1, j - 1);
      const head = prelude.trim();
      prelude = '';
      i = j;
      if (/^@(media|supports|layer|container)\b/i.test(head)) {
        const inner = parseCss(body, `${media} ${head}`.trim(), inKeyframes);
        rules.push(...inner.rules);
        statements.push(...inner.statements);
      } else if (/^@(-webkit-)?keyframes\b/i.test(head)) {
        rules.push(...parseCss(body, media, true).rules);
      } else {
        rules.push({ selector: head, decls: declarations(body), media, inKeyframes });
      }
      continue;
    }
    prelude += c;
    i++;
  }
  return { rules, statements };
}

function declarations(body) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of body) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ';' && !depth) {
      cur.trim() && out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cur.trim() && out.push(cur.trim());
  return out
    .map((d) => {
      const k = d.indexOf(':');
      return k < 0 ? null : { prop: d.slice(0, k).trim().toLowerCase(), value: d.slice(k + 1).trim() };
    })
    .filter(Boolean);
}

// ---------- colors ----------

const NAMED =
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen canvas canvastext linktext visitedtext activetext buttonface buttontext buttonborder field fieldtext highlight highlighttext mark marktext graytext accentcolor accentcolortext'.split(' ');
const NAMED_RE = new RegExp(`(^|[^\\w-])(${NAMED.join('|')})(?![\\w-])`, 'i');
const LITERAL_RE = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const COLOR_PROPS =
  /^(color|background(-color|-image)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|fill|stroke|stop-color|flood-color|lighting-color|box-shadow|text-shadow|text-decoration(-color)?|text-emphasis(-color)?|caret-color|accent-color|column-rule(-color)?|-webkit-text-fill-color|-webkit-text-stroke(-color)?|scrollbar-color|-webkit-tap-highlight-color)$/;

function hexToRgb(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

const varsIn = (value) => [...value.matchAll(/var\(\s*--([\w-]+)/g)].map((m) => m[1]);

// ---------- the pages ----------

const pages = files.filter((f) => f.endsWith('.html'));
const looksPhase = files.some((f) => f.startsWith('looks/'));
// While the looks are being picked, public/index.html only lists them.
const landing = pages.filter((p) => !(looksPhase && p === 'index.html'));
if (!landing.length) fail('public/', 'no landing page found');
if (!looksPhase && !pages.includes('index.html')) fail('public/', 'no index.html');

const isExternal = (url) => /^\s*([a-z][a-z0-9+.-]*:|\/\/)/i.test(url) && !/^\s*data:/i.test(url);
const LOAD_RELS = /\b(stylesheet|icon|apple-touch-icon|mask-icon|preload|modulepreload|prefetch|prerender|preconnect|dns-prefetch|manifest)\b/i;

async function checkLocal(where, fromFile, url) {
  if (isExternal(url)) return fail(where, `loads ${url} from another site`);
  if (/^\s*(data:|#)/i.test(url) || !url.trim()) return;
  const path = url.split(/[?#]/)[0];
  const rel = path.startsWith('/') ? path.slice(1) : join(dirname(fromFile), path);
  const target = rel.endsWith('/') || rel === '' ? join(rel, 'index.html') : rel;
  if (!(await exists(target))) fail(where, `loads ${url}, which is not in public/`);
}

function checkScript(where, js) {
  if (/(https?:)?\/\/[a-z0-9-]+\.[a-z]/i.test(js.replace(/^\s*\/\/.*$/gm, ''))) fail(where, 'a script holds an address of another site');
  if (/\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b|\bimport\s*\(/.test(js))
    fail(where, 'a script makes a network request');
}

// Stylesheets: every rule, with where it came from, and which page uses it.
const sheets = []; // { where, file, css, page, inline }

for (const page of pages) {
  const html = await read(page);
  const all = tags(html);

  // --- 1. the main link, and nothing downloaded from here
  const hrefs = all.flatMap((t) => Object.entries(t.attrs).filter(([k]) => ['href', 'src', 'action', 'data'].includes(k)).map(([, v]) => v));
  const downloads = hrefs.filter((h) => /\/releases\b|\.(appimage|deb|rpm|exe|msi|dmg|pkg|zip|tar\.gz|snap|flatpak)(\?|#|$)/i.test(h));
  for (const link of downloads) fail(page, `links a download (${link}); downloads happen on GitHub`);
  if (landing.includes(page)) {
    const main = all.some((t) => t.name === 'a' && t.attrs.href === GITHUB);
    if (!main) fail(page, `no link to ${GITHUB}`);
    else if (!downloads.length) ok(`${page}: links ${GITHUB}, no downloads from the site`);
  }

  // --- 2. nothing loads from another site
  const before = problems.length;
  for (const t of all) {
    const a = t.attrs;
    const where = `${page} <${t.name}>`;
    if (t.name === 'link' && LOAD_RELS.test(a.rel ?? '') && 'href' in a) await checkLocal(where, page, a.href);
    if (t.name === 'link' && /\bstylesheet\b/i.test(a.rel ?? '') && !isExternal(a.href ?? '')) {
      const rel = a.href.startsWith('/') ? a.href.slice(1) : join(dirname(page), a.href);
      if (await exists(rel)) sheets.push({ where: rel, css: await read(rel), file: rel, page });
    }
    for (const key of ['src', 'poster', 'data', 'background', 'xlink:href']) {
      if (key in a && t.name !== 'a') await checkLocal(where, page, a[key]);
    }
    if (t.name === 'use' && 'href' in a) await checkLocal(where, page, a.href);
    if ('srcset' in a || 'imagesrcset' in a)
      for (const part of (a.srcset ?? a.imagesrcset).split(',')) await checkLocal(where, page, part.trim().split(/\s+/)[0]);
    if ('ping' in a) fail(where, 'a ping attribute sends a request elsewhere');
    if (t.name === 'meta' && /refresh/i.test(a['http-equiv'] ?? '')) fail(where, 'meta refresh');
    if ('style' in a) sheets.push({ where: `${page} style="…"`, css: `x{${a.style}}`, file: page, page, inline: true });
    for (const key of ['fill', 'stroke', 'color', 'stop-color', 'bgcolor']) {
      if (key in a && (LITERAL_RE.test(a[key]) || NAMED_RE.test(a[key]))) fail(where, `${key}="${a[key]}" writes a color outside the palette`);
    }
    if (t.name === 'script' && a.src && extname(a.src) === '.js' && !isExternal(a.src)) {
      const rel = a.src.startsWith('/') ? a.src.slice(1) : join(dirname(page), a.src);
      if (await exists(rel)) checkScript(`${rel}`, await read(rel));
    }
  }
  for (const s of blocks(html, 'script')) checkScript(`${page} <script>`, s.body);
  for (const s of blocks(html, 'style')) sheets.push({ where: `${page} <style>`, css: s.body, file: page, page });
  if (problems.length === before) ok(`${page}: nothing loads from another site`);
}

// Stylesheets on their own: url() and @import stay on this site.
const seen = new Set();
const uniqueSheets = sheets.filter((s) => (s.inline ? true : !seen.has(s.where) && seen.add(s.where)));
for (const s of uniqueSheets) {
  const css = stripCssComments(s.css);
  const before = problems.length;
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) await checkLocal(s.where, s.file, m[2]);
  for (const m of css.matchAll(/@import\s+(?:url\()?\s*['"]?([^'");\s]+)/g)) await checkLocal(s.where, s.file, m[1]);
  if (problems.length === before && !s.inline) ok(`${s.where}: nothing loads from another site`);
}
// SVG files can load things too.
for (const f of files.filter((f) => f.endsWith('.svg'))) {
  const svg = await read(f);
  for (const m of svg.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/g)) await checkLocal(f, f, m[1]);
}

// --- 3. contrast, per page: the page's stylesheets together
for (const page of landing) {
  const mine = sheets.filter((s) => s.page === page);
  const rules = mine.flatMap((s) => parseCss(stripCssComments(s.css)).rules.map((r) => ({ ...r, where: s.where })));
  const light = {};
  const dark = {};
  const paletteRules = new Set();
  for (const r of rules) {
    if (r.selector !== ':root') continue;
    const target = !r.media ? light : /prefers-color-scheme\s*:\s*dark/.test(r.media) && !/light/.test(r.media) ? dark : null;
    if (!target) continue;
    paletteRules.add(r);
    for (const d of r.decls) {
      if (!d.prop.startsWith('--')) continue;
      const v = d.value;
      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) target[d.prop.slice(2)] = v.toLowerCase();
      else if (LITERAL_RE.test(v) || NAMED_RE.test(v)) fail(r.where, `${d.prop}: ${v} must be an opaque hex color`);
    }
  }
  const modes = Object.keys(dark).length ? { light, dark: { ...light, ...dark } } : { only: light };
  const before = problems.length;

  for (const r of rules) {
    const where = `${r.where} ${r.selector}`;
    for (const d of r.decls) {
      if (paletteRules.has(r) && d.prop.startsWith('--')) continue;
      if (d.prop.startsWith('--')) {
        if (LITERAL_RE.test(d.value)) fail(where, `${d.prop} writes a color outside :root`);
        continue;
      }
      if (!r.inKeyframes && /^(opacity|filter|mix-blend-mode|backdrop-filter)$/.test(d.prop) && !/^(1|none|normal)$/.test(d.value))
        fail(where, `${d.prop}: ${d.value} changes colors the contrast check can't see`);
      if (LITERAL_RE.test(d.value)) fail(where, `${d.prop}: ${d.value} writes a color outside the palette`);
      if (COLOR_PROPS.test(d.prop) && NAMED_RE.test(d.value.replace(/var\([^)]*\)/g, ''))) fail(where, `${d.prop}: ${d.value} uses a named color`);
      const used = varsIn(d.value).filter((v) => v in light || v in dark);
      if (d.prop === 'color' || d.prop === '-webkit-text-fill-color') {
        const bad = used.filter((v) => !/^(fg(-|$)|on-)/.test(v));
        if (bad.length) fail(where, `color uses --${bad.join(', --')}, not a text color (--fg*, --on-*)`);
      }
      if (/^background(-color|-image)?$/.test(d.prop)) {
        const bad = used.filter((v) => !/^(bg(-|$)|fill-)/.test(v));
        if (bad.length) fail(where, `background uses --${bad.join(', --')}, not a background (--bg*, --fill-*)`);
        for (const fill of used.filter((v) => v.startsWith('fill-'))) {
          const on = `on-${fill.slice(5)}`;
          if (!r.decls.some((x) => x.prop === 'color' && varsIn(x.value).some((v) => v === on || v.startsWith(`${on}-`))))
            fail(where, `paints --${fill} without color: var(--${on}…)`);
        }
      }
    }
  }

  let pairs = 0;
  for (const [mode, colors] of Object.entries(modes)) {
    const fgs = Object.keys(colors).filter((k) => /^fg(-|$)/.test(k));
    const bgs = Object.keys(colors).filter((k) => /^bg(-|$)/.test(k));
    if (!fgs.length || !bgs.length) fail(page, `${mode}: no --fg/--bg colors defined`);
    for (const fg of fgs)
      for (const bg of bgs) {
        pairs++;
        const ratio = contrast(colors[fg], colors[bg]);
        if (ratio < AA) fail(page, `${mode}: --${fg} ${colors[fg]} on --${bg} ${colors[bg]} is ${ratio.toFixed(2)}:1, below ${AA}:1`);
      }
    for (const on of Object.keys(colors).filter((k) => k.startsWith('on-'))) {
      // --on-<x> and --on-<x>-<more> are text on --fill-<x>.
      const fill = Object.keys(colors).find((k) => k.startsWith('fill-') && (on === `on-${k.slice(5)}` || on.startsWith(`on-${k.slice(5)}-`)));
      if (!fill) {
        fail(page, `${mode}: --${on} has no --${fill}`);
        continue;
      }
      pairs++;
      const ratio = contrast(colors[on], colors[fill]);
      if (ratio < AA) fail(page, `${mode}: --${on} ${colors[on]} on --${fill} ${colors[fill]} is ${ratio.toFixed(2)}:1, below ${AA}:1`);
    }
  }
  if (problems.length === before) ok(`${page}: ${pairs} text/background pairs at ${AA}:1 or more (${Object.keys(modes).join(' and ')})`);
}

// --- 4. one screen, in a real browser where one is installed
const playwrightPath = resolve(root, '../../node_modules/playwright/index.mjs');
let chromium = null;
try {
  ({ chromium } = await import(playwrightPath));
} catch {}
if (!chromium) {
  console.log('skip one screen: Playwright is not installed here (run npm install in the repo root)');
} else {
  const { createServer } = await import('node:http');
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
  const server = createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    try {
      const body = await readFile(join(root, p));
      res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  try {
    for (const page of landing) {
      const url = base + page.replace(/index\.html$/, '');
      for (const scheme of ['light', 'dark']) {
        for (const size of SCREENS) {
          const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
          const tab = await ctx.newPage();
          const outside = [];
          tab.on('request', (r) => r.url().startsWith(base) || r.url().startsWith('data:') || outside.push(r.url()));
          await tab.goto(url, { waitUntil: 'networkidle' });
          await tab.evaluate(() => document.fonts.ready);
          const { w, h } = await tab.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
          const where = `${page} at ${size.width}×${size.height} ${scheme}`;
          if (outside.length) fail(where, `requested ${outside.join(', ')}`);
          if (w > size.width) fail(where, `scrolls sideways by ${w - size.width} px`);
          if (h > size.height) fail(where, `scrolls down by ${h - size.height} px (page ${h} px tall)`);
          else if (w <= size.width && !outside.length) ok(`${where}: fits on one screen (${h} px), no outside request`);
          await ctx.close();
        }
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
}

if (problems.length) {
  console.log(`\n${problems.length} problem(s):`);
  for (const p of problems) console.log(`FAIL ${p}`);
  process.exit(1);
}
console.log(`\nall ${passed} checks pass`);
