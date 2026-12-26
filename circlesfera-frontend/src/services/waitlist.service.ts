import type { AppLocale } from '../utils/appLocale';
import { apiClient } from './api';

export const waitlistApi = {
  /** Asks to be told by email when an account can be created. */
  join: (data: { email: string; locale: AppLocale; captchaToken?: string }) =>
    apiClient.post<void>('/waitlist', data),

  /** The address a personal link invites to create its account. */
  invitation: (token: string) =>
    apiClient.post<{ email: string }>(
      '/waitlist/invitation',
      { token },
      { timeout: 4000 },
    ),

  /** Leaves the list with the signed token of its link, no session. */
  leave: (token: string) => apiClient.post<void>('/waitlist/leave', { token }),
};
