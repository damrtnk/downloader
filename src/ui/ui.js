const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

$('#bar').addEventListener('submit', (e) => {
  e.preventDefault();
  const url = $('#url').value.trim();
  if (url) window.api.navigate(url);
});

function describe(v) {
  const parts = [v.kind === 'hls' ? 'Stream (HLS)' : v.kind === 'dash' ? 'Stream (DASH)' : 'File'];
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
        <button data-id="${esc(v.id)}" ${v.can_download ? '' : 'disabled'}>Download</button>
        ${dlHtml}
      </div>`;
    })
    .join('');
}

$('#list').addEventListener('click', (e) => {
  const id = e.target.closest('button')?.dataset.id;
  if (id) window.api.download(id);
});

window.api.onState(render);
window.api.state().then(render);
