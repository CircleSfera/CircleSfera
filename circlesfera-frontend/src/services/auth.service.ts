import { LEGAL_NOTICE_SEEN } from '@circlesfera/shared';
import type { AuthResponse, LoginDto, RegisterDto } from '../types';
import { apiClient } from './api';

export const authApi = {
  // Whether an account can be created now, or only the Waitlist joined. The
  // public pages wait for it, so it gives up soon.
  registration: () =>
    apiClient.get<{ open: boolean }>('/auth/registration', { timeout: 4000 }),

  // Says which legal texts this app shows: the ones the person accepts.
  register: (data: RegisterDto) =>
    apiClient.post<AuthResponse>('/auth/register', {
      ...data,
      legalNotice: LEGAL_NOTICE_SEEN,
    }),

  login: (data: LoginDto) => apiClient.post<AuthResponse>('/auth/login', data),

  logout: (refreshToken?: string) =>
    apiClient.post('/auth/logout', refreshToken ? { refreshToken } : {}),

  verifyEmail: (token: string) =>
    apiClient.post('/auth/verify-email', { token }),

  // Leaves the newsletter with the signed token of its link, no session.
  unsubscribeNewsletter: (token: string) =>
    apiClient.post('/newsletter/unsubscribe', { token }),

  resendVerification: () =>
    apiClient.post<{ message: string }>('/auth/resend-verification'),

  requestReset: (email: string) =>
    apiClient.post('/auth/request-reset', { email }),

  resetPassword: (data: { token: string; newPassword: string }) =>
    apiClient.post('/auth/reset-password', data),

  // A signed-in person changes the password of the sign-in they are using.
  // The server signs out the other sessions of that sign-in and keeps this
  // one.
  changePassword: (data: { currentPassword: string; newPassword: string }) =>
    apiClient.post<{ message: string }>('/auth/change-password', data),

  generate2fa: () => apiClient.post<{ qrCodeDataUrl: string }>('/2fa/generate'),

  // Turning two-factor on or off takes a current code of the authenticator
  // app, under the name the server reads it by.
  enable2fa: (data: { code: string }) =>
    apiClient.post<{ message: string }>('/2fa/turn-on', {
      twoFactorAuthenticationCode: data.code,
    }),

  disable2fa: (data: { code: string }) =>
    apiClient.post<{ message: string }>('/2fa/turn-off', {
      twoFactorAuthenticationCode: data.code,
    }),

  getSessions: () =>
    apiClient.get<
      Array<{
        id: string;
        userAgent?: string;
        ipAddress?: string;
        createdAt: string;
        expiresAt: string;
        isCurrent: boolean;
      }>
    >('/auth/sessions'),

  revokeSession: (id: string) => apiClient.delete(`/auth/sessions/${id}`),

  revokeOtherSessions: () => apiClient.delete('/auth/sessions/other'),
};
