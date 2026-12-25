import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetPasskey } from './forgetPasskey';

describe('forgetPasskey', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('tells the device which passkey is no longer anyone’s', async () => {
    const signalUnknownCredential = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('PublicKeyCredential', { signalUnknownCredential });

    await forgetPasskey('example.com', 'cred-1');
    expect(signalUnknownCredential).toHaveBeenCalledWith({
      rpId: 'example.com',
      credentialId: 'cred-1',
    });

    // Without the site it cannot say whose passkey it is.
    await forgetPasskey(undefined, 'cred-1');
    expect(signalUnknownCredential).toHaveBeenCalledTimes(1);
  });

  it('fails about nothing in a browser that cannot be told, or that refuses', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    await expect(forgetPasskey('example.com', 'c')).resolves.toBeUndefined();

    vi.stubGlobal('PublicKeyCredential', {});
    await expect(forgetPasskey('example.com', 'c')).resolves.toBeUndefined();

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('PublicKeyCredential', {
      signalUnknownCredential: vi.fn().mockRejectedValue(new Error('no')),
    });
    await expect(forgetPasskey('example.com', 'c')).resolves.toBeUndefined();
  });
});
