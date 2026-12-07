// The suggestions under the address bar: shows what main sends, and a click
// (mouse down, before the bar loses the focus) opens one.
const box = document.getElementById('box');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const SEARCH = '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg>';
const GLOBE = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.5 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.5-3.5-8.5s1-5.9 3.5-8.5z"/></svg>';

const shortUrl = (u) => u.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
// The typed text in bold where it appears.
function mark(text, typed) {
  const t = typed.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  const i = t ? text.toLowerCase().indexOf(t) : -1;
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + '<b>' + esc(text.slice(i, i + t.length)) + '</b>' + esc(text.slice(i + t.length));
}
function badge(url) {
  const host = hostOf(url);
  return !host || /^[\d.]+$|^\[|^localhost$/.test(host) ? GLOBE : esc(host[0].toUpperCase());
}

function render({ items, text, sel }) {
  box.innerHTML = items
    .map((x, i) =>
      x.type === 'search'
        ? `<div class="row${i === sel ? ' sel' : ''}" role="option" data-i="${i}" data-type="search"><span class="ic">${SEARCH}</span><div class="txt"><div class="t">${mark(x.query, text)}</div><div class="u">Search DuckDuckGo</div></div></div>`
        : `<div class="row${i === sel ? ' sel' : ''}" role="option" data-i="${i}" data-type="page"><span class="ic">${badge(x.url)}</span><div class="txt"><div class="t">${mark(x.title || shortUrl(x.url), text)}</div><div class="u">${mark(shortUrl(x.url), text)}</div></div></div>`
    )
    .join('');
}

window.api.onSuggestions(render);
window.api.onSuggestSelect((sel) => {
  for (const row of box.querySelectorAll('.row')) row.classList.toggle('sel', Number(row.dataset.i) === sel);
});
box.addEventListener('mousedown', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  e.preventDefault();
  window.api.suggestOpen(Number(row.dataset.i));
});
