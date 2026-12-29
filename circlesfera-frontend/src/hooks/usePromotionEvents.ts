import { type RefObject, useCallback, useEffect, useRef } from 'react';
import { creatorApi } from '../services';
import { tellOnceADay } from '../utils/tellOnceADay';

// How much of what is promoted has to be on screen to count as shown.
export const PROMOTION_SHOWN_AT = 0.3;
// What rounding may take from the part a browser reports: one told of a little
// less than what it was asked for would not be told again.
const ROUNDING = 0.001;

// Whether enough of it is on screen. Some browsers say of an element that it
// is on screen as soon as any of it is, whatever part they were asked for.
export const isPromotionShown = (entry: IntersectionObserverEntry) =>
  entry.isIntersecting &&
  entry.intersectionRatio >= PROMOTION_SHOWN_AT - ROUNDING;

// What was told of each promotion shown in one place: going back to one of
// them tells nothing again.
type Told = Map<string, RefObject<string | null>>;

function tellOnce(
  told: Told,
  promotionId: string,
  tell: (id: string) => Promise<unknown>,
) {
  const mark = told.get(promotionId) ?? { current: null };
  told.set(promotionId, mark);
  tellOnceADay(mark, promotionId, tell);
}

// Gives what tells the server that a promoted post or story was shown, and
// that the person opened it, its author or a link of it. Nothing is told where
// there is no promotion.
export function usePromotionEvents(promotionId: string | undefined) {
  const shown = useRef<Told>(new Map());
  const opened = useRef<Told>(new Map());
  const recordShown = useCallback(() => {
    if (!promotionId) return;
    tellOnce(shown.current, promotionId, creatorApi.recordPromotionView);
  }, [promotionId]);
  const recordOpened = useCallback(() => {
    if (!promotionId) return;
    tellOnce(opened.current, promotionId, creatorApi.recordPromotionClick);
  }, [promotionId]);
  return { recordShown, recordOpened };
}

// The same of what is promoted in an element that shows nothing else to
// measure: it is told as shown once enough of it is on screen.
export function useShownPromotion(
  element: RefObject<HTMLElement | null>,
  promotionId: string | undefined,
) {
  const { recordShown, recordOpened } = usePromotionEvents(promotionId);
  useEffect(() => {
    if (!promotionId || !element.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(isPromotionShown)) recordShown();
      },
      { threshold: PROMOTION_SHOWN_AT },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element, promotionId, recordShown]);
  return recordOpened;
}
