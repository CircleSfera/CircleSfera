import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * How CircleSfera checks that a call comes from the Help Desk, for its own
 * organization and this contract, unchanged and recent. CircleSfera's own
 * copy of the written contract (the Help Desk's README, "Calling the host"):
 * the two products share no code, and a fixed test vector asserted on both
 * sides keeps them in step.
 *
 * The header is `t=<unix seconds>,n=<nonce>,v1=<hex HMAC-SHA256>[,v1=...]`,
 * each value keyed with a signing secret (its text, as UTF-8) over
 * `<t>.<nonce>.<organization slug>.<contract>.<body>`, the body being the
 * exact bytes received and the nonce 16 random bytes in lower-case hex, new
 * for every call. While the Help Desk replaces a secret it sends one value
 * per secret, all over the one nonce; the call is taken when any one of them
 * matches. The nonce is what tells a replay apart: the caller of this check
 * takes each nonce once.
 */
export const SIGNATURE_HEADER = 'x-helpdesk-signature';
/** The slug of the organization the call is made for. */
export const ORGANIZATION_HEADER = 'x-helpdesk-organization';
/** How far, in seconds and either way, a call's time may be from ours. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;
/** The most values a header may carry. */
export const MAX_SIGNATURES = 4;
/** A nonce: 16 bytes, as 32 lower-case hex characters and nothing else. */
const NONCE = '[0-9a-f]{32}';

const HEADER = new RegExp(
  `^t=(\\d{1,15}),n=(${NONCE})((?:,v1=[0-9a-f]{64}){1,${MAX_SIGNATURES}})$`,
);

/** What a signature binds: who the call is for, what it asks, its body. */
export interface SignedCall {
  organization: string;
  contract: string;
  /** The bytes received, or the text sent. */
  body: Buffer | string;
}

/** Why a signature was not taken. Never says which value or secret. */
export type SignatureRefusal = 'malformed' | 'stale' | 'mismatch';

export type SignatureCheck =
  { ok: true; nonce: string } | { ok: false; refusal: SignatureRefusal };

/** The HMAC of a call at a time, over its nonce, with a secret. */
export function hostSignatureOf(
  secret: string,
  timestamp: number,
  nonce: string,
  call: SignedCall,
): Buffer {
  return createHmac('sha256', secret)
    .update(
      `${timestamp}.${nonce}.${call.organization}.${call.contract}.`,
      'utf8',
    )
    .update(call.body)
    .digest();
}

/**
 * Whether one of the header's values signs this call with this secret, at a
 * time near enough to now. Every value is compared in constant time, so the
 * time taken does not tell which one matched. When one does, the call's
 * nonce is returned: the caller takes each nonce once, whichever secret
 * signed it, so the same call is never taken twice.
 */
export function checkHostSignature(
  secret: string,
  header: string,
  call: SignedCall,
  nowSeconds: number,
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
): SignatureCheck {
  const match = HEADER.exec(header);
  if (match === null) return { ok: false, refusal: 'malformed' };
  const timestamp = Number(match[1]);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return { ok: false, refusal: 'stale' };
  }
  const nonce = match[2];
  const expected = hostSignatureOf(secret, timestamp, nonce, call);
  let matched = false;
  for (const value of match[3].slice(',v1='.length).split(',v1=')) {
    if (timingSafeEqual(expected, Buffer.from(value, 'hex'))) matched = true;
  }
  return matched ? { ok: true, nonce } : { ok: false, refusal: 'mismatch' };
}
