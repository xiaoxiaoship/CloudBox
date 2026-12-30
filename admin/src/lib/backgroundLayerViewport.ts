/**
 * Keep the personalization background layer aligned with the scrollable
 * viewport. The layer is fixed and at least as large as the minimum app
 * window: normal content scrolling must not move it, while scrolling needed to
 * reveal the minimum window when the browser is smaller must translate it.
 */
export function installBackgroundLayerViewportSync(layerId: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const layer = document.getElementById(layerId);
  if (layer === null) return;
  if (layer.dataset.appearanceViewportSync === 'true') return;
  layer.dataset.appearanceViewportSync = 'true';

  let frame = 0;
  const update = (): void => {
    frame = 0;
    const root = document.documentElement;
    const scrolling = document.scrollingElement ?? root;
    const overflowX = Math.max(0, layer.offsetWidth - root.clientWidth);
    const overflowY = Math.max(0, layer.offsetHeight - root.clientHeight);
    const offsetX = Math.min(Math.max(scrolling.scrollLeft, 0), overflowX);
    const offsetY = Math.min(Math.max(scrolling.scrollTop, 0), overflowY);
    layer.style.transform = offsetX === 0 && offsetY === 0
      ? ''
      : `translate3d(${-offsetX}px, ${-offsetY}px, 0)`;
  };
  const schedule = (): void => {
    if (frame !== 0) return;
    frame = window.requestAnimationFrame(update);
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  update();
}
