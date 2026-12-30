import { useEffect, useRef, useState, type RefObject } from 'react';

export interface FloatingAvoidanceOptions {
  /** Selector for other fixed/floating components that should not overlap this one. */
  selector: string;
  enabled?: boolean;
  gap?: number;
}

/**
 * Returns a bottom margin offset for a fixed floating component. The offset is
 * zero unless its real DOM rectangle overlaps another registered component,
 * then it lifts just enough to clear the obstacle(s). This deliberately uses
 * layout geometry instead of app state such as "music is open".
 */
export function useFloatingAvoidance<T extends HTMLElement>(
  ref: RefObject<T | null>,
  options: FloatingAvoidanceOptions,
): number {
  const { selector, enabled = true, gap = 8 } = options;
  const [offset, setOffset] = useState(0);
  const offsetRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      offsetRef.current = 0;
      setOffset(0);
      return;
    }

    let frame = 0;
    let disposed = false;

    const measure = (): void => {
      if (disposed) return;
      const element = ref.current;
      if (element === null) {
        if (offsetRef.current !== 0) {
          offsetRef.current = 0;
          setOffset(0);
        }
        return;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const previous = offsetRef.current;
      // The element may already be lifted by the previous offset; work in the
      // unshifted coordinate space so repeated observations do not accumulate.
      const base = {
        left: rect.left,
        right: rect.right,
        top: rect.top + previous,
        bottom: rect.bottom + previous,
      };
      const obstacles: DOMRect[] = [];
      for (const node of document.querySelectorAll<HTMLElement>(selector)) {
        if (node === element || node.contains(element) || element.contains(node)) continue;
        // Hidden entries must not keep acting as collision bodies. This covers
        // both display/visibility hiding and accessibility/inert hiding left
        // behind by floating controls such as the AI assistant entry.
        const hiddenByTree = node.hidden
          || node.closest('[hidden], [aria-hidden="true"], [inert]') !== null;
        if (hiddenByTree) continue;
        const style = window.getComputedStyle(node);
        if (
          style.display === 'none'
          || style.visibility === 'hidden'
          || style.visibility === 'collapse'
          || style.pointerEvents === 'none'
          || style.contentVisibility === 'hidden'
          || Number(style.opacity) === 0
        ) continue;
        const other = node.getBoundingClientRect();
        if (other.width > 0 && other.height > 0) obstacles.push(other);
      }

      let next = 0;
      for (let iteration = 0; iteration <= obstacles.length; iteration += 1) {
        let lift = 0;
        for (const obstacle of obstacles) {
          const top = base.top - next;
          const bottom = base.bottom - next;
          const overlapsHorizontally = base.left < obstacle.right && base.right > obstacle.left;
          const overlapsVertically = top < obstacle.bottom && bottom > obstacle.top;
          if (overlapsHorizontally && overlapsVertically) {
            lift = Math.max(lift, bottom - obstacle.top + gap);
          }
        }
        if (lift <= 0.5) break;
        next += lift;
      }
      // Never lift a panel above the viewport; on narrow phones the audio
      // player and task panel can leave no room to fully clear each other.
      next = Math.min(next, Math.max(0, base.top - 8));
      const rounded = Math.round(next);
      if (Math.abs(rounded - previous) > 0.5) {
        offsetRef.current = rounded;
        setOffset(rounded);
      } else if (previous !== rounded) {
        offsetRef.current = rounded;
      }
    };

    const schedule = (): void => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };

    const resizeObserver = new ResizeObserver(schedule);
    if (ref.current !== null) resizeObserver.observe(ref.current);
    const mutationObserver = new MutationObserver(schedule);
    mutationObserver.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    document.addEventListener('transitionend', schedule, true);
    // Fallback for browser layout changes that do not emit resize/transition.
    const interval = window.setInterval(schedule, 500);
    schedule();

    return () => {
      disposed = true;
      if (frame !== 0) window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('transitionend', schedule, true);
      window.clearInterval(interval);
    };
  }, [enabled, gap, ref, selector]);

  return offset;
}
