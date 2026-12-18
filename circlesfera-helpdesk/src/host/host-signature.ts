import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * How a call from the Help Desk to a host is signed, so the host knows it
 * comes from the Help Desk, for this organization and this contract,
 * unchanged and recent.
 *
 * The body is the exact JSON string sent. The signature header is
 * `t=<unix seconds>,v1=<hex HMAC-SHA256>`, the HMAC keyed with the
 * organization's signing secret (its text, as UTF-8) over
 * `<t>.<organization slug>.<contract>.<body>`, where the contract is its path,
 * such as `service-level/level-of`. Neither a slug nor a contract holds a dot,
 * so the parts cannot be shifted into one another. While a host's previous
 * secret is still valid, the header carries one `v1` per secret, the new one
 * first; a host accepts the call when any one of them matches. A host refuses
 * a timestamp more than five minutes away from its own clock, in either
 * direction.
 */
export const SIGNATURE_HEADER = 'X-Helpdesk-Signature';
/** The slug of the organization the call is made for. */
export const ORGANIZATION_HEADER = 'X-Helpdesk-Organization';
export const SIGNATURE_TOLERANCE_SECONDS = 300;
/** The most `v1` values a header may carry. */
export const MAX_SIGNATURES = 4;

const HEADER = new RegExp(
  `^t=(\\d{1,15})((?:,v1=[0-9a-f]{64}){1,${MAX_SIGNATURES}})$`,
);

/** What a signature binds: who the call is for, what it asks, and its body. */
export interface SignedCall {
  organization: string;
  contract: string;
  body: string;
}

function hmacOf(secret: string, timestamp: number, call: SignedCall): Buffer {
  return createHmac('sha256', secret)
    .update(`${timestamp}.${call.organization}.${call.contract}.${call.body}`)
    .digest();
}

/**
 * The signature header of this call, made at this time, with one `v1` for
 * each secret, in the order given.
 */
export function signHostRequest(
  secrets: string | readonly string[],
  call: SignedCall,
  nowSeconds: number,
): string {
  const timestamp = Math.floor(nowSeconds);
  const signatures = (typeof secrets === 'string' ? [secrets] : secrets).map(
    (secret) => `,v1=${hmacOf(secret, timestamp, call).toString('hex')}`,
  );
  return `t=${timestamp}${signatures.join('')}`;
}

/**
 * Whether one of the header's signatures signs this call with this secret,
 * at a time near enough to now. Each signature is compared in constant time.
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
  const expected = hmacOf(secret, timestamp, call);
  let matched = false;
  for (const signature of match[2].slice(',v1='.length).split(',v1=')) {
    // Every value is compared, so the time taken does not tell which one
    // matched.
    if (timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
      matched = true;
    }
  }
  return matched;
}
