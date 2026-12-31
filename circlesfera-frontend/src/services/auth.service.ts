import { LEGAL_NOTICE_SEEN } from '@circlesfera/shared';
import type { AuthResponse, LoginDto, RegisterDto } from '../types';
import { apiClient } from './api';
import type { SignInProof } from './passkey.service';

// The second step that is about to be taken off a sign-in: until when it can
// be confirmed or, once it is, when it will be.
export interface OpenTwoStepReset {
  state: 'UNCONFIRMED' | 'WAITING';
  until: string;
  /** Whether the passkeys go too; a server from before says nothing. */
  removesPasskeys?: boolean;
  /** In the settings: not after support went on in spite of an objection. */
  canStop?: boolean;
}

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

  // `sent` is false when the email was already confirmed, so none is sent.
  resendVerification: () =>
    apiClient.post<{ message: string; sent: boolean }>(
      '/auth/resend-verification',
    ),

  requestReset: (email: string) =>
    apiClient.post('/auth/request-reset', { email }),

  resetPassword: (data: {
    token: string;
    newPassword: string;
    removePasskeys?: boolean;
  }) =>
    apiClient.post<{ passkeysKept?: boolean }>('/auth/reset-password', data),

  // A signed-in person changes the password of the sign-in they are using.
  // The server signs out the other sessions of that sign-in and keeps this
  // one.
  changePassword: (data: { currentPassword: string; newPassword: string }) =>
    apiClient.post<{ message: string }>('/auth/change-password', data),

  // Begins to set up the second step: with the password of the sign-in or one
  // of its passkeys, never for an open session alone.
  generate2fa: (proof: SignInProof) =>
    apiClient.post<{ qrCodeDataUrl: string }>('/2fa/generate', proof),

  // Whether the second step is on, how many recovery codes are left, and
  // whether it is about to be taken off for whoever lost it.
  get2faStatus: () =>
    apiClient.get<{
      isTwoFactorEnabled: boolean;
      recoveryCodesLeft: number;
      reset?: OpenTwoStepReset | null;
    }>('/2fa'),

  stopTwoStepReset: () => apiClient.post('/2fa/reset/stop'),

  // The link of an email about taking the second step off: what it is for, and
  // to confirm or stop it. The token goes in the body, never in the address.
  openTwoStepResetLink: (token: string) =>
    apiClient.post<OpenTwoStepReset>('/2fa/reset/link', { token }),
  confirmTwoStepReset: (token: string, password: string) =>
    apiClient.post<OpenTwoStepReset>('/2fa/reset/confirm', { token, password }),
  stopTwoStepResetByLink: (token: string) =>
    apiClient.post('/2fa/reset/stop-by-link', { token }),

  // Turning two-factor on takes a current code of the authenticator app,
  // under the name the server reads it by, and gives the recovery codes: the
  // only time they can be read. A server from before them gives none.
  enable2fa: (data: { code: string }) =>
    apiClient.post<{ message: string; recoveryCodes?: string[] }>(
      '/2fa/turn-on',
      { twoFactorAuthenticationCode: data.code },
    ),

  // New recovery codes, in the place of those there were.
  makeRecoveryCodes: (data: { code: string }) =>
    apiClient.post<{ recoveryCodes: string[] }>('/2fa/recovery-codes', {
      twoFactorAuthenticationCode: data.code,
    }),

  // Turning it off takes one of the two.
  disable2fa: (data: { code: string } | { recoveryCode: string }) =>
    apiClient.post<{ message: string }>(
      '/2fa/turn-off',
      'code' in data ? { twoFactorAuthenticationCode: data.code } : data,
    ),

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
