import { logger } from './logger';

type SignallingCredential = typeof PublicKeyCredential & {
  signalUnknownCredential?: (options: {
    rpId: string;
    credentialId: string;
  }) => Promise<void>;
};

/**
 * Tells the device that a passkey is no longer anyone's, so that it stops
 * offering it to sign in. Only for one that was removed: the device deletes
 * it. A browser that cannot be told goes on offering it, and it is refused.
 */
export async function forgetPasskey(
  rpId: string | undefined,
  credentialId: string,
): Promise<void> {
  const credential = globalThis.PublicKeyCredential as
    | SignallingCredential
    | undefined;
  if (!rpId || !credential?.signalUnknownCredential) return;
  try {
    await credential.signalUnknownCredential({ rpId, credentialId });
  } catch (err) {
    logger.warn('The device could not be told of a removed passkey:', err);
  }
}
