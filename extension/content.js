// Collect heavy graphical assets on the page and swap in optimized versions.
function collectAssets() {
  const out = [];
  document.querySelectorAll('img').forEach((img) => {
    const src = img.currentSrc || img.src;
    if (src && /^https?:/.test(src)) out.push({ url: src, type: 'image', width: img.naturalWidth || img.width });
  });
  document.querySelectorAll('a[href$=".glb"], a[href$=".gltf"], model-viewer[src]').forEach((el) => {
    const src = el.href || el.getAttribute('src');
    if (src) out.push({ url: new URL(src, location.href).href, type: 'glb' });
  });
  return [...new Map(out.map(a => [a.url, a])).values()];
}
function swapOptimized(map) {
  let swapped = 0;
  document.querySelectorAll('img').forEach((img) => {
    const src = img.currentSrc || img.src;
    if (map[src]) { img.srcset = ''; img.src = map[src]; swapped++; }
  });
  return swapped;
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'collect') sendResponse({ assets: collectAssets(), pageUrl: location.href });
  if (msg.type === 'swap') sendResponse({ swapped: swapOptimized(msg.map || {}) });
  return true;
});
