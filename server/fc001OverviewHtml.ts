import type { Fc001Overview } from './fc001OverviewManifest.ts'

// The regular client owns all interaction and detail images. Keep this small,
// inert layer outside React, and discard it when the stage takes over.
const paint = `
(() => {
  const layer = document.getElementById('fc001-overview');
  const frames = JSON.parse(layer.nextElementSibling.textContent);
  layer.nextElementSibling.remove();
  const root = document.getElementById('root');
  const locationAtOpen = location.href;
  const image = new Image();
  const ctx = layer.getContext('2d');
  const left = Math.min(...frames.map(([, x]) => x));
  const top = Math.min(...frames.map(([, , y]) => y));
  const width = Math.max(...frames.map(([, x, , w]) => x + w)) - left;
  const height = Math.max(...frames.map(([, , y, , h]) => y + h)) - top;

  function draw() {
    if (!layer.isConnected || !ctx) return;
    const w = layer.clientWidth, h = layer.clientHeight;
    const scale = Math.min(w / width, h / height, 1) * .88;
    const ratio = devicePixelRatio;
    layer.width = Math.ceil(w * ratio);
    layer.height = Math.ceil(h * ratio);
    ctx.scale(ratio, ratio);
    const dx = (w - width * scale) / 2, dy = (h - height * scale) / 2;
    frames.forEach(([, x, y, fw, fh], i) => {
      ctx.drawImage(image, i % 9 * 28, Math.floor(i / 9) * 61, 28, 61,
        dx + (x - left) * scale, dy + (y - top) * scale, fw * scale, fh * scale);
    });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!layer.isConnected || layer.dataset.painted) return;
      performance.mark('fc001-overview-painted');
      layer.dataset.painted = String(frames.length);
    }));
  }

  function remove() {
    layer.remove();
    observer.disconnect();
    window.removeEventListener('resize', draw);
    window.removeEventListener('pagehide', remove);
    window.removeEventListener('popstate', remove);
  }

  const observer = new MutationObserver(() => {
    if (location.href !== locationAtOpen || root.querySelector('[data-mount-surface], [data-slot="auth-screen"]'))
      remove();
  });
  observer.observe(root, { childList: true, subtree: true });
  window.addEventListener('pagehide', remove);
  window.addEventListener('popstate', remove);
  image.src = layer.dataset.sheet;
  delete layer.dataset.sheet;
  image.decode().then(() => {
    if (!layer.isConnected) return;
    draw();
    window.addEventListener('resize', draw);
  }, remove);
})();
`

export function insertFc001Overview(html: string, overview: Fc001Overview): string {
  const map = JSON.stringify(
    overview.frames.map(({ id, x, y, width, height }) => [id, x, y, width, height]),
  ).replaceAll('<', '\\u003c')
  const layer = `<canvas id="fc001-overview" aria-hidden="true" style="position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:1" data-sheet="data:image/webp;base64,${overview.image}"></canvas>`
  return html.replace(
    '<div id="root"></div>',
    () => `<div id="root"></div>${layer}<script type="application/json">${map}</script><script>${paint}</script>`,
  )
}
