import { useEffect, useRef } from 'react';
import { useTabLeftBehind } from '../utils/sharedSession';

/**
 * Does something the moment another tab changes whose the session is: what
 * sounds or listens here must not go on under the notice that covers the tab.
 */
export function useWhenLeftBehind(action: () => void) {
  const latest = useRef(action);
  latest.current = action;
  useEffect(
    () =>
      useTabLeftBehind.subscribe((state, before) => {
        if (state.now && !before.now) latest.current();
      }),
    [],
  );
}
