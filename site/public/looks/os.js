// Marks the download that fits the visitor's system (data-os on the links),
// so a look can point at it. Reads only the browser's own report; no request.
(() => {
  const ua = navigator.userAgent;
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  let os = null;
  if (/Win/i.test(platform) || /Windows/i.test(ua)) os = 'windows';
  else if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) os = /iPhone|iPad/.test(ua) ? null : 'macos';
  else if (/Linux/i.test(platform) && !/Android/i.test(ua)) os = 'linux';
  if (!os) return;
  document.documentElement.dataset.os = os;
  for (const a of document.querySelectorAll(`[data-os="${os}"]`)) a.classList.add('yours');
})();
