import { createHmac, randomBytes } from 'node:crypto';

// Signs a call as the Help Desk signs its calls to a host, for tests only:
// `t=<t>,n=<nonce>,v1=...`, each value the HMAC-SHA256 of
// `<t>.<nonce>.<organization>.<contract>.<body>` with one secret, in the
// order given, all over the one nonce (a new random one unless given).
// Written apart from the code under test so that a test proves the check,
// not the check against itself.
export function signAsHelpdesk(
  secrets: string | readonly string[],
  call: { organization: string; contract: string; body: string },
  nowSeconds: number,
  nonce: string = randomBytes(16).toString('hex'),
): string {
  const timestamp = Math.floor(nowSeconds);
  const values = (typeof secrets === 'string' ? [secrets] : secrets).map(
    (secret) =>
      `,v1=${createHmac('sha256', secret)
        .update(
          `${timestamp}.${nonce}.${call.organization}.${call.contract}.${call.body}`,
        )
        .digest('hex')}`,
  );
  return `t=${timestamp},n=${nonce}${values.join('')}`;
}
