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

// What registration can store for a passkey, and so what an account's
// options can show:
// - its transports, as the browser reports them (stored as sent): any of
//   the five SimpleWebAuthn knows, none included, in the order browsers
//   list them (alphabetical);
// - an id of the length its authenticator chose: WebAuthn allows 16 to 1023
//   bytes, and the server takes any;
// - as many as MAX_PASSKEYS_PER_SIGN_IN (5) per sign-in.
export const DECOY_TRANSPORTS = [
  'ble',
  'hybrid',
  'internal',
  'nfc',
  'usb',
] as const satisfies readonly AuthenticatorTransport[];
export const DECOY_ID_BYTES = { min: 16, max: 1023 } as const;
export const DECOY_MAX_CREDENTIALS = 5;

// Most passkeys are of a few common kinds, and a decoy is mostly drawn from
// them:
// - a platform or phone passkey (iCloud Keychain's ids are 20 bytes long,
//   Google Password Manager's 16, Windows Hello's 32, some phones' 64);
// - a security key (USB, NFC or Bluetooth), whose ids run up to 64 bytes.
// The rest are drawn from everything registration can store (above), so no
// shape an account can have is one a decoy never has.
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
// with passkeys have: 1, 2, 3, 4 and 5 in 55, 25, 12, 5 and 3 of 100.
const countFrom = (byte: number) => {
  const hundredth = byte % 100;
  return hundredth < 55
    ? 1
    : hundredth < 80
      ? 2
      : hundredth < 92
        ? 3
        : hundredth < 97
          ? 4
          : 5;
};

// One passkey's id length and transports: of a common kind (a platform
// passkey 72 in 100, a security key 18 in 100), or, 10 in 100, any that
// registration can store.
const shapeFrom = (
  bytes: Buffer,
): { length: number; transports: AuthenticatorTransport[] } => {
  const [which, a, b, c] = bytes;
  const pick = which % 100;
  if (pick < 90) {
    const kind = pick < 72 ? DECOY_PLATFORM : DECOY_SECURITY_KEY;
    return {
      length: kind.idLengths[a % kind.idLengths.length],
      transports: [...kind.transports[b % kind.transports.length]],
    };
  }
  const span = DECOY_ID_BYTES.max - DECOY_ID_BYTES.min + 1;
  return {
    length: DECOY_ID_BYTES.min + (((a << 8) | b) % span),
    // Each transport in or out by one bit of c: every set, none included.
    transports: DECOY_TRANSPORTS.filter((_, bit) => c & (1 << bit)),
  };
};

export interface DecoyCredential {
  id: string;
  type: 'public-key';
  transports: AuthenticatorTransport[];
}

/**
 * The credentials offered for a sign-in that has no passkey to offer: one
 * to five, each with an id length and transports a real passkey can have,
 * all drawn from an HMAC of the lookup key. The same key always gives the
 * same list; nobody holds any of them.
 */
export function decoyCredentials(
  key: Buffer,
  lookupKey: string,
): DecoyCredential[] {
  const draw = (label: string) =>
    createHmac('sha512', key).update(`${label}\0${lookupKey}`).digest();
  // As many bytes as asked, from as many HMAC blocks as that takes.
  const drawBytes = (label: string, length: number) =>
    Buffer.concat(
      Array.from({ length: Math.ceil(length / 64) }, (_, block) =>
        draw(`${label}:${block}`),
      ),
    ).subarray(0, length);
  const shape = draw('shape');
  return Array.from({ length: countFrom(shape[0]) }, (_, i) => {
    const { length, transports } = shapeFrom(
      shape.subarray(1 + 4 * i, 5 + 4 * i),
    );
    return {
      id: drawBytes(`id${i}`, length).toString('base64url'),
      type: 'public-key' as const,
      transports,
    };
  });
}
