import { type RefObject, useEffect } from 'react';

// How long half of an ad must be on screen, without a pause, to be seen.
const SEEN_AFTER_MS = 1000;

// Calls back once half of the element has been on screen for a second, with
// the page in front. Not while there is no ad, and again for another ad shown
// in the same place.
export function useAdSeen(
  element: RefObject<HTMLElement | null>,
  adId: string | undefined,
  onSeen: (adId: string) => void,
) {
  useEffect(() => {
    if (!adId || !element.current) return;
    let halfOnScreen = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const count = () => {
      clearTimeout(timer);
      if (halfOnScreen && document.visibilityState === 'visible') {
        timer = setTimeout(() => onSeen(adId), SEEN_AFTER_MS);
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        const half = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.5;
        if (half === halfOnScreen) return;
        halfOnScreen = half;
        count();
      },
      { threshold: 0.5 },
    );
    observer.observe(element.current);
    document.addEventListener('visibilitychange', count);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', count);
    };
  }, [element, adId, onSeen]);
}
