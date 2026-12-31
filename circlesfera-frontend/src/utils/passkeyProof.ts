import { startAuthentication } from '@simplewebauthn/browser';
import type { TFunction } from 'i18next';
import { passkeyApi } from '../services';
import type { SignInProof } from '../services/passkey.service';
import { apiErrorCode, apiErrorMessage } from './apiErrorMessage';

/** Asks the device for a passkey of the account, to say who the person is. */
export async function provePasskey(): Promise<SignInProof> {
  const options = await passkeyApi.getStepUpOptions();
  const assertion = await startAuthentication({ optionsJSON: options.data });
  return { passkeyAssertion: assertion as unknown as Record<string, unknown> };
}

/**
 * Why a passkey did not prove it. One refused by the device or by the server
 * is answered the same way: trying again. Any other failure says what it is.
 */
export function passkeyProofError(error: unknown, t: TFunction): string {
  const refused = 'settings.passkey_settings.proof.passkey_error';
  return apiErrorCode(error) === 'SIGN_IN_PROOF_INVALID'
    ? t(refused)
    : apiErrorMessage(error, t, refused);
}
