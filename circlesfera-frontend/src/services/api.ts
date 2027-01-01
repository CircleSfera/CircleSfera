import type {
  AxiosInstance,
  AxiosRequestConfig,
  InternalAxiosRequestConfig,
} from 'axios';
import axios from 'axios';
import i18n from '../i18n';
import { notifyActionLimit } from '../utils/actionLimit';
import { isStaffHost } from '../utils/adminPanel';
import { apiErrorStatus } from '../utils/apiErrorMessage';
import { handleApiError } from '../utils/apiUtils';
import { signInPathFor } from '../utils/returnPath';
import { isLeftBehind } from '../utils/sharedSession';
import { sendRenewal } from './renewalRequest';
import {
  isSessionOver,
  markSessionRenewed,
  type RenewalPath,
  unansweredRenewal,
} from './sessionFreshness';

declare module 'axios' {
  interface AxiosRequestConfig {
    // Not sent again after a renewal: it already was, or renews by itself.
    _retry?: boolean;
  }
}

/**
 * What a tab left behind still sends: signing out, which is of all of them,
 * and the end of its live, which the server ends only for its own host.
 */
const SENT_WHEN_LEFT = ['/auth/', '/live/end'];

// In production, this should be https://circlesfera.com/api/v1
// In development, it defaults to localhost:3000
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';

// The pages where a person signs in or creates an account: a session that
// cannot be renewed there sends no one anywhere. Every other page under
// /accounts (the account settings) needs a session like the rest of the app.
const SIGN_IN_PAGES = new Set([
  '/accounts/login',
  '/accounts/signup',
  '/accounts/emailsignup',
]);

/**
 * What a session that is still good is refused with a 401 for: a wrong
 * current password (changing it), a passkey that does not confirm the person,
 * and the pass of the appeal form of the sign-in page, once it ran out.
 */
const REFUSED_FOR_WHAT_WAS_SENT: ReadonlySet<unknown> = new Set([
  'CURRENT_PASSWORD_INCORRECT',
  'PASSKEY_REFUSED',
  'APPEAL_FORM_EXPIRED',
]);

export type { RenewalPath };

// One session renewal at a time. Each renewal replaces the refresh cookie,
// and the server takes a second use of the old one as theft and ends every
// session of that sign-in (auth-sessions.service refresh, "reuse detected"). So the
// requests that fail together and the live connection share one renewal, and
// other tabs wait for it (Web Locks), then renew with the cookie it set.
// `forced` is set once a caller that must have a renewal (a refused request)
// joins: the renewal then happens whatever its first caller's check says.
interface Renewal {
  promise: Promise<void>;
  forced: boolean;
}
const renewals = new Map<RenewalPath, Renewal>();
// A change of what the session is, under way in this tab.
const changes = new Map<RenewalPath, Promise<unknown>>();

// A connection that is dead is given up on, and the token asked for again.
const CSRF_TIMEOUT_MS = 20_000;

// A renewed session gets a new CSRF token on the next write.
let forgetCsrfToken: () => void = () => {};

// With `onlyIf`, a renewal ahead of time is checked again once its turn
// comes, inside the lock: it does nothing when the check no longer holds
// (another tab has just renewed the session, or the one that asked no longer
// wants it), unless a caller without a check joined it meanwhile. A request
// the server refused always renews. A renewal that does nothing hands its
// place over at once, so no later caller takes it as done.
export function renewSession(
  path: RenewalPath,
  { onlyIf }: { onlyIf?: () => boolean } = {},
): Promise<void> {
  const pending = renewals.get(path);
  if (pending) {
    if (!onlyIf) pending.forced = true;
    return pending.promise;
  }

  const entry: Renewal = { promise: Promise.resolve(), forced: !onlyIf };
  const renew = async () => {
    if (!entry.forced && onlyIf && !onlyIf()) {
      if (renewals.get(path) === entry) renewals.delete(path);
      return;
    }
    await sendRenewal(API_URL, path);
    markSessionRenewed(path);
    forgetCsrfToken();
  };
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  renewals.set(path, entry);
  const change = changes.get(path);
  const inTurn = () => (change ? change.then(renew) : renew());
  entry.promise = (
    locks?.request ? locks.request(`circlesfera:renew${path}`, renew) : inTurn()
  ).finally(() => {
    if (renewals.get(path) === entry) renewals.delete(path);
  });
  return entry.promise;
}

// Runs `change` with no renewal of the session under way in any tab: the
// first of a session's tokens to be used withdraws the rest, so a renewal
// that crossed it would withdraw the one just given.
async function betweenRenewals<T>(
  path: RenewalPath,
  change: () => Promise<T>,
): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks?.request) return locks.request(`circlesfera:renew${path}`, change);
  await renewals.get(path)?.promise.catch(() => {});
  const before = changes.get(path);
  const changing = before ? before.then(change) : change();
  const settled = changing
    .catch(() => {})
    .then(() => {
      if (changes.get(path) === settled) changes.delete(path);
    });
  changes.set(path, settled);
  try {
    return await changing;
  } finally {
    await settled;
  }
}

// Sends what gives the session another token (a change of Profile). Refused
// for a session to be renewed first, it is renewed here and sent once more:
// the client's own renewal would wait for the turn this request holds. So it
// is when a renewal has no answer yet: that one may still be on its way, and
// done after the change it would withdraw what the change gives.
export async function changeSession<T>(
  path: RenewalPath,
  send: (config: AxiosRequestConfig) => Promise<T>,
): Promise<T> {
  const change = () => betweenRenewals(path, () => send({ _retry: true }));
  const renew = async (onlyIf?: () => boolean) => {
    try {
      await renewSession(path, { onlyIf });
    } catch (error) {
      if (isSessionOver(error)) signInAgain();
      throw error;
    }
  };
  const unanswered = () => unansweredRenewal(path) !== null;
  if (unanswered()) await renew(unanswered);
  try {
    return await change();
  } catch (error) {
    if (apiErrorStatus(error) !== 401) throw error;
  }
  await renew();
  return change();
}

// Whether a renewal of this session is on its way in this tab.
export function isRenewing(path: RenewalPath): boolean {
  return renewals.has(path);
}

// The participant's session cannot be renewed: signed out, then to sign in
// and back to the page it ran out on (the same rules as AuthGuard). The
// sign-out the event starts ends on the same address, so whichever
// navigation wins keeps it. On a sign-in page it sends no one anywhere.
export function signInAgain(): void {
  if (SIGN_IN_PAGES.has(window.location.pathname)) return;
  const returnTo = signInPathFor(window.location);
  window.dispatchEvent(
    new CustomEvent('auth:unauthorized', { detail: { returnTo } }),
  );
  window.location.href = returnTo;
}

class ApiClient {
  private client: AxiosInstance;
  private csrfToken: string | null = null;
  private csrfTokenPromise: Promise<string | null> | null = null;

  constructor() {
    this.client = axios.create({
      baseURL: API_URL,
      headers: {
        'Content-Type': 'application/json',
      },
      withCredentials: true,
    });
    forgetCsrfToken = () => {
      this.csrfToken = null;
    };

    const getCSRFToken = async () => {
      if (this.csrfTokenPromise) return this.csrfTokenPromise;

      this.csrfTokenPromise = (async () => {
        try {
          const { data } = await axios.get(`${API_URL}/csrf-token`, {
            withCredentials: true,
            timeout: CSRF_TIMEOUT_MS,
          });
          this.csrfToken = data.csrfToken;
          return data.csrfToken;
        } catch (error) {
          console.error('Failed to fetch CSRF token:', error);
          return null;
        } finally {
          this.csrfTokenPromise = null;
        }
      })();

      return this.csrfTokenPromise;
    };

    this.client.interceptors.request.use(
      async (config: InternalAxiosRequestConfig) => {
        const method = config.method?.toUpperCase();
        if (method && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
          if (!this.csrfToken) {
            await getCSRFToken();
          }
          // Nothing is done as the Profile of another tab by a tab that
          // still shows the one before. Asked last: it may have changed
          // while the token was on its way.
          if (
            isLeftBehind() &&
            !SENT_WHEN_LEFT.some((path) => config.url?.includes(path))
          ) {
            throw new Error('The session is of another Profile now');
          }
          if (this.csrfToken) {
            config.headers['x-csrf-token'] = this.csrfToken;
          }
        }
        return config;
      },
      (error) => Promise.reject(error),
    );

    this.client.interceptors.response.use(
      (response) => {
        const url = response.config.url || '';
        // A sign-in or a change of Profile sets a new access cookie: it is
        // as fresh as a renewal.
        if (url.includes('/admin-auth/')) {
          if (
            url.includes('/admin-auth/login') ||
            url.includes('/admin-auth/mfa/verify')
          ) {
            markSessionRenewed('/admin-auth/refresh');
          }
        } else if (
          url.includes('/auth/login') ||
          url.includes('/auth/register') ||
          url.includes('/profiles/switch/')
        ) {
          markSessionRenewed('/auth/refresh');
        }
        if (
          url.includes('/auth/login') ||
          url.includes('/auth/register') ||
          url.includes('/auth/refresh') ||
          url.includes('/admin-auth/login') ||
          url.includes('/admin-auth/refresh') ||
          url.includes('/admin-auth/mfa/verify')
        ) {
          this.csrfToken = null;
        }

        return response;
      },
      async (error) => {
        const originalRequest = error.config;
        if (!originalRequest) return Promise.reject(error);

        const adminPanel = isStaffHost();
        const isAuthRequest = adminPanel
          ? originalRequest.url?.includes('/admin-auth/login') ||
            originalRequest.url?.includes('/admin-auth/mfa/verify') ||
            // A wrong code is refused with a 401: it is not sent again.
            originalRequest.url?.includes('/admin-auth/step-up') ||
            originalRequest.url?.includes('/admin-auth/refresh')
          : originalRequest.url?.includes('/auth/login') ||
            originalRequest.url?.includes('auth/passkey/login') ||
            originalRequest.url?.includes('/auth/register') ||
            originalRequest.url?.includes('/auth/refresh');

        // Only a refused CSRF token is sent again with a new one; any other
        // refusal (a rule, a missing verification) would only be refused twice.
        const csrfRefused =
          error.response?.status === 403 &&
          error.response?.data?.message === 'Invalid CSRF Token';

        if (csrfRefused && !originalRequest._csrfRetry) {
          originalRequest._csrfRetry = true;
          this.csrfToken = null;
          const newToken = await getCSRFToken();
          if (newToken) {
            originalRequest.headers['x-csrf-token'] = newToken;
            return this.client(originalRequest);
          }
        }

        // The server asking a staff member to confirm again is not an
        // expired session: the screen asks for the code and sends it again.
        const asksToConfirm =
          error.response?.data?.message === 'ADMIN_STEP_UP_REQUIRED';

        // Refused with a 401 for what was sent, not for the session: renewing
        // it and sending the same again would only be refused twice.
        const refusedForWhatWasSent = REFUSED_FOR_WHAT_WAS_SENT.has(
          error.response?.data?.errorCode,
        );

        if (
          error.response?.status === 401 &&
          !originalRequest._retry &&
          !isAuthRequest &&
          !asksToConfirm &&
          !refusedForWhatWasSent
        ) {
          originalRequest._retry = true;

          try {
            await renewSession(
              adminPanel ? '/admin-auth/refresh' : '/auth/refresh',
            );
            this.csrfToken = null;
            await getCSRFToken();
            return this.client(originalRequest);
          } catch (refreshError) {
            if (!isSessionOver(refreshError)) {
              return handleApiError(refreshError);
            }
            if (adminPanel) {
              window.dispatchEvent(new CustomEvent('auth:admin_unauthorized'));
              if (!window.location.pathname.includes('/login')) {
                window.location.href = '/login';
              }
            } else {
              signInAgain();
            }
            return Promise.reject(refreshError);
          }
        }

        // A per-profile cap (follows, message requests, comments) gets a
        // localized notice wherever the action was started.
        notifyActionLimit(
          error.response?.status,
          error.response?.data,
          i18n.t.bind(i18n),
        );

        return handleApiError(error);
      },
    );
  }

  getClient(): AxiosInstance {
    return this.client;
  }
}

export const apiClient = new ApiClient().getClient();
