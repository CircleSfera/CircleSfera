import type { AppLocale } from '../utils/appLocale';
import { apiClient } from './api';

export const waitlistApi = {
  /** Asks to be told by email when an account can be created. */
  join: (data: { email: string; locale: AppLocale; captchaToken?: string }) =>
    apiClient.post<void>('/waitlist', data),
};
