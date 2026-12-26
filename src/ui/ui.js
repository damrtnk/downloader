const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

$('#bar').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#url').value.trim();
  if (!text) return;
  // Like a browser: the focus leaves the bar, so it shows the page's address once it opens.
  $('#url').blur();
  window.api.navigate(text);
});

$('#back').addEventListener('click', () => window.api.back());
$('#forward').addEventListener('click', () => window.api.forward());
$('#reload').addEventListener('click', () => window.api.reload());
$('#star').addEventListener('click', () => window.api.toggleBookmark());
$('#shield').addEventListener('click', () => window.api.toggleAdBlocking());
// The "Pop-up blocked" note: open it anyway, allow pop-ups on this site, or close the note.
$('#popup-note .open').addEventListener('click', () => window.api.popup('open'));
$('#popup-note .allow').addEventListener('click', () => window.api.popup('allow'));
$('#popup-note .x').addEventListener('click', () => window.api.popup('dismiss'));
// A new version is out: Download opens its release page; × hides it for that version.
$('#update-note .get').addEventListener('click', () => window.api.update('open'));
$('#update-note .x').addEventListener('click', () => window.api.update('dismiss'));
$('#marks').addEventListener('click', (e) => {
  const mark = e.target.closest('.mark');
  if (!mark) return;
  if (e.target.closest('.x')) window.api.removeBookmark(mark.dataset.url);
  else window.api.openBookmark(mark.dataset.url);
});

// Tabs: a click selects one, × or a middle click closes it, + opens a new one.
$('#newtab').addEventListener('click', () => window.api.newTab());
$('#tablist').addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  if (e.target.closest('.close')) window.api.closeTab(Number(tab.dataset.id));
  else window.api.selectTab(Number(tab.dataset.id));
});
$('#tablist').addEventListener('auxclick', (e) => {
  const tab = e.target.closest('.tab');
  if (tab && e.button === 1) window.api.closeTab(Number(tab.dataset.id));
});
window.api.onFocusAddress(() => {
  $('#url').value = '';
  $('#url').focus();
});

// Shortcuts with the focus in the window's bar (the page view's are in main.js).
document.addEventListener('keydown', (e) => {
  const only = (...mods) => ['altKey', 'ctrlKey', 'shiftKey', 'metaKey'].every((m) => e[m] === mods.includes(m));
  const key = e.key.toLowerCase();
  const tabs = document.body.classList.contains('tabs-on');
  const action =
    only('altKey') && e.key === 'ArrowLeft' ? 'back'
    : only('altKey') && e.key === 'ArrowRight' ? 'forward'
    : (only() && e.key === 'F5') || (only('ctrlKey') && key === 'r') ? 'reload'
    : !tabs ? null
    : only('ctrlKey') && key === 't' ? 'newTab'
    : only('ctrlKey') && key === 'w' ? 'closeTab'
    : only('ctrlKey') && e.key === 'Tab' ? 'nextTab'
    : only('ctrlKey', 'shiftKey') && e.key === 'Tab' ? 'prevTab'
    : null;
  if (!action) return;
  e.preventDefault();
  window.api[action]();
});

// The tab strip (the agent's window has none).
let shownTabs = null;
function renderTabs(s) {
  document.body.classList.toggle('tabs-on', !!s.tabs);
  if (!s.tabs) return;
  const key = JSON.stringify(s.tabs.map((t) => [t.id, t.title, t.active]));
  if (key === shownTabs) return;
  shownTabs = key;
  $('#tablist').innerHTML = s.tabs
    .map(
      (t) => `<div class="tab${t.active ? ' active' : ''}" role="tab" aria-selected="${t.active}" data-id="${t.id}" title="${esc(t.title)}">` +
        `<span class="title">${esc(t.title)}</span>` +
        `<button type="button" class="close" title="Close tab (Ctrl+W)" aria-label="Close ${esc(t.title)}">×</button></div>`
    )
    .join('');
}

let shownMarks = null;
function renderBar(s) {
  $('#back').disabled = !s.can_go_back;
  $('#forward').disabled = !s.can_go_forward;
  $('#start').hidden = !s.blank;
  $('#reload').disabled = !s.can_reload;
  // The shield: the ad blocker on (green, ticked) or off (red, struck through) for the site that is open.
  const ab = s.ad_blocking;
  $('#shield').disabled = !ab.site;
  $('#shield').setAttribute('aria-pressed', String(ab.on));
  const abLabel = !ab.site ? 'Ad blocker' : ab.on ? `Ads blocked on ${ab.site}: click to allow them on this site` : `Ads allowed on ${ab.site}: click to block them again`;
  $('#shield').title = abLabel;
  $('#shield').setAttribute('aria-label', abLabel);
  // A pop-up this tab's page was refused (the window only; the agent's page opens nothing).
  const pb = s.tabs ? s.popup_blocked : null;
  $('#popup-note').hidden = !pb;
  if (pb) $('#popup-note .what').title = `${pb.count > 1 ? `${pb.count} pop-ups blocked; the last one: ` : ''}${pb.url}`;
  // The agent's window (--mcp) has no bookmarks.
  $('#star').hidden = !s.bookmarks;
  if (!s.bookmarks) return;
  $('#star').disabled = !/^https?:/.test(s.url || '');
  $('#star').setAttribute('aria-pressed', String(s.bookmarked));
  const label = s.bookmarked ? 'Remove this saved page' : 'Save this page';
  $('#star').title = label;
  $('#star').setAttribute('aria-label', label);
  document.body.classList.toggle('marks-on', s.bookmarks.length > 0);
  const key = JSON.stringify(s.bookmarks);
  if (key === shownMarks) return;
  shownMarks = key;
  $('#marks').innerHTML = s.bookmarks
    .map(
      (b) => `<span class="mark" data-url="${esc(b.url)}">` +
        `<button type="button" class="open" title="${esc(b.title)}\n${esc(b.url)}">${esc(b.title)}</button>` +
        `<button type="button" class="x" title="Remove" aria-label="Remove ${esc(b.title)}">×</button></span>`
    )
    .join('');
}

function describe(v) {
  const parts = [{ hls: 'Stream (HLS)', dash: 'Stream (DASH)', vimeo: 'Stream (Vimeo)', pieces: 'File (via the player)', youtube: 'YouTube (via its player)' }[v.kind] || 'File'];
  if (v.qualities && v.qualities.length > 1) parts.push(`${v.qualities.length} qualities`);
  if (v.quality) parts.push(v.quality);
  if (v.duration_s) parts.push(`${Math.round(v.duration_s)} s`);
  if (v.size_mb) parts.push(`${v.size_mb} MB`);
  return parts.join(' · ');
}

// A download's line on its card (and under "Other downloads", and in History
// while it isn't done): what it does now, and its buttons.
const ctl = (d, act, label, main = false) =>
  `<button type="button" class="ctl${main ? ' main' : ''}" data-dl="${esc(d.id)}" data-ctl="${act}" title="${esc(label)}">${esc(label)}</button>`;
function dlLine(d) {
  const pct = Math.round(d.progress * 100);
  const bar = (cls = '') => `<div class="bar${cls ? ` ${cls}` : ''}"><i style="width:${pct}%"></i></div>`;
  const row = (text, ...buttons) => `<div class="row"><span class="txt">${text}</span>${buttons.join('')}</div>`;
  const note = d.note ? `<div class="note">${esc(d.note)}</div>` : '';
  const size = d.size_mb ? ` (${d.size_mb} MB)` : '';
  switch (d.state) {
    case 'done':
      return `<div class="dl ok">Saved: ${esc(d.file)}</div>`;
    case 'cancelled':
      return '<div class="dl off" data-state="cancelled">Cancelled. The partial file was deleted.</div>';
    case 'failed':
      return `<div class="dl err" data-state="failed">${row(`Failed: ${esc(d.error)}`, ctl(d, 'resume', 'Retry', true), ctl(d, 'cancel', 'Cancel'))}</div>`;
    case 'queued':
      return `<div class="dl wait" data-state="queued">${row('Waiting: starts when another download ends', ctl(d, 'resume', 'Start now'), ctl(d, 'cancel', 'Cancel'))}</div>`;
    case 'paused':
      return `<div class="dl" data-state="paused">${bar('paused')}${row(`Paused at ${pct} %${esc(size)}`, ctl(d, 'resume', 'Resume', true), ctl(d, 'cancel', 'Cancel'))}${note}</div>`;
    default:
      return `<div class="dl${d.note && /^Connection lost/.test(d.note) ? ' retrying' : ''}" data-state="downloading">${bar()}${row(`Downloading… ${pct} %${esc(size || ' (0 MB)')}`, ctl(d, 'pause', 'Pause'), ctl(d, 'cancel', 'Cancel'))}${note}</div>`;
  }
}

// The buttons on a download's line, wherever it shows. They act on the mouse
// press: progress redraws the line several times a second, and a button
// replaced between press and release would get no click. The keyboard
// (Enter, Space on a focused button) gives a click with no mouse press.
const control = (e) => {
  const b = e.target.closest('button[data-dl]');
  if (!b || (e.type === 'mousedown' && e.button !== 0) || (e.type === 'click' && e.detail !== 0)) return;
  e.preventDefault();
  window.api.controlDownload(b.dataset.dl, b.dataset.ctl);
};
document.addEventListener('mousedown', control);
document.addEventListener('click', control);

// Rewrites a part of the panel only when it changed, so a click is never lost
// to a refresh while other downloads report progress.
const shown = new Map();
function setHtml(el, html) {
  if (shown.get(el) === html) return false;
  shown.set(el, html);
  el.innerHTML = html;
  return true;
}

// --- The cards ---
// Pictures come by id, once each (the state only says whether there is one).
const thumbs = new Map(); // video id -> data: URL
const icons = new Map(); // site -> data: URL
const asking = new Set();
let last = null; // the last state, to render again when a picture arrives
function picture(map, key, fetch) {
  if (map.has(key) || asking.has(key)) return map.get(key);
  asking.add(key);
  fetch(key).then((url) => {
    asking.delete(key);
    if (!url) return;
    map.set(key, url);
    if (last) render(last);
  });
  return undefined;
}

// Names the person gave before downloading (video id -> name, no extension),
// and the card whose name is being edited.
const names = new Map();
let editing = null; // { id, draft, start, end }

// "0:06", "12:34", "1:02:03".
function clock(s) {
  if (!s) return '';
  const t = Math.round(s);
  const hms = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60];
  return hms[0] ? `${hms[0]}:${String(hms[1]).padStart(2, '0')}:${String(hms[2]).padStart(2, '0')}` : `${hms[1]}:${String(hms[2]).padStart(2, '0')}`;
}

const siteOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
};

// The quality picked on a card (its menu), else the one it starts on.
const picked = (v) => document.querySelector(`select[data-q="${CSS.escape(v.id)}"]`)?.value || v.default_quality || v.quality;
// The name the file gets, without the extension: the person's, else the
// default one, which carries the quality when another than the default is picked.
function fileBase(v) {
  return names.has(v.id) ? names.get(v.id) : defaultBase(v);
}
function defaultBase(v) {
  const q = picked(v);
  return v.qualities && v.qualities.length > 1 && q && v.default_quality && q !== v.default_quality ? `${v.name} ${q}` : v.name;
}

const PENCIL = '<svg viewBox="0 0 24 24"><path d="M14.5 5.5l4 4M4 20l1-5L15.5 4.5a1.4 1.4 0 0 1 2 0l2 2a1.4 1.4 0 0 1 0 2L9 19z"/></svg>';
const ARROW = '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const GLOBE = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.5 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.5-3.5-8.5s1-5.9 3.5-8.5z"/></svg>';
// A site with no icon of its own: its first letter; an address with no name (an IP, localhost): a globe.
const badge = (site) => (/^[\d.]+$|^\[|^localhost$/.test(site) ? GLOBE : `<b>${esc(site[0].toUpperCase())}</b>`);

function thumbHtml(v, s) {
  const card = s.cards?.[v.id] || {};
  const shot = card.thumb ? picture(thumbs, v.id, window.api.thumbnail) : null;
  const site = siteOf(v.page_url);
  const icon = card.icon ? picture(icons, card.icon, window.api.siteIcon) : null;
  return `<div class="thumb">${shot ? `<img class="shot" src="${esc(shot)}" alt="">` : `<div class="ph">${PLAY}</div>`}` +
    (site ? `<span class="site" title="${esc(site)}">${icon ? `<img src="${esc(icon)}" alt="">` : badge(site)}</span>` : '') +
    (v.duration_s ? `<span class="len">${clock(v.duration_s)}</span>` : '') +
    '</div>';
}

function nameHtml(v) {
  const ext = v.ext || '';
  if (editing?.id === v.id)
    return `<div class="rename"><input data-rename="${esc(v.id)}" value="${esc(editing.draft)}" aria-label="File name" spellcheck="false"><span class="ext">${esc(ext)}</span></div>`;
  const base = fileBase(v);
  return `<div class="name" title="${esc(base + ext)}">${esc(base)}<span class="ext">${esc(ext)}</span></div>`;
}

function formatHtml(v) {
  const tag = `<span class="tag">${esc((v.ext || '.mp4').slice(1).toUpperCase())}</span>`;
  if (v.can_download && v.qualities && v.qualities.length > 1)
    return `<label class="fmt" title="Quality">${tag}<select data-q="${esc(v.id)}" aria-label="Quality">${v.qualities.map((q) => `<option${q === (v.default_quality || v.quality) ? ' selected' : ''}>${esc(q)}</option>`).join('')}</select></label>`;
  const q = v.quality && v.quality !== 'default' ? v.quality : '';
  return `<span class="fmt only">${tag}${q ? `<span class="q">${esc(q)}</span>` : ''}</span>`;
}

// One video in the panel.
function itemHtml(v, s) {
  // Parts are playing that no known format explains: one line, nothing to download.
  if (v.kind === 'unsupported') return `<p class="unsupported" data-testid="unsupported">${esc(v.reason)}</p>`;
  const dlHtml = s.downloads.filter((d) => d.video_id === v.id).map(dlLine).join('');
  return `<div class="item" data-testid="video-${esc(v.id)}">
        <div class="top">${thumbHtml(v, s)}<div class="info">${nameHtml(v)}<div class="meta">${esc(describe(v))}</div></div></div>
        ${v.can_download ? '' : `<div class="why">${esc(v.reason)}</div>`}
        <div class="actions">
          <button type="button" class="icon edit" data-rename="${esc(v.id)}" title="Rename before downloading" aria-label="Rename" ${v.can_download ? '' : 'disabled'}>${PENCIL}</button>
          ${formatHtml(v)}
          <button type="button" class="download" data-id="${esc(v.id)}" ${v.can_download ? '' : 'disabled'}>${ARROW}Download</button>
        </div>
        ${dlHtml}
      </div>`;
}

// --- Settings and History: views in the panel, opened from the bottom bar ---
let view = 'videos';
function showView(name) {
  view = name;
  $('#videos').hidden = name !== 'videos';
  $('#settings').hidden = name !== 'settings';
  $('#hist').hidden = name !== 'hist';
  $('#open-settings').setAttribute('aria-pressed', String(name === 'settings'));
  $('#open-history').setAttribute('aria-pressed', String(name === 'hist'));
  $('#panel-body').scrollTop = 0;
  closeConfirm(false);
  if (name === 'hist') loadHistory(true);
}
$('#open-settings').addEventListener('click', () => showView(view === 'settings' ? 'videos' : 'settings'));
$('#start-agent').addEventListener('click', () => {
  showView('settings');
  $('#card-agent').scrollIntoView();
});
$('#settings-back').addEventListener('click', () => showView('videos'));
$('#open-history').addEventListener('click', () => showView(view === 'hist' ? 'videos' : 'hist'));
$('#hist-back').addEventListener('click', () => showView('videos'));

$('#open-folder').addEventListener('click', () => window.api.openFolder());
$('#clear-list').addEventListener('click', () => window.api.clearList());

const save = (patch) => window.api.setSettings(patch);
$('#theme').addEventListener('click', (e) => {
  const b = e.target.closest('[data-theme]');
  if (b) save({ theme: b.dataset.theme });
});
$('#quality').addEventListener('change', (e) => e.target.name === 'quality' && save({ quality: e.target.value }));
$('#parallel').addEventListener('change', (e) => save({ parallel: Number(e.target.value) }));
const SWITCHES = ['notify', 'adblock', 'history', 'pages', 'searches', 'updates'];
for (const key of SWITCHES) $(`#${key}`).addEventListener('change', (e) => save({ [key]: e.target.checked }));
$('#folder-change').addEventListener('click', () => window.api.pickFolder());

// "Use from an agent": the line for the agent picked, with this app's real path.
let agentLines = [];
const showAgent = () => {
  const a = agentLines.find((x) => x.id === $('#agent-pick').value) ?? agentLines[0];
  if (!a) return;
  $('#agent-how').textContent = a.how;
  $('#agent-line').textContent = a.text;
  $('#agent-copy').textContent = 'Copy';
};
window.api.agentSetup().then((setup) => {
  agentLines = setup?.lines ?? [];
  $('#agent-pick').innerHTML = agentLines.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
  showAgent();
});
$('#agent-pick').addEventListener('change', showAgent);
$('#agent-copy').addEventListener('click', async () => {
  await window.api.copyText($('#agent-line').textContent);
  $('#agent-copy').textContent = 'Copied';
});

// Puts the saved settings into the controls (only what differs, so nothing
// the person is using jumps).
function renderSettings(st) {
  if (!st) return;
  for (const b of document.querySelectorAll('#theme [data-theme]')) b.setAttribute('aria-checked', String(b.dataset.theme === st.theme));
  for (const r of document.querySelectorAll('input[name="quality"]')) if (r.checked !== (r.value === st.quality)) r.checked = r.value === st.quality;
  if ($('#parallel').options.length !== st.max_parallel)
    $('#parallel').innerHTML = Array.from({ length: st.max_parallel }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  if ($('#parallel').value !== String(st.parallel)) $('#parallel').value = String(st.parallel);
  for (const key of SWITCHES) if ($(`#${key}`).checked !== st[key]) $(`#${key}`).checked = st[key];
  setHtml($('#folder'), `<bdi>${esc(st.folder)}</bdi>`);
  $('#folder').title = st.folder;
  $('#folder-change').disabled = st.folder_locked;
  $('#folder-hint').hidden = !st.folder_locked;
  $('#folder-hint').textContent = st.folder_locked ? 'Set by DOWNLOADER_DIR for this run.' : '';
}

let shownTab = null;
let shownPage = null;
function render(s) {
  last = s;
  $('#clear-list').disabled = !s.can_clear;
  renderTabs(s);
  renderBar(s);
  renderSettings(s.settings);
  $('#version').textContent = `This is version ${s.version}.`;
  $('#update-note').hidden = !s.update;
  if (s.update) $('#update-note .what').textContent = `Downloader v${s.update.version} is out`;
  if (view === 'hist') loadHistory(false);
  renderRunning(s);
  // A tab switch always shows that tab's address; otherwise the bar is left alone while you type in it.
  if (s.tab !== shownTab || document.activeElement !== $('#url')) $('#url').value = s.url && s.url !== 'about:blank' ? s.url : '';
  shownTab = s.tab;
  // Downloads of videos not listed here: from other tabs, closed tabs or earlier pages.
  const listed = new Set(s.videos.map((v) => v.id));
  const others = s.downloads.filter((d) => !listed.has(d.video_id));
  $('#others').hidden = !others.length;
  setHtml(
    $('#otherlist'),
    others
      .map((d) => `<div class="other" data-testid="download-${esc(d.id)}"><div class="name">${esc(d.file.split(/[\\/]/).pop())}</div>${dlLine(d)}</div>`)
      .join('')
  );
  // The fold starts closed on every new page.
  const pageKey = `${s.tab} ${s.url}`;
  if (pageKey !== shownPage) $('#more').open = false;
  shownPage = pageKey;
  // The main video first; the rest (other clips, previews) folded under "N more on this page".
  const rest = s.videos.slice(1);
  $('#more').hidden = !rest.length;
  setHtml($('#more summary'), `${rest.length} more on this page`);
  if (!s.videos.length) {
    setHtml($('#list'), s.url ? '<p class="empty">No video found yet. Start playing one on the page.</p>' : '<p class="empty">Open a page that plays a video.</p>');
    setHtml($('#morelist'), '');
    return;
  }
  // Keep the picked qualities, and a name being typed, across re-renders.
  const chosen = {};
  document.querySelectorAll('select[data-q]').forEach((el) => (chosen[el.dataset.q] = el.value));
  const input = document.querySelector('input[data-rename]');
  if (editing && input) Object.assign(editing, { draft: input.value, start: input.selectionStart, end: input.selectionEnd, focused: document.activeElement === input });
  const mainChanged = setHtml($('#list'), itemHtml(s.videos[0], s));
  const restChanged = setHtml($('#morelist'), rest.map((v) => itemHtml(v, s)).join(''));
  if (!mainChanged && !restChanged) return;
  document.querySelectorAll('select[data-q]').forEach((el) => {
    if (chosen[el.dataset.q]) el.value = chosen[el.dataset.q];
  });
  // A picked quality changes the default name (it carries the quality): draw it again.
  if (Object.keys(chosen).length && !editing) for (const v of s.videos) refreshName(v);
  const again = document.querySelector('input[data-rename]');
  if (editing && again && editing.focused !== false) {
    again.focus();
    again.setSelectionRange(editing.start ?? 0, editing.end ?? again.value.length);
  }
}

// The name on one card, drawn again in place (after a quality is picked).
function refreshName(v) {
  const el = document.querySelector(`[data-testid="video-${CSS.escape(v.id)}"] .name`);
  if (!el) return;
  const base = fileBase(v);
  el.title = base + (v.ext || '');
  el.firstChild.textContent = base;
}

const videoById = (id) => last?.videos.find((v) => v.id === id);

// Rename: the pencil turns the name into a text field; Enter or leaving it
// keeps the name (made safe for every file system, as the file will be named),
// Escape keeps the old one. An empty name goes back to the default.
function startRename(id) {
  const v = videoById(id);
  if (!v) return;
  editing = { id, draft: fileBase(v), start: 0, end: null, focused: true };
  render(last);
  const input = document.querySelector('input[data-rename]');
  input?.focus();
  input?.select();
}
async function endRename(keep) {
  if (!editing) return;
  const { id } = editing;
  const input = document.querySelector('input[data-rename]');
  const text = input ? input.value : editing.draft;
  editing = null;
  const v = videoById(id);
  if (keep && v) {
    const name = text.trim() ? await window.api.safeName(text, v.ext) : '';
    if (name && name !== defaultBase(v)) names.set(id, name);
    else names.delete(id);
  }
  render(last);
}

for (const list of [$('#list'), $('#morelist')]) {
  list.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.dataset.dl) return; // a download's own buttons (above)
    if (button.dataset.rename) return startRename(button.dataset.rename);
    const id = button.dataset.id;
    if (!id) return;
    const select = document.querySelector(`select[data-q="${CSS.escape(id)}"]`);
    window.api.download(id, select ? select.value : undefined, names.get(id));
  });
  list.addEventListener('change', (e) => {
    const v = e.target.matches('select[data-q]') && videoById(e.target.dataset.q);
    if (v) refreshName(v);
  });
  list.addEventListener('keydown', (e) => {
    if (!e.target.matches('input[data-rename]')) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      endRename(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endRename(false);
    }
  });
  list.addEventListener('focusout', (e) => {
    if (e.target.matches('input[data-rename]') && editing && !document.hidden) setTimeout(() => editing && document.activeElement !== document.querySelector('input[data-rename]') && endRename(true), 0);
  });
}

// --- History ---
// The lists are fetched when the view opens and whenever they change (the
// state's history_rev goes up, also when the agent adds a download).
let histTab = 'downloads';
let shownRev = null;
const histThumbs = new Map(); // entry id -> data: URL
const FOLDER = '<svg viewBox="0 0 24 24"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>';
const CROSS = '<svg viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';
const SEARCH_ICON = '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg>';
const CLOCK = '<svg viewBox="0 0 24 24"><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4v4h4"/><path d="M12 7.5V12l3 2"/></svg>';

const sameDay = (a, b) => a.toDateString() === b.toDateString();
function dayLabel(d) {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return 'Today';
  if (sameDay(d, yesterday)) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
const timeOf = (d) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function whenLabel(iso) {
  const d = new Date(iso);
  const day = dayLabel(d);
  return `${day.includes(',') ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : day}, ${timeOf(d)}`;
}
const shortUrl = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function loadHistory(force) {
  const rev = last?.history_rev ? `${last.history_rev.downloads} ${last.history_rev.pages}` : '';
  if (!force && rev === shownRev) return;
  shownRev = rev;
  if (histTab === 'downloads') renderDownloads(await window.api.historyDownloads());
  else renderPages(await window.api.historyPages($('#pg-filter').value));
}
function showHistTab(tab) {
  histTab = tab;
  for (const b of document.querySelectorAll('#hist-tabs [data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  $('#hist-downloads').hidden = tab !== 'downloads';
  $('#hist-pages').hidden = tab !== 'pages';
  loadHistory(true);
}
$('#hist-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (b) showHistTab(b.dataset.tab);
});
for (const b of document.querySelectorAll('#hist [data-settings]')) b.addEventListener('click', () => showView('settings'));

// Downloads that aren't done yet, at the top of History's Downloads, with
// the same buttons as on their cards.
function renderRunning(s) {
  const busy = s.downloads.filter((d) => d.state !== 'done' && d.state !== 'cancelled');
  setHtml(
    $('#dl-running'),
    busy.length
      ? `<h3>In progress</h3>${busy.map((d) => `<div class="run" data-testid="run-${esc(d.id)}"><div class="name">${esc(d.name)}</div>${dlLine(d)}</div>`).join('')}`
      : ''
  );
}

// Downloads: every finished one, newest first.
let dlEntries = [];
let lastDownloads = null;
// A thumbnail comes by id, once; the list is drawn again when it arrives.
function histThumb(id) {
  if (histThumbs.has(id) || asking.has(id)) return histThumbs.get(id);
  asking.add(id);
  window.api.historyThumb(id).then((url) => {
    asking.delete(id);
    if (!url) return;
    histThumbs.set(id, url);
    if (lastDownloads && view === 'hist' && histTab === 'downloads') renderDownloads(lastDownloads);
  });
  return undefined;
}
function renderDownloads(h) {
  if (!h) return;
  lastDownloads = h;
  dlEntries = h.entries;
  $('#dl-off').hidden = h.on;
  $('#dl-clear').disabled = !h.entries.length;
  const missing = h.entries.filter((e) => e.missing).length;
  setHtml($('#dl-count'), h.entries.length ? esc(plural(h.entries.length, 'download')) + (missing ? ` · ${missing} missing` : '') : '');
  if (!h.entries.length) {
    setHtml($('#dl-list'), `<div class="hempty">${CLOCK}No downloads yet.<br>Finished downloads show up here, also the agent's.</div>`);
    return;
  }
  setHtml($('#dl-list'), h.entries.map(downloadHtml).join(''));
}
function downloadHtml(e) {
  const shot = e.thumb ? histThumb(e.id) : null;
  const dot = e.name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [e.name.slice(0, dot), e.name.slice(dot)] : [e.name, ''];
  const site = e.site || '';
  const details = [site, e.quality, e.size_mb ? `${e.size_mb} MB` : ''].filter(Boolean).join(' · ');
  const by = e.by === 'agent' ? ' · <span class="by" title="Downloaded by an agent over MCP">Agent</span>' : '';
  const when = `${esc(whenLabel(e.finished_at))}${by}`;
  const title = e.missing ? 'The file was deleted or moved' : `Open ${e.file}`;
  return `<div class="hent${e.missing ? ' missing' : ''}" data-id="${esc(e.id)}" data-testid="hist-${esc(e.id)}">
      <div class="hmain" role="button" tabindex="${e.missing ? -1 : 0}" title="${esc(title)}" aria-disabled="${e.missing}">
        <div class="thumb sm">${shot ? `<img class="shot" src="${esc(shot)}" alt="">` : `<div class="ph">${PLAY}</div>`}` +
    (site ? `<span class="site" title="${esc(site)}">${badge(site.replace(/:\d+$/, ''))}</span>` : '') +
    (e.duration_s ? `<span class="len">${clock(e.duration_s)}</span>` : '') +
    `</div>
        <div class="info"><div class="name">${esc(base)}<span class="ext">${esc(ext)}</span></div>
          <div class="meta">${esc(details)}</div>
          <div class="meta">${e.missing ? '<span class="miss">Missing</span> · deleted or moved' : when}</div>
        </div>
      </div>
      <div class="hact">
        <button type="button" class="icon" data-act="show" title="Show in folder" aria-label="Show in folder" ${e.missing ? 'disabled' : ''}>${FOLDER}</button>
        <button type="button" class="icon" data-act="remove" title="Remove from history (the file stays)" aria-label="Remove from history">${CROSS}</button>
      </div>
    </div>`;
}
$('#dl-list').addEventListener('click', (ev) => {
  const ent = ev.target.closest('.hent');
  if (!ent) return;
  const id = ent.dataset.id;
  const act = ev.target.closest('[data-act]')?.dataset.act;
  if (act === 'show') window.api.historyShow(id);
  else if (act === 'remove') window.api.historyRemove(id);
  else if (ev.target.closest('.hmain') && !ent.classList.contains('missing')) window.api.historyOpen(id).then((r) => r?.error === 'missing' && loadHistory(true));
});
$('#dl-list').addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('.hmain')) {
    ev.preventDefault();
    ev.target.click();
  }
});
$('#dl-clear').addEventListener('click', () =>
  ask('Clear the download history?', `${plural(dlEntries.length, 'entry', 'entries')} for you and the agent. The files stay on disk.`, () => window.api.historyClear())
);

// Pages and searches: grouped by day, filtered by the search box.
let filterTimer = null;
$('#pg-filter').addEventListener('input', () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => loadHistory(true), 80);
});
function renderPages(h) {
  if (!h) return;
  const off = [!h.pages_on && 'pages', !h.searches_on && 'searches'].filter(Boolean);
  $('#pg-off').hidden = !off.length;
  $('#pg-off span').textContent = off.length ? `Not remembering ${off.join(' or ')}: new ones aren't added.` : '';
  for (const b of document.querySelectorAll('#pg-clear button')) b.disabled = !h.all;
  const filter = $('#pg-filter').value.trim();
  setHtml($('#pg-count'), h.all ? esc(filter ? `${h.total} of ${h.all}` : plural(h.all, 'entry', 'entries')) : '');
  if (!h.entries.length) {
    setHtml($('#pg-list'), filter ? `<div class="hempty">${SEARCH_ICON}Nothing matches “${esc(filter)}”.</div>` : `<div class="hempty">${CLOCK}No pages yet.<br>Pages you open and searches you type show up here.</div>`);
    return;
  }
  let html = '';
  let day = null;
  for (const e of h.entries) {
    const d = new Date(e.at);
    const label = dayLabel(d);
    if (label !== day) {
      html += `${day ? '</div>' : ''}<h4 class="day">${esc(label)}</h4><div class="pcard">`;
      day = label;
    }
    html += pageRowHtml(e, d);
  }
  html += '</div>';
  if (h.total > h.entries.length) html += `<p class="more-note">Showing the newest ${h.entries.length} of ${h.total}. Search to find older ones.</p>`;
  setHtml($('#pg-list'), html);
}
function pageRowHtml(e, d) {
  const search = e.type === 'search';
  const site = search ? '' : siteOf(e.url);
  const icon = search ? SEARCH_ICON : site ? badge(site) : GLOBE;
  const title = search ? e.query : e.title || shortUrl(e.url);
  const sub = search ? 'Search' : shortUrl(e.url);
  return `<div class="prow" data-id="${esc(e.id)}" data-type="${e.type}" title="${esc(search ? `Search again: ${e.query}` : `${e.title ? `${e.title}\n` : ''}${e.url}`)}">` +
    `<span class="ic">${icon}</span><div class="txt"><div class="t">${esc(title)}</div><div class="u">${esc(sub)}</div></div>` +
    `<span class="time">${esc(timeOf(d))}</span>` +
    `<button type="button" class="x" title="Remove from history" aria-label="Remove ${esc(title)} from history">×</button></div>`;
}
$('#pg-list').addEventListener('click', (ev) => {
  const row = ev.target.closest('.prow');
  if (!row) return;
  if (ev.target.closest('.x')) window.api.historyPageRemove(row.dataset.id);
  else window.api.historyPageOpen(row.dataset.id);
});
const SPAN_TEXT = {
  hour: ['Clear the last hour?', 'Pages and searches from the last hour are removed.'],
  day: ['Clear the last day?', 'Pages and searches from the last 24 hours are removed.'],
  all: ['Clear all pages and searches?', 'Every page and search in History is removed. Downloads stay.'],
};
$('#pg-clear').addEventListener('click', (ev) => {
  const span = ev.target.closest('[data-span]')?.dataset.span;
  if (span) ask(...SPAN_TEXT[span], () => window.api.historyPagesClear(span));
});

// The in-app question before clearing (no system dialog).
let onYes = null;
function ask(title, text, yes) {
  onYes = yes;
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm').hidden = false;
  $('#confirm-no').focus();
}
function closeConfirm(confirmed) {
  const fn = onYes;
  onYes = null;
  $('#confirm').hidden = true;
  if (confirmed && fn) fn();
}
$('#confirm-yes').addEventListener('click', () => closeConfirm(true));
$('#confirm-no').addEventListener('click', () => closeConfirm(false));
$('#confirm').addEventListener('click', (e) => e.target === $('#confirm') && closeConfirm(false));
$('#confirm').addEventListener('keydown', (e) => e.key === 'Escape' && closeConfirm(false));

// --- Suggestions under the address bar, from History's pages and searches ---
// main shows them in a small view of its own over the page; the bar keeps the
// focus: arrow keys pick, Enter opens the picked one, Escape closes the list.
let sugCount = 0;
let sugSel = -1;
let sugAsk = 0;
function askSuggestions() {
  const r = $('#url').getBoundingClientRect();
  const ask = ++sugAsk;
  window.api.suggest($('#url').value, { x: r.left, y: r.bottom, width: r.width }).then((n) => {
    if (ask !== sugAsk) return;
    sugCount = n || 0;
    sugSel = -1;
  });
}
function hideSuggestions() {
  sugAsk++;
  if (!sugCount) return;
  sugCount = 0;
  sugSel = -1;
  window.api.suggestHide();
}
$('#url').addEventListener('input', askSuggestions);
$('#url').addEventListener('keydown', (e) => {
  if (!sugCount) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    sugSel = e.key === 'ArrowDown' ? (sugSel + 1 >= sugCount ? -1 : sugSel + 1) : sugSel <= -1 ? sugCount - 1 : sugSel - 1;
    window.api.suggestSelect(sugSel);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    hideSuggestions();
  } else if (e.key === 'Enter' && sugSel >= 0) {
    e.preventDefault();
    const i = sugSel;
    sugCount = 0;
    sugSel = -1;
    $('#url').blur();
    window.api.suggestOpen(i);
  }
});
$('#url').addEventListener('blur', () => setTimeout(() => document.activeElement !== $('#url') && hideSuggestions(), 150));
$('#bar').addEventListener('submit', () => {
  sugAsk++;
  sugCount = 0;
});
window.api.onSuggestOpened((text) => {
  sugCount = 0;
  $('#url').value = text;
  $('#url').blur();
});

window.api.onState(render);
window.api.state().then(render);
