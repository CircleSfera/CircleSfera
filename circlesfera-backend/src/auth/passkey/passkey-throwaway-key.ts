import { generateKeyPairSync } from 'node:crypto';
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
