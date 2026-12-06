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
  $('#reload').disabled = !s.can_reload;
  // The shield: the ad blocker on (green, ticked) or off (red, struck through) for the site that is open.
  const ab = s.ad_blocking;
  $('#shield').disabled = !ab.site;
  $('#shield').setAttribute('aria-pressed', String(ab.on));
  const abLabel = !ab.site ? 'Ad blocker' : ab.on ? `Ads blocked on ${ab.site}: click to allow them on this site` : `Ads allowed on ${ab.site}: click to block them again`;
  $('#shield').title = abLabel;
  $('#shield').setAttribute('aria-label', abLabel);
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

const dlLine = (d) =>
  d.state === 'done'
    ? `<div class="dl ok">Saved: ${esc(d.file)}</div>`
    : d.state === 'failed'
      ? `<div class="dl err">Failed: ${esc(d.error)}</div>`
      : d.state === 'queued'
        ? '<div class="dl wait">Waiting: starts when another download ends</div>'
        : `<div class="dl">Downloading… ${Math.round(d.progress * 100)} % (${d.size_mb} MB)</div>`;

// Rewrites a part of the panel only when it changed, so a click is never lost
// to a refresh while other downloads report progress.
const shown = new Map();
function setHtml(el, html) {
  if (shown.get(el) === html) return false;
  shown.set(el, html);
  el.innerHTML = html;
  return true;
}

// One video in the panel.
function itemHtml(v, s) {
  // Parts are playing that no known format explains: one line, nothing to download.
  if (v.kind === 'unsupported') return `<p class="unsupported" data-testid="unsupported">${esc(v.reason)}</p>`;
  const dlHtml = s.downloads.filter((d) => d.video_id === v.id).map(dlLine).join('');
  return `<div class="item" data-testid="video-${esc(v.id)}">
        <strong>${esc(v.page_title || 'Video')}</strong>
        <div class="meta">${esc(describe(v))}</div>
        ${v.can_download ? '' : `<div class="why">${esc(v.reason)}</div>`}
        <div class="row">
          ${v.can_download && v.qualities && v.qualities.length > 1 ? `<select data-q="${esc(v.id)}">${v.qualities.map((q) => `<option${q === (v.default_quality || v.quality) ? ' selected' : ''}>${esc(q)}</option>`).join('')}</select>` : ''}
          <button data-id="${esc(v.id)}" ${v.can_download ? '' : 'disabled'}>Download</button>
        </div>
        ${dlHtml}
      </div>`;
}

// --- Settings: a view in the panel, opened from the bottom bar ---
let view = 'videos';
function showView(name) {
  view = name;
  $('#videos').hidden = name !== 'videos';
  $('#settings').hidden = name !== 'settings';
  $('#open-settings').setAttribute('aria-pressed', String(name === 'settings'));
  $('#panel-body').scrollTop = 0;
}
$('#open-settings').addEventListener('click', () => showView(view === 'settings' ? 'videos' : 'settings'));
$('#settings-back').addEventListener('click', () => showView('videos'));

const save = (patch) => window.api.setSettings(patch);
$('#theme').addEventListener('click', (e) => {
  const b = e.target.closest('[data-theme]');
  if (b) save({ theme: b.dataset.theme });
});
$('#quality').addEventListener('change', (e) => e.target.name === 'quality' && save({ quality: e.target.value }));
$('#parallel').addEventListener('change', (e) => save({ parallel: Number(e.target.value) }));
for (const key of ['notify', 'adblock', 'history']) $(`#${key}`).addEventListener('change', (e) => save({ [key]: e.target.checked }));
$('#folder-change').addEventListener('click', () => window.api.pickFolder());

// Puts the saved settings into the controls (only what differs, so nothing
// the person is using jumps).
function renderSettings(st) {
  if (!st) return;
  for (const b of document.querySelectorAll('#theme [data-theme]')) b.setAttribute('aria-checked', String(b.dataset.theme === st.theme));
  for (const r of document.querySelectorAll('input[name="quality"]')) if (r.checked !== (r.value === st.quality)) r.checked = r.value === st.quality;
  if ($('#parallel').options.length !== st.max_parallel)
    $('#parallel').innerHTML = Array.from({ length: st.max_parallel }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  if ($('#parallel').value !== String(st.parallel)) $('#parallel').value = String(st.parallel);
  for (const key of ['notify', 'adblock', 'history']) if ($(`#${key}`).checked !== st[key]) $(`#${key}`).checked = st[key];
  setHtml($('#folder'), `<bdi>${esc(st.folder)}</bdi>`);
  $('#folder').title = st.folder;
  $('#folder-change').disabled = st.folder_locked;
  $('#folder-hint').hidden = !st.folder_locked;
  $('#folder-hint').textContent = st.folder_locked ? 'Set by DOWNLOADER_DIR for this run.' : '';
}

let shownTab = null;
let shownPage = null;
function render(s) {
  renderTabs(s);
  renderBar(s);
  renderSettings(s.settings);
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
  // Keep the picked qualities across re-renders.
  const chosen = {};
  document.querySelectorAll('select[data-q]').forEach((el) => (chosen[el.dataset.q] = el.value));
  const mainChanged = setHtml($('#list'), itemHtml(s.videos[0], s));
  const restChanged = setHtml($('#morelist'), rest.map((v) => itemHtml(v, s)).join(''));
  if (!mainChanged && !restChanged) return;
  document.querySelectorAll('select[data-q]').forEach((el) => {
    if (chosen[el.dataset.q]) el.value = chosen[el.dataset.q];
  });
}

for (const list of [$('#list'), $('#morelist')]) {
  list.addEventListener('click', (e) => {
    const id = e.target.closest('button')?.dataset.id;
    if (!id) return;
    const select = document.querySelector(`select[data-q="${id}"]`);
    window.api.download(id, select ? select.value : undefined);
  });
}

window.api.onState(render);
window.api.state().then(render);
