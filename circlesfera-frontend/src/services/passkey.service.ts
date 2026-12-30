import type { AuthResponse } from '../types';
import { apiClient } from './api';

// Passkeys an account may register; the server enforces the same limit.
export const MAX_PASSKEYS_PER_ACCOUNT = 5;

export interface PasskeyInfo {
  id: string;
  credentialID: string;
  transports: string[];
  createdAt: string;
}

export const passkeyApi = {
  getRegistrationOptions: () => apiClient.post('auth/passkey/register-options'),

  verifyRegistration: (registrationResponse: Record<string, unknown>) =>
    apiClient.post<{ verified: boolean }>('auth/passkey/register-verify', {
      registrationResponse,
    }),

  // Names nobody: the device offers the passkeys it has.
  getLoginOptions: () => apiClient.post('auth/passkey/login-options', {}),

  verifyLogin: (
    authenticationResponse: Record<string, unknown>,
    visitorId?: string,
  ) =>
    apiClient.post<AuthResponse>('auth/passkey/login-verify', {
      authenticationResponse,
      visitorId,
    }),

  listPasskeys: () => apiClient.get<PasskeyInfo[]>('auth/passkey'),

  // Biometric or PIN confirmation required before removing a passkey.
  getStepUpOptions: () => apiClient.post('auth/passkey/step-up-options'),

  deletePasskey: (
    id: string,
    authenticationResponse: Record<string, unknown>,
  ) =>
    apiClient.delete(`auth/passkey/${id}`, {
      data: { authenticationResponse },
    }),
};
