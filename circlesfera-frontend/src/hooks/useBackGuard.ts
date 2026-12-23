import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/** Marks the history entry a guard adds, among the ones of the router. */
const GUARD = 'backGuard';

/** How long a step forward is given to be taken. */
const FORWARD_MS = 200;

/** What answers the back button, the last one mounted first. */
const answers: { run: () => void }[] = [];
/** The router's key of the entry under the guard. */
let guarded: unknown;
let release: ReturnType<typeof setTimeout> | undefined;
/** Called once the guard's entry is stepped off on purpose. */
let steppedOff: (() => void) | null = null;
/** Set while a step back is being undone, until the guard is stood on again. */
let returning: {
  done: Promise<void>;
  arrive: () => void;
  end: () => void;
} | null = null;

const onGuard = () => Boolean(window.history.state?.[GUARD]);

/** Where the page is in the history, by the router's count; a guard is just after its screen. */
let place: number | undefined;
function readPlace(): number | undefined {
  const { idx } = window.history.state ?? {};
  if (typeof idx !== 'number') return undefined;
  return onGuard() ? idx + 0.5 : idx;
}

/** Keeps count of the screens gone on to, for `passOldGuards`. Goes within the router. */
export function HistoryPlace() {
  const location = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: each visit is another place
  useEffect(() => {
    place = readPlace();
  }, [location]);
  return null;
}

function addGuard() {
  guarded = window.history.state?.key;
  if (onGuard()) return;
  // The same address and router state: the router has nothing to learn.
  window.history.pushState({ ...window.history.state, [GUARD]: true }, '');
}

/**
 * Goes forward to the guard again, and then answers the back. The guard is not
 * added anew: a browser goes past an entry that added another with no tap on
 * it, and a second back in a row would leave with no question.
 */
function returnToGuard() {
  let resolve = () => {};
  const done = new Promise<void>((r) => {
    resolve = r;
  });
  const end = () => {
    clearTimeout(timer);
    returning = null;
    resolve();
  };
  const arrive = () => {
    end();
    // Another screen was gone to meanwhile.
    if (window.history.state?.key !== guarded) return;
    if (answers.length === 0) {
      void stepOffBackGuard();
      return;
    }
    addGuard();
    answers.at(-1)?.run();
  };
  // The guard may no longer be in the history.
  const timer = setTimeout(arrive, FORWARD_MS);
  returning = { done, arrive, end };
  window.history.forward();
}

/**
 * A step back off the guard is kept from the router, which would take it for
 * a visit to the screen and start it over. A jump further back leaves the
 * screen as usual.
 */
function onPopState(event: PopStateEvent) {
  if (returning) {
    if (event.state?.[GUARD]) {
      event.stopImmediatePropagation();
      returning.arrive();
      return;
    }
    // Gone somewhere else meanwhile.
    returning.end();
  }
  if (event.state?.[GUARD] || event.state?.key !== guarded) return;
  if (steppedOff) {
    event.stopImmediatePropagation();
    steppedOff();
    return;
  }
  if (answers.length === 0) return;
  event.stopImmediatePropagation();
  returnToGuard();
}

/**
 * Takes the guard's entry off the history, if it is there, so that what comes
 * next goes right after the screen itself. For leaving on purpose: once it is
 * done, going to another screen is a visit like any other.
 */
export function stepOffBackGuard(): Promise<void> {
  if (returning) return returning.done.then(stepOffBackGuard);
  if (!onGuard()) return Promise.resolve();
  // Its own set up too: a page loaded again on the guard knows neither.
  guarded = window.history.state?.key;
  window.addEventListener('popstate', onPopState, { capture: true });
  return new Promise((resolve) => {
    const before = steppedOff;
    steppedOff = () => {
      steppedOff = null;
      before?.();
      resolve();
    };
    if (!before) window.history.back();
  });
}

/**
 * Goes past the guards nobody holds any more: one the page was loaded again
 * on, or one left behind by a screen the person went on from and now comes
 * back to. It looks the same as the screen under it, so stopping on it, a
 * back would seem to do nothing. To be called once, before the router starts.
 * It lasts as long as the page; what it gives back stops it sooner.
 */
export function passOldGuards(): () => void {
  place = readPlace();
  let nothingAfter: ReturnType<typeof setTimeout> | undefined;
  const pass = (event: PopStateEvent) => {
    const from = place;
    place = readPlace();
    if (!event.state?.[GUARD] || answers.length > 0 || returning) return;
    event.stopImmediatePropagation();
    const goesForward =
      from !== undefined && place !== undefined && place > from;
    if (!goesForward) {
      window.history.back();
      return;
    }
    window.history.forward();
    // There may be nothing after it.
    clearTimeout(nothingAfter);
    nothingAfter = setTimeout(() => {
      if (onGuard() && answers.length === 0) window.history.back();
    }, FORWARD_MS);
  };
  window.addEventListener('popstate', pass, { capture: true });
  void stepOffBackGuard().then(() => {
    // One became active meanwhile.
    if (answers.length > 0) addGuard();
  });
  return () => {
    clearTimeout(nothingAfter);
    window.removeEventListener('popstate', pass, { capture: true });
  };
}

/**
 * While it is active, the back button (the browser's, or Android's, which
 * goes back in the same history) runs `onBack` instead of leaving with what is
 * half made. Of several at once, the last to become active answers: a panel
 * over a screen closes before the screen does.
 */
export function useBackGuard(onBack: () => void, active = true) {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });

  useEffect(() => {
    if (!active) return;
    const answer = { run: () => latest.current() };
    clearTimeout(release);
    window.addEventListener('popstate', onPopState, { capture: true });
    answers.push(answer);
    addGuard();
    return () => {
      answers.splice(answers.indexOf(answer), 1);
      if (answers.length > 0) return;
      // A moment later, so that a screen mounted again at once (as in
      // development) keeps the entry it has.
      release = setTimeout(async () => {
        await stepOffBackGuard();
        // One became active meanwhile.
        if (answers.length > 0) addGuard();
      }, 0);
    };
  }, [active]);
}
