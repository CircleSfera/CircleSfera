const STORAGE_KEY = 'cs_cookie_consent';
const CHANGE_EVENT = 'cs:cookie-consent';

export type CookieConsentState = {
  necessary: true;
  analytics: boolean;
  updatedAt: string;
};

export function getCookieConsent(): CookieConsentState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CookieConsentState;
    if (parsed?.necessary !== true || typeof parsed.analytics !== 'boolean') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function persistCookieConsent(analytics: boolean): CookieConsentState {
  const state: CookieConsentState = {
    necessary: true,
    analytics,
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return state;
}

// Calls back each time a cookie choice is stored; returns the way to stop.
// What waits for the cookie banner to go (it sits where they would) listens
// here.
export function onCookieConsentChange(listener: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
}
