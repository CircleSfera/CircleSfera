/**
 * A page the browser kept as it was and shows again (Back) may be from before
 * the session changed on a page opened after it: someone else signed in, the
 * Profile was switched, or the person signed out. It is loaded again then, as
 * what it holds is no longer theirs to see.
 *
 * `storageKey` is where the session is remembered, and `whose` says whose a
 * remembered state is, or `null` when it is nobody's.
 */
export function reloadKeptPageOfAnother<State>(
  storageKey: string,
  current: () => State,
  whose: (state: Partial<State>) => string | null,
): void {
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    let remembered: Partial<State>;
    try {
      const stored = localStorage.getItem(storageKey);
      remembered = (stored && JSON.parse(stored).state) || {};
    } catch {
      // Nothing can be read, so nothing says it is someone else's.
      return;
    }
    if (whose(remembered) !== whose(current())) window.location.reload();
  });
}
