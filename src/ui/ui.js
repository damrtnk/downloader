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

function describe(v) {
  const parts = [v.kind === 'hls' ? 'Stream (HLS)' : v.kind === 'dash' ? 'Stream (DASH)' : 'File'];
  if (v.qualities && v.qualities.length > 1) parts.push(`${v.qualities.length} qualities`);
  if (v.quality) parts.push(v.quality);
  if (v.duration_s) parts.push(`${Math.round(v.duration_s)} s`);
  if (v.size_mb) parts.push(`${v.size_mb} MB`);
  return parts.join(' · ');
}

function render(s) {
  if (document.activeElement !== $('#url') && s.url && s.url !== 'about:blank') $('#url').value = s.url;
  if (!s.videos.length) {
    $('#list').innerHTML = '<p class="empty">No video found yet. Start playing one on the page.</p>';
    return;
  }
  // Keep the picked qualities across re-renders.
  const chosen = {};
  document.querySelectorAll('select[data-q]').forEach((el) => (chosen[el.dataset.q] = el.value));
  $('#list').innerHTML = s.videos
    .map((v) => {
      const dls = s.downloads.filter((d) => d.video_id === v.id);
      const dlHtml = dls
        .map((d) =>
          d.state === 'done'
            ? `<div class="dl ok">Saved: ${esc(d.file)}</div>`
            : d.state === 'failed'
              ? `<div class="dl err">Failed: ${esc(d.error)}</div>`
              : `<div class="dl">Downloading… ${Math.round(d.progress * 100)} % (${d.size_mb} MB)</div>`
        )
        .join('');
      return `<div class="item" data-testid="video-${esc(v.id)}">
        <strong>${esc(v.page_title || 'Video')}</strong>
        <div class="meta">${esc(describe(v))}</div>
        ${v.can_download ? '' : `<div class="why">${esc(v.reason)}</div>`}
        <div class="row">
          ${v.can_download && v.qualities && v.qualities.length > 1 ? `<select data-q="${esc(v.id)}">${v.qualities.map((q) => `<option>${esc(q)}</option>`).join('')}</select>` : ''}
          <button data-id="${esc(v.id)}" ${v.can_download ? '' : 'disabled'}>Download</button>
        </div>
        ${dlHtml}
      </div>`;
    })
    .join('');
  document.querySelectorAll('select[data-q]').forEach((el) => {
    if (chosen[el.dataset.q]) el.value = chosen[el.dataset.q];
  });
}

$('#list').addEventListener('click', (e) => {
  const id = e.target.closest('button')?.dataset.id;
  if (!id) return;
  const select = document.querySelector(`select[data-q="${id}"]`);
  window.api.download(id, select ? select.value : undefined);
});

window.api.onState(render);
window.api.state().then(render);
