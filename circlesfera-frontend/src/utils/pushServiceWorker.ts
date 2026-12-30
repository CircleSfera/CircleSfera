import { type PushSubscribePayload, pushApi } from '../services/push.service';

export async function getExistingPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return (await navigator.serviceWorker.getRegistration()) ?? null;
  } catch {
    return null;
  }
}

// Goes up each time the browser's subscription is saved for a person.
let saves = 0;

export function noteBrowserPushSaved() {
  saves += 1;
}

// How long signing out, or turning push off, waits for it to be done.
const FORGET_WITHIN_MS = 3_000;

/**
 * Takes this browser off push: its subscription ends and, while there is a
 * session (`tellServer`), the server forgets it. The two go at once: when the
 * server cannot be told, it drops the subscription on its next notice, which
 * the push service answers is gone. Never fails nor takes long. Answers
 * whether the browser is left with no subscription.
 *
 * With `leaving` the person (User.id, null when not known) is signing out:
 * the notices still on the screen go too, and push comes back on when they
 * do, if the server says the subscription was theirs.
 */
export async function forgetBrowserPush(
  tellServer = true,
  leaving?: string | null,
): Promise<boolean> {
  let ended = false;
  const savesBefore = saves;
  const forget = async () => {
    const registration = await getExistingPushRegistration();
    if (!tellServer || leaving !== undefined) {
      void closeShownNotices(registration);
    }
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) {
      ended = true;
      return;
    }
    // Saved while the browser was slow to answer: it is that of someone who
    // came in after, not the one to end.
    if (saves !== savesBefore) return;
    const told = tellServer
      ? pushApi
          .unsubscribe(subscription.endpoint)
          .then(({ data }) => {
            if (leaving && data?.count) setBrowserPushWanted(leaving, true);
          })
          .catch(() => undefined)
      : undefined;
    try {
      await subscription.unsubscribe();
      ended = true;
    } finally {
      await told;
    }
  };
  let limit: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    forget().catch(() => undefined),
    new Promise((resolve) => {
      limit = setTimeout(resolve, FORGET_WITHIN_MS);
    }),
  ]);
  clearTimeout(limit);
  return ended;
}

// The notices of a person who is gone say who wrote to them.
async function closeShownNotices(
  registration: ServiceWorkerRegistration | null,
): Promise<void> {
  try {
    for (const notice of (await registration?.getNotifications()) ?? []) {
      notice.close();
    }
  } catch {
    // A browser that cannot list them keeps them.
  }
}

// Set while a person (User.id) wants push on this browser. Signing out ends
// the browser's subscription; this turns it on again when they come back, and
// for nobody else who uses the browser.
const WANTED = 'cs_browser_push_on:';

export function browserPushWanted(account: string | null): boolean {
  if (!account) return false;
  try {
    return localStorage.getItem(WANTED + account) === '1';
  } catch {
    return false;
  }
}

/**
 * Notes whether a person wants push on this browser. When it is turned off and
 * who by is not known (someone acting as a Profile of a team), it is turned
 * off for everyone: it never comes back against a person's choice.
 */
export function setBrowserPushWanted(account: string | null, wanted: boolean) {
  try {
    if (account) {
      if (wanted) localStorage.setItem(WANTED + account, '1');
      else localStorage.removeItem(WANTED + account);
    } else if (!wanted) {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(WANTED)) localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage may be unavailable; push is then turned on again by hand.
  }
}

export function urlBase64ToUint8Array(
  base64String: string,
): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function toPushSubscribePayload(
  subscription: PushSubscription,
): PushSubscribePayload {
  const json = subscription.toJSON();
  const endpoint = json.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;

  if (!endpoint || !p256dh || !auth) {
    throw new Error('INVALID_PUSH_SUBSCRIPTION');
  }

  // Strip browser extras such as expirationTime — the API DTO forbids
  // Non-whitelisted fields.
  return { endpoint, keys: { p256dh, auth } };
}
