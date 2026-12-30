// The latest posts of a profile or a channel, as page addresses the app can
// download one by one. Read from the links on the page, so whatever the user
// can see (also signed in) counts, and no site's API is needed.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One post's address, per site. The first group is what tells posts apart.
const SITES = [
  { host: /(^|\.)youtube\.com$/, post: /^\/(?:shorts\/|watch\?v=)([\w-]{11})/, tabs: /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/?$/, open: ['/videos', '/shorts'] },
  { host: /(^|\.)instagram\.com$/, post: /^\/(?:[\w.]+\/)?reel\/([\w-]+)/, order: shortcode, tabs: /^\/[\w.]+\/?$/, open: ['/reels/'], login: /^\/accounts\/login/ },
  { host: /(^|\.)tiktok\.com$/, post: /^\/@[^/]+\/video\/(\d+)/, order: BigInt, login: /^\/login/ },
  { host: /(^|\.)(x|twitter)\.com$/, post: /^\/\w+\/status\/(\d+)/, order: BigInt, login: /^\/(i\/flow\/)?login/ },
];

// Instagram's short codes and the others' ids grow with time: pinned posts,
// which stand first on the page, fall back to where they belong.
function shortcode(code) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return [...code].reduce((n, c) => n * 64n + BigInt(abc.indexOf(c)), 0n);
}

const siteOf = (url) => SITES.find((s) => s.host.test(new URL(url).hostname));

// The posts among a page's links, each once, newest first where ids tell.
export function postsIn(links, pageUrl) {
  const site = siteOf(pageUrl);
  if (!site) return [];
  const found = new Map();
  for (const link of links) {
    let u;
    try {
      u = new URL(link, pageUrl);
    } catch {
      continue;
    }
    if (!site.host.test(u.hostname)) continue;
    const m = site.post.exec(u.pathname + u.search);
    if (m && !found.has(m[1])) found.set(m[1], u.origin + m[0]);
  }
  const list = [...found];
  if (site.order) list.sort(([a], [b]) => (site.order(b) > site.order(a) ? 1 : -1));
  return list.map(([, url]) => url);
}

// Where to look: a YouTube channel's front page mixes old and new.
export function pagesOf(url) {
  const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
  const site = siteOf(u.href);
  if (!site) throw new Error(`Profiles on ${u.hostname} are not supported: YouTube, Instagram, X and TikTok are. Give the page of one video instead.`);
  if (site.tabs?.test(u.pathname)) return site.open.map((t) => u.origin + u.pathname.replace(/\/$/, '') + t);
  return [u.href];
}

// Opens the profile and scrolls until it has count posts, nothing new comes,
// or the time is up.
export async function listPosts(api, url, { count = 12, maxMs = 40000 } = {}) {
  const until = Date.now() + maxMs;
  for (const page of pagesOf(url)) {
    const opening = api.openPage(page);
    let failed = null;
    opening.catch((e) => (failed = e));
    await Promise.race([opening.catch(() => {}), sleep(Math.min(20000, Math.max(0, until - Date.now())))]);
    if (failed) throw new Error(`Could not open ${page}: ${failed.message}`);
    const wc = api.view.webContents;
    let posts = [];
    let grew = Date.now();
    let asked = false;
    while (Date.now() < until && Date.now() - grew < 6000) {
      const now = new URL(wc.getURL());
      if (/^consent\.youtube\.com$/.test(now.hostname)) {
        // YouTube shows nothing before its cookie question is answered: "Reject all" (the form that sets no cookies beyond the needed ones, the same in every language).
        if (asked) throw new Error("YouTube asks about cookies first. Open it once with show_window (or in the app's window), answer, then ask again.");
        asked = await wc.executeJavaScript(`(() => { const f = [...document.forms].find((f) => f.elements.set_eom?.value === 'true'); f?.querySelector('button')?.click(); return !!f; })()`).catch(() => false);
        await sleep(3000);
        grew = Date.now();
        if (asked) continue;
        throw new Error("YouTube asks about cookies first. Open it once with show_window (or in the app's window), answer, then ask again.");
      }
      if (siteOf(now.href)?.login?.test(now.pathname)) throw new Error('This site shows profiles only to people who are logged in. Let the user log in with show_window (the login is kept), then ask again.');
      const links = await Promise.race([wc.executeJavaScript(`[...document.querySelectorAll('a[href]')].map((a) => a.href)`).catch(() => []), sleep(3000).then(() => [])]);
      const seen = postsIn(links, page);
      const more = seen.filter((p) => !posts.includes(p));
      if (more.length) {
        posts = postsIn([...posts, ...more], page); // a long page drops the rows above
        grew = Date.now();
      }
      if (posts.length >= count) break;
      await wc.executeJavaScript('window.scrollTo(0, document.documentElement.scrollHeight)').catch(() => {});
      await sleep(700);
    }
    if (posts.length) return { profile: page, posts: posts.slice(0, count) };
  }
  if (/(^|\.)tiktok\.com$/.test(new URL(pagesOf(url)[0]).hostname)) throw new Error('TikTok did not give the list of videos; it often refuses it to people who are not logged in. Links to single TikTok videos work.');
  throw new Error('No videos found on this profile. It may be private, empty, or show a login or a cookie question: take a screenshot.');
}
