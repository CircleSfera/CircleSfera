// The side-effect import must stay above SimpleWebAuthn's (see simplewebauthn.ts).
import '../../auth/passkey/disable-experimental-webcrypto-pqc.js';
import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { cose, isoCBOR } from '@simplewebauthn/server/helpers';

const sha256 = (data: Buffer | string) =>
  createHash('sha256').update(data).digest();

/**
 * A passkey held in memory, as a platform authenticator holds one: an ES256
 * key, the COSE public key the server stores for it, and the signed answer
 * to a sign-in challenge. For tests only: it lets a real sign-in run against
 * the server's own verification, with no browser.
 */
export function softwarePasskey(credentialId: Buffer = randomBytes(16)) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const jwk = publicKey.export({ format: 'jwk' });
  const coseKey = new Map<number, number | Uint8Array>([
    [cose.COSEKEYS.kty, cose.COSEKTY.EC2],
    [cose.COSEKEYS.alg, cose.COSEALG.ES256],
    [cose.COSEKEYS.crv, cose.COSECRV.P256],
    [cose.COSEKEYS.x, Buffer.from(jwk.x ?? '', 'base64url')],
    [cose.COSEKEYS.y, Buffer.from(jwk.y ?? '', 'base64url')],
  ]);
  const id = credentialId.toString('base64url');
  const cosePublicKey = Buffer.from(isoCBOR.encode(coseKey));
  let counter = 0;

  return {
    /** The credential id, base64url, as the server stores it. */
    id,
    /** The COSE public key, as the server stores it. */
    publicKey: cosePublicKey,
    /**
     * The answer to a registration challenge, as the browser sends it: the
     * credential with no attestation ('none'). `userVerified` false answers
     * as an authenticator that only saw the person present.
     */
    register(
      challenge: string,
      where: { rpID: string; origin: string },
      { userVerified = true }: { userVerified?: boolean } = {},
    ) {
      const clientDataJSON = Buffer.from(
        JSON.stringify({
          type: 'webauthn.create',
          challenge,
          origin: where.origin,
          crossOrigin: false,
        }),
      );
      // User present, maybe verified, and credential data attached.
      const flags = Buffer.from([0x01 | (userVerified ? 0x04 : 0) | 0x40]);
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(credentialId.length);
      const authData = Buffer.concat([
        sha256(where.rpID),
        flags,
        Buffer.alloc(4), // signCount
        Buffer.alloc(16), // AAGUID
        idLength,
        credentialId,
        cosePublicKey,
      ]);
      const attestationObject = isoCBOR.encode(
        new Map<string, unknown>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', new Uint8Array(authData)],
        ]) as never,
      );
      return {
        id,
        rawId: id,
        type: 'public-key' as const,
        response: {
          clientDataJSON: clientDataJSON.toString('base64url'),
          attestationObject:
            Buffer.from(attestationObject).toString('base64url'),
          transports: ['internal'],
        },
        clientExtensionResults: {},
      };
    },
    /** The answer to a sign-in challenge, as the browser sends it. */
    answer(
      challenge: string,
      where: { rpID: string; origin: string },
      credential: string = id,
    ) {
      counter += 1;
      const clientDataJSON = Buffer.from(
        JSON.stringify({
          type: 'webauthn.get',
          challenge,
          origin: where.origin,
          crossOrigin: false,
        }),
      );
      const signCount = Buffer.alloc(4);
      signCount.writeUInt32BE(counter);
      // User present and verified (biometric or PIN).
      const flags = Buffer.from([0x01 | 0x04]);
      const authenticatorData = Buffer.concat([
        sha256(where.rpID),
        flags,
        signCount,
      ]);
      const signature = createSign('sha256')
        .update(Buffer.concat([authenticatorData, sha256(clientDataJSON)]))
        .sign(privateKey);
      return {
        id: credential,
        rawId: credential,
        type: 'public-key' as const,
        response: {
          clientDataJSON: clientDataJSON.toString('base64url'),
          authenticatorData: authenticatorData.toString('base64url'),
          signature: signature.toString('base64url'),
        },
        clientExtensionResults: {},
      };
    },
  };
}
