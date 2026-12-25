import type { ShownAd } from '@circlesfera/shared';
import { type RefObject, useCallback, useRef } from 'react';
import { placementsApi } from '../services/placements.service';
import { tellOnceADay } from '../utils/tellOnceADay';
import { useAdSeen } from './useAdSeen';

// Tells the server that the ad shown in an element was seen, and gives what
// tells that it was opened. Nothing is told where there is no ad.
export function useAdEvents(
  element: RefObject<HTMLElement | null>,
  ad: ShownAd | undefined,
) {
  const seen = useRef<string | null>(null);
  const opened = useRef<string | null>(null);
  const placement = ad?.placement;
  const tellSeen = useCallback(
    (adId: string) => {
      if (!placement) return;
      tellOnceADay(seen, adId, (id) => placementsApi.seen(id, placement));
    },
    [placement],
  );
  useAdSeen(element, ad?.id, tellSeen);
  return useCallback(() => {
    if (!ad) return;
    tellOnceADay(opened, ad.id, (id) => placementsApi.opened(id, ad.placement));
  }, [ad]);
}
