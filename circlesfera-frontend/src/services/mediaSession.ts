import { useAdminAuthStore } from '../stores/adminAuthStore';
import { useAuthStore } from '../stores/authStore';
import { isStaffHost } from '../utils/adminPanel';
import { isRenewing, type RenewalPath, renewSession } from './api';
import { lastRenewedAt, msUntilRenewalDue } from './sessionFreshness';

// A renewal this recent may have ended after a file was asked for with the
// cookie it replaced: that file is asked for again without renewing.
const JUST_RENEWED_MS = 30_000;

// A stored file: under /uploads/, on the app's own address or the API's
// (the same one in production; another port in development). Every such
// file needs a session; files anywhere else (a CDN) are not this app's. A
// granted address (/uploads/g/..., the native apps') needs none: it carries
// its own grant, and a session renewal does nothing for it.
export function isUploadsAddress(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url, window.location.href);
    if (
      !parsed.pathname.startsWith('/uploads/') ||
      parsed.pathname.startsWith('/uploads/g/')
    ) {
      return false;
    }
    const api = new URL(
      import.meta.env.VITE_API_URL || 'http://localhost:3000',
      window.location.href,
    );
    return (
      parsed.origin === window.location.origin || parsed.origin === api.origin
    );
  } catch {
    return false;
  }
}

// A stored file was refused. Its session may have run out between the app's
// own requests: renews it, sharing the renewal every request uses, and says
// whether asking for the file again can help. It cannot when no one is
// signed in, when the session cannot be renewed, or when the session is
// known to be valid (the file is refused by its own rules, or missing).
// A failed renewal signs no one out here: the next request of the app does.
export async function renewSessionForMedia(): Promise<boolean> {
  const staff = isStaffHost();
  const path: RenewalPath = staff ? '/admin-auth/refresh' : '/auth/refresh';
  const signedIn = staff
    ? useAdminAuthStore.getState().isAuthenticated
    : useAuthStore.getState().isAuthenticated;
  if (!signedIn) return false;

  if (!isRenewing(path) && msUntilRenewalDue(path) > 0) {
    const renewedAt = lastRenewedAt(path);
    return renewedAt !== null && Date.now() - renewedAt < JUST_RENEWED_MS;
  }
  try {
    await renewSession(path);
    return true;
  } catch {
    return false;
  }
}

type MediaElement = HTMLImageElement | HTMLMediaElement;

// The elements already asked for again. One more try per element until it
// loads: a file refused again after it is not asked for a third time, an
// element with several sources that all fail is not tried in turn for each,
// and a load clears the mark, so a later failure gets its own try.
const retried = new WeakSet<Element>();

// What an element is set to show: compared across the renewal, so a failure
// of what it showed before never reloads what it shows now.
function sourcesOf(element: MediaElement): string {
  if (element instanceof HTMLImageElement) {
    return `${element.getAttribute('src')}\n${element.getAttribute('srcset')}`;
  }
  const sources = Array.from(element.querySelectorAll('source'), (source) =>
    source.getAttribute('src'),
  );
  return [element.getAttribute('src'), ...sources].join('\n');
}

function failedMedia(
  target: EventTarget | null,
): { element: MediaElement; src: string } | null {
  if (target instanceof HTMLImageElement) {
    return { element: target, src: target.currentSrc || target.src };
  }
  if (target instanceof HTMLMediaElement) {
    return { element: target, src: target.currentSrc || target.src };
  }
  if (
    target instanceof HTMLSourceElement &&
    target.parentElement instanceof HTMLMediaElement
  ) {
    return { element: target.parentElement, src: target.src };
  }
  return null;
}

// Asks for the same address again, with no query added, so the browser's
// and the server's caches keep working. A video goes on from where it was.
function loadAgain(element: MediaElement): void {
  if (element instanceof HTMLImageElement) {
    const srcset = element.getAttribute('srcset');
    if (srcset !== null) element.setAttribute('srcset', srcset);
    const src = element.getAttribute('src');
    if (src !== null) element.setAttribute('src', src);
    return;
  }
  const time = element.currentTime;
  const playing = !element.paused;
  element.load();
  if (time > 0) {
    element.addEventListener(
      'loadedmetadata',
      () => {
        element.currentTime = time;
      },
      { once: true },
    );
  }
  if (playing) void element.play()?.catch(() => {});
}

function onMediaError(event: Event): void {
  const failed = failedMedia(event.target);
  if (!failed || !isUploadsAddress(failed.src)) return;
  const { element } = failed;
  if (retried.has(element)) return;
  retried.add(element);
  const shown = sourcesOf(element);
  void renewSessionForMedia().then((renew) => {
    if (renew && element.isConnected && sourcesOf(element) === shown) {
      loadAgain(element);
    }
  });
}

function onMediaLoaded(event: Event): void {
  if (event.target instanceof Element) retried.delete(event.target);
}

// Watches every image, video and audio of the page from one place: an error
// or a load of a media element does not bubble, but the document sees it on
// the way down (a load never reaches the window). Returns the function that
// stops watching.
export function retryMediaAfterRenewal(
  target: Document = document,
): () => void {
  target.addEventListener('error', onMediaError, true);
  target.addEventListener('load', onMediaLoaded, true);
  target.addEventListener('loadeddata', onMediaLoaded, true);
  return () => {
    target.removeEventListener('error', onMediaError, true);
    target.removeEventListener('load', onMediaLoaded, true);
    target.removeEventListener('loadeddata', onMediaLoaded, true);
  };
}
