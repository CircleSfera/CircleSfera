import { createHmac, generateKeyPairSync } from 'node:crypto';
import type { AuthenticatorTransport } from '@simplewebauthn/server';
import { cose, isoCBOR } from './simplewebauthn.js';

let throwawayKey: Uint8Array | undefined;

/**
 * The public key a refused answer is checked against: an ES256 key made once
 * per process, whose private half is dropped at once and never stored, so
 * nothing verifies against it. Checking a refused answer against it costs
 * the one signature check an answer for an account costs.
 */
export function throwawayPublicKey(): Uint8Array {
  if (!throwawayKey) {
    const jwk = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    }).publicKey.export({ format: 'jwk' });
    throwawayKey = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [cose.COSEKEYS.kty, cose.COSEKTY.EC2],
        [cose.COSEKEYS.alg, cose.COSEALG.ES256],
        [cose.COSEKEYS.crv, cose.COSECRV.P256],
        [cose.COSEKEYS.x, Buffer.from(jwk.x ?? '', 'base64url')],
        [cose.COSEKEYS.y, Buffer.from(jwk.y ?? '', 'base64url')],
      ]),
    );
  }
  return throwawayKey;
}

// The kinds of passkey a sign-in registers, as their credentials reach the
// server: the transports the browser reports at registration (stored as
// sent, none when it reports none) and the lengths of the ids those
// authenticators make.
// - A platform or phone passkey (iCloud Keychain's are 20 bytes long, Google
//   Password Manager's 16, Windows Hello's 32, some phones' 64).
// - A security key (USB, NFC or Bluetooth), whose ids run up to 64 bytes.
export const DECOY_PLATFORM = {
  idLengths: [16, 20, 32, 64],
  transports: [['internal'], ['hybrid', 'internal']],
} as const satisfies DecoyKind;
export const DECOY_SECURITY_KEY = {
  idLengths: [16, 32, 48, 64],
  transports: [[], ['usb'], ['nfc', 'usb'], ['ble', 'nfc', 'usb']],
} as const satisfies DecoyKind;

interface DecoyKind {
  idLengths: readonly number[];
  transports: readonly (readonly AuthenticatorTransport[])[];
}

// How many passkeys a decoy shows, weighted towards one, as most accounts
// with passkeys have: 1 in 60%, 2 in 30%, 3 in 10% of identifiers.
export const DECOY_MAX_CREDENTIALS = 3;
const countFrom = (byte: number) => {
  const tenth = byte % 10;
  return tenth < 6 ? 1 : tenth < 9 ? 2 : 3;
};
// Most passkeys are platform or phone passkeys: 4 in 5.
const kindFrom = (byte: number) =>
  byte % 5 === 4 ? DECOY_SECURITY_KEY : DECOY_PLATFORM;

export interface DecoyCredential {
  id: string;
  type: 'public-key';
  transports: AuthenticatorTransport[];
}

/**
 * The credentials offered for a sign-in that has no passkey to offer: one
 * to three, each with the id length and transports of a real kind of
 * passkey, all drawn from an HMAC of the lookup key. The same key always
 * gives the same list; nobody holds any of them.
 */
export function decoyCredentials(
  key: Buffer,
  lookupKey: string,
): DecoyCredential[] {
  const draw = (label: string) =>
    createHmac('sha512', key).update(`${label}\0${lookupKey}`).digest();
  const shape = draw('shape');
  return Array.from({ length: countFrom(shape[0]) }, (_, i) => {
    const kind = kindFrom(shape[1 + 3 * i]);
    const length = kind.idLengths[shape[2 + 3 * i] % kind.idLengths.length];
    const transports =
      kind.transports[shape[3 + 3 * i] % kind.transports.length];
    return {
      id: draw(`id${i}`).subarray(0, length).toString('base64url'),
      type: 'public-key' as const,
      transports: [...transports],
    };
  });
}
