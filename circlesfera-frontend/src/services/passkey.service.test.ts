import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './api';
import { passkeyApi } from './passkey.service';

vi.mock('./api', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));

describe('passkeyApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls the passkey endpoints with the browser responses', async () => {
    const response = { id: 'cred' };

    await passkeyApi.getRegistrationOptions({ currentPassword: 'secret' });
    await passkeyApi.verifyRegistration(response);
    await passkeyApi.getLoginOptions();
    await passkeyApi.verifyLogin(response);
    await passkeyApi.listPasskeys();
    await passkeyApi.getStepUpOptions();

    expect(apiClient.post).toHaveBeenNthCalledWith(
      1,
      'auth/passkey/register-options',
      { currentPassword: 'secret' },
    );
    expect(apiClient.post).toHaveBeenNthCalledWith(
      2,
      'auth/passkey/register-verify',
      { registrationResponse: response },
    );
    expect(apiClient.post).toHaveBeenNthCalledWith(
      3,
      'auth/passkey/login-options',
      {},
    );
    expect(apiClient.post).toHaveBeenNthCalledWith(
      4,
      'auth/passkey/login-verify',
      { authenticationResponse: response },
    );
    expect(apiClient.get).toHaveBeenCalledWith('auth/passkey');
    expect(apiClient.post).toHaveBeenNthCalledWith(
      5,
      'auth/passkey/step-up-options',
    );
  });

  it.each([
    { currentPassword: 'secret' },
    { passkeyAssertion: { id: 'assertion' } },
  ])('sends who it is with the passkey to remove', async (proof) => {
    await passkeyApi.deletePasskey('pk 1', proof);

    expect(apiClient.delete).toHaveBeenCalledWith('auth/passkey/pk 1', {
      data: proof,
    });
  });
});
