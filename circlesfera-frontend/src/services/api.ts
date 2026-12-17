import type { AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import axios from 'axios';
import i18n from '../i18n';
import { notifyActionLimit } from '../utils/actionLimit';
import { isStaffHost } from '../utils/adminPanel';
import { handleApiError } from '../utils/apiUtils';
import { signInPathFor } from '../utils/returnPath';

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

export type RenewalPath = '/auth/refresh' | '/admin-auth/refresh';

// One session renewal at a time. Each renewal replaces the refresh cookie,
// and the server takes a second use of the old one as theft and ends every
// session of that sign-in (auth.service refresh, "reuse detected"). So the
// requests that fail together and the live connection share one renewal, and
// other tabs wait for it (Web Locks), then renew with the cookie it set.
const renewals = new Map<RenewalPath, Promise<void>>();

// A renewed session gets a new CSRF token on the next write.
let forgetCsrfToken: () => void = () => {};

export function renewSession(path: RenewalPath): Promise<void> {
  const pending = renewals.get(path);
  if (pending) return pending;

  const renew = async () => {
    await axios.post(`${API_URL}${path}`, {}, { withCredentials: true });
    forgetCsrfToken();
  };
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  const renewal = (
    locks?.request ? locks.request(`circlesfera:renew${path}`, renew) : renew()
  ).finally(() => {
    renewals.delete(path);
  });
  renewals.set(path, renewal);
  return renewal;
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

        // A wrong current password (changing the password) is refused with
        // a 401 too, by a session that is still valid: renewing it and
        // sending the same password again would only be refused twice.
        const wrongPassword =
          error.response?.data?.errorCode === 'CURRENT_PASSWORD_INCORRECT';

        if (
          error.response?.status === 401 &&
          !originalRequest._retry &&
          !isAuthRequest &&
          !asksToConfirm &&
          !wrongPassword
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
            if (adminPanel) {
              window.dispatchEvent(new CustomEvent('auth:admin_unauthorized'));
              if (!window.location.pathname.includes('/login')) {
                window.location.href = '/login';
              }
            } else if (
              !isAuthRequest &&
              !SIGN_IN_PAGES.has(window.location.pathname)
            ) {
              // Sign in again, then back to where the session ran out (the
              // same rules as AuthGuard). The sign-out the event starts ends
              // on the same address, so whichever navigation wins keeps it.
              const returnTo = signInPathFor(window.location);
              window.dispatchEvent(
                new CustomEvent('auth:unauthorized', { detail: { returnTo } }),
              );
              window.location.href = returnTo;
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
