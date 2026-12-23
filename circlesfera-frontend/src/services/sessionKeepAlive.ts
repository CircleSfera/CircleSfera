import { type RenewalPath, renewSession } from './api';
import { msUntilRenewalDue, renewalStorageKey } from './sessionFreshness';

// After a renewal that failed for a reason other than the session itself
// (no connection, the server busy), the next try waits this long, unless
// the person comes back to the tab or the connection returns first.
export const RETRY_AFTER_FAILURE_MS = 60_000;

// The first tries after a renewal with no answer come sooner. The server may
// have renewed the session and the answer been lost: it takes the token it
// replaced again only for half a minute, and later as a stolen one. Nothing
// tells which of the tries it was, so they come soon again after each longer
// wait, and when the connection or the person comes back.
export const RETRY_LOST_ANSWER_MS = [5_000, 10_000];

// Never two renewals closer than this from the timer, whatever the record
// of the last one says.
const MIN_GAP_MS = 30_000;

// Keeps the session's access cookie valid while the tab is in view, so the
// files of the page (every one needs a session) keep loading between the
// app's own requests. The cookie is renewed a little before it runs out and
// at once when the tab comes back in view, regains focus or the connection
// returns after it may have run out. Hidden, the tab renews nothing.
// A renewal the server refuses as unauthorized (the session ended) calls
// `onExpired` and stops. Returns the function that stops it.
export function keepSessionFresh(
  path: RenewalPath,
  onExpired: () => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let unanswered = 0;
  let renewing = false;

  const inView = () => document.visibilityState === 'visible';

  const schedule = (delay = msUntilRenewalDue(path)) => {
    clearTimeout(timer);
    timer = undefined;
    if (stopped || !inView()) return;
    timer = setTimeout(renewIfDue, delay);
  };

  const renewIfDue = async () => {
    timer = undefined;
    // One under way says itself when the next is due.
    if (stopped || !inView() || renewing) return;
    // Another tab may have renewed it meanwhile.
    if (msUntilRenewalDue(path) > 0) {
      schedule();
      return;
    }
    renewing = true;
    try {
      // The same renewal the requests share, never a second one beside it;
      // checked again once its turn comes, as another tab may renew first,
      // or this tab be hidden or stopped while it waited.
      await renewSession(path, {
        onlyIf: () => !stopped && inView() && msUntilRenewalDue(path) === 0,
      });
    } catch (error) {
      renewing = false;
      if (stopped) return;
      const status = (error as { response?: { status?: number } })?.response
        ?.status;
      if (status === 401) {
        stop();
        onExpired();
        return;
      }
      // One the server itself refused (too many tries) renewed nothing.
      const mayHaveRenewed = !status || status >= 500;
      const soon = mayHaveRenewed
        ? RETRY_LOST_ANSWER_MS[unanswered]
        : undefined;
      unanswered = soon ? unanswered + 1 : 0;
      schedule(soon ?? RETRY_AFTER_FAILURE_MS);
      return;
    }
    renewing = false;
    unanswered = 0;
    schedule(Math.max(msUntilRenewalDue(path), MIN_GAP_MS));
  };

  const wake = () => {
    unanswered = 0;
    schedule();
  };
  // A record removed by another tab means it signed out: this tab stops
  // keeping the session fresh, as renewing could set a session cookie again
  // after the sign-out cleared it.
  const renewedElsewhere = (event: StorageEvent) => {
    if (event.key !== renewalStorageKey(path)) return;
    if (event.newValue === null) stop();
    else schedule();
  };

  document.addEventListener('visibilitychange', wake);
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  window.addEventListener('storage', renewedElsewhere);

  function stop() {
    stopped = true;
    clearTimeout(timer);
    timer = undefined;
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('focus', wake);
    window.removeEventListener('online', wake);
    window.removeEventListener('storage', renewedElsewhere);
  }

  schedule();
  return stop;
}
