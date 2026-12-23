import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/**
 * How large the story canvas shows, against the size it has at rest. A panel
 * or the text mode makes it smaller for a while; the pieces of the story are
 * placed and sized in the pixels it has at rest, so they are shown by this
 * much, and stay over the same part of the picture.
 *
 * `shrunk` is whether something is taking its room.
 */
export function useStoryCanvasScale(
  containerRef: RefObject<HTMLElement | null>,
  shrunk: boolean,
): { scale: number; readScale: () => number } {
  const [scale, setScale] = useState(1);
  const latest = useRef(1);
  const restWidth = useRef(0);

  // Before it is painted: a picture may be taken as soon as a panel closes.
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      if (width === 0) return;
      if (!shrunk || restWidth.current === 0) restWidth.current = width;
      latest.current = width / restWidth.current;
      setScale(latest.current);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [containerRef, shrunk]);

  return { scale, readScale: useCallback(() => latest.current, []) };
}
