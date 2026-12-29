// After a deploy, a tab opened earlier asks for pieces of the app that no
// longer exist. Loading the page again gets the new ones. It is done once
// per tab and minute, so a piece that really is missing cannot loop, and
// never without a connection, when the page would not come back.
const RELOAD_KEY = 'cs_stale_build_reload';
const RELOAD_WINDOW_MS = 60_000;

export function reloadOnceForStaleBuild(
  // Read inside the try: a browser that blocks storage throws on access.
  getStorage: () => Pick<Storage, 'getItem' | 'setItem'> = () =>
    window.sessionStorage,
  reload: () => void = () => window.location.reload(),
  now: number = Date.now(),
): boolean {
  if (!navigator.onLine) return false;
  try {
    const storage = getStorage();
    const last = Number(storage.getItem(RELOAD_KEY) ?? 0);
    if (now - last < RELOAD_WINDOW_MS) return false;
    storage.setItem(RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}

/**
 * Whether the error is of a piece of the app that could not be downloaded, as
 * each browser words it. React keeps that failure: only loading the page
 * again asks for the piece once more.
 */
export function isFailedDownload(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|importing a module script failed|unable to preload css/i.test(
      error.message,
    )
  );
}

export function watchForStaleBuild(target: Window = window): void {
  target.addEventListener('vite:preloadError', (event) => {
    if (reloadOnceForStaleBuild()) event.preventDefault();
  });
}
