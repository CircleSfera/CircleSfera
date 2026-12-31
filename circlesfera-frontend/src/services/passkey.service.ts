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

/** Who is at the session: its password or, in its place, a passkey of it. */
export type SignInProof =
  { currentPassword: string } | { passkeyAssertion: Record<string, unknown> };

export const passkeyApi = {
  getRegistrationOptions: (proof: SignInProof) =>
    apiClient.post('auth/passkey/register-options', proof),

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

  // To confirm with a passkey (biometric or PIN) that one is removed.
  getStepUpOptions: () => apiClient.post('auth/passkey/step-up-options'),

  deletePasskey: (id: string, proof: SignInProof) =>
    apiClient.delete<{ rpId?: string }>(`auth/passkey/${id}`, { data: proof }),
};
