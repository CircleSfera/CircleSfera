import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';

type Ask = (leave: () => void) => void;

/** The screen that asks before it is left, when there is one. */
let asking: Ask | null = null;

/**
 * Leaves the screen, or has it ask first when it holds something half made.
 * For what leaves without being a link: a menu, a shortcut, logging out.
 */
export function leaveScreen(leave: () => void) {
  if (asking) asking(leave);
  else leave();
}

/** The address inside the app a click on a link leads to, if it does. */
function appAddress(event: MouseEvent): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  // Opened in another tab, this screen stays.
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return null;
  }
  const link = (event.target as Element | null)?.closest?.('a[href]');
  if (!(link instanceof HTMLAnchorElement)) return null;
  if (link.hasAttribute('download')) return null;
  if (link.target && link.target !== '_self') return null;
  const to = new URL(link.href);
  const here = window.location;
  if (to.origin !== here.origin) return null;
  // A place on this same screen.
  if (to.pathname === here.pathname && to.search === here.search) return null;
  return `${to.pathname}${to.search}${to.hash}`;
}

/**
 * While it is active, a link of the app (the sidebar's, any other's) and what
 * goes through `leaveScreen` call `ask` with the way to leave, instead of
 * leaving with what is half made.
 */
export function useLeaveGuard(active: boolean, ask: Ask) {
  const navigate = useNavigate();
  const latest = useRef({ ask, navigate });
  useEffect(() => {
    latest.current = { ask, navigate };
  });

  useEffect(() => {
    if (!active) return;
    const current: Ask = (leave) => latest.current.ask(leave);
    asking = current;
    // Before the link's own click, which does nothing once this one is taken.
    const onClick = (event: MouseEvent) => {
      const to = appAddress(event);
      if (to === null) return;
      event.preventDefault();
      current(() => latest.current.navigate(to));
    };
    document.addEventListener('click', onClick, { capture: true });
    return () => {
      if (asking === current) asking = null;
      document.removeEventListener('click', onClick, { capture: true });
    };
  }, [active]);
}

/**
 * While it is active, closing the tab or loading the page again asks first,
 * in the browser's own words. What can only be told at that moment, as
 * whether anything is drawn, is given as a question.
 */
export function useUnloadGuard(active: boolean | (() => boolean)) {
  const latest = useRef(active);
  useEffect(() => {
    latest.current = active;
  });

  const listens = active !== false;
  useEffect(() => {
    if (!listens) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const asks = latest.current;
      if (typeof asks === 'function' && !asks()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [listens]);
}
