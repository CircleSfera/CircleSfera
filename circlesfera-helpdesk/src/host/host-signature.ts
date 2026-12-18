import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * How a call from the Help Desk to a host is signed, so the host knows it
 * comes from the Help Desk, for this organization and this contract,
 * unchanged, recent and not seen before.
 *
 * The body is the exact JSON string sent. The signature header is
 * `t=<unix seconds>,n=<nonce>,v1=<hex HMAC-SHA256>`, the HMAC keyed with the
 * organization's signing secret (its text, as UTF-8) over
 * `<t>.<nonce>.<organization slug>.<contract>.<body>`, where the contract is
 * its path, such as `service-level/level-of`, and the nonce is 16 random
 * bytes in lower-case hex, new for every call (every attempt of a notice
 * included). Neither a nonce, a slug nor a contract holds a dot, so the parts
 * cannot be shifted into one another. While a host's previous secret is
 * still valid, the header carries one `v1` per secret, the new one first,
 * all over the same nonce; a host accepts the call when any one of them
 * matches. A host refuses a timestamp more than five minutes away from its
 * own clock, in either direction, and a nonce it has already accepted: two
 * calls alike, made in the same second, still differ by their nonce.
 */
export const SIGNATURE_HEADER = 'X-Helpdesk-Signature';
/** The slug of the organization the call is made for. */
export const ORGANIZATION_HEADER = 'X-Helpdesk-Organization';
export const SIGNATURE_TOLERANCE_SECONDS = 300;
/** The most `v1` values a header may carry. */
export const MAX_SIGNATURES = 4;
/** The random bytes of a nonce; it is written as twice as many hex digits. */
export const NONCE_BYTES = 16;

const HEADER = new RegExp(
  `^t=(\\d{1,15}),n=([0-9a-f]{${NONCE_BYTES * 2}})((?:,v1=[0-9a-f]{64}){1,${MAX_SIGNATURES}})$`,
);

/** What a signature binds: who the call is for, what it asks, and its body. */
export interface SignedCall {
  organization: string;
  contract: string;
  body: string;
}

/** A new nonce: 16 random bytes in lower-case hex. */
export function newNonce(): string {
  return randomBytes(NONCE_BYTES).toString('hex');
}

function hmacOf(
  secret: string,
  timestamp: number,
  nonce: string,
  call: SignedCall,
): Buffer {
  return createHmac('sha256', secret)
    .update(
      `${timestamp}.${nonce}.${call.organization}.${call.contract}.${call.body}`,
    )
    .digest();
}

/**
 * The signature header of this call, made at this time, with one `v1` for
 * each secret, in the order given, all over the one nonce: a new one unless
 * a test gives it.
 */
export function signHostRequest(
  secrets: string | readonly string[],
  call: SignedCall,
  nowSeconds: number,
  nonce: string = newNonce(),
): string {
  const timestamp = Math.floor(nowSeconds);
  const signatures = (typeof secrets === 'string' ? [secrets] : secrets).map(
    (secret) => `,v1=${hmacOf(secret, timestamp, nonce, call).toString('hex')}`,
  );
  return `t=${timestamp},n=${nonce}${signatures.join('')}`;
}

/**
 * Whether one of the header's signatures signs this call with this secret,
 * at a time near enough to now. Each signature is compared in constant time.
 * Whether the nonce was seen before is for the host to keep: this only
 * checks the signature.
 */
export function verifyHostSignature(
  secret: string,
  header: string,
  call: SignedCall,
  nowSeconds: number,
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
): boolean {
  const match = HEADER.exec(header);
  if (match === null) return false;
  const timestamp = Number(match[1]);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;
  const expected = hmacOf(secret, timestamp, match[2], call);
  let matched = false;
  for (const signature of match[3].slice(',v1='.length).split(',v1=')) {
    // Every value is compared, so the time taken does not tell which one
    // matched.
    if (timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
      matched = true;
    }
  }
  return matched;
}
