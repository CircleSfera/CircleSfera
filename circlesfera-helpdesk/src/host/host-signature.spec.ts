import { describe, expect, it } from 'vitest';
import {
  MAX_SIGNATURES,
  NONCE_BYTES,
  newNonce,
  SIGNATURE_TOLERANCE_SECONDS,
  type SignedCall,
  signHostRequest,
  verifyHostSignature,
} from './host-signature.js';

describe('the signature of a call to a host', () => {
  const secret = 'hds_test_7f3c9a1e5b2d4f60';
  const previous = 'hds_test_previous_0a1b2c3d';
  const nonce = '0123456789abcdef0123456789abcdef';
  const call: SignedCall = {
    organization: 'circlesfera',
    contract: 'requester-directory/describe',
    body: '{"requesterRefs":["user-1","user-2"]}',
  };
  const now = 1_797_580_800;
  const sign = (secrets: string | string[] = secret, withNonce = nonce) =>
    signHostRequest(secrets, call, now, withNonce);
  const verify = (
    header: string,
    changes: Partial<SignedCall> = {},
    at = now,
    withSecret = secret,
  ) => verifyHostSignature(withSecret, header, { ...call, ...changes }, at);

  it('matches the fixed vectors, which the host side asserts too', () => {
    // Computed apart with node:crypto: HMAC-SHA256(secret,
    // `${t}.${nonce}.${organization}.${contract}.${body}`), one v1 per
    // secret, all over the one nonce.
    expect(sign()).toBe(
      't=1797580800,n=0123456789abcdef0123456789abcdef,v1=2c52940a7b30be515b8771066d3cf821929e87fa6db0d66972367ebf835efb38',
    );
    expect(sign([secret, previous])).toBe(
      't=1797580800,n=0123456789abcdef0123456789abcdef,v1=2c52940a7b30be515b8771066d3cf821929e87fa6db0d66972367ebf835efb38,v1=131569928fb1d6c9a6f56e4194462c2940e7b814a916fadae42c0461302e2e78',
    );
  });

  it('takes the whole seconds of a time with milliseconds', () => {
    expect(signHostRequest(secret, call, now + 0.999, nonce)).toBe(sign());
  });

  it('makes a new nonce of 16 random bytes in lower-case hex for every call', () => {
    const first = signHostRequest(secret, call, now);
    const second = signHostRequest(secret, call, now);

    expect(NONCE_BYTES).toBe(16);
    expect(newNonce()).toMatch(/^[0-9a-f]{32}$/);
    expect(first).toMatch(/^t=1797580800,n=[0-9a-f]{32},v1=[0-9a-f]{64}$/);
    // Two calls alike in the same second differ, so a host that refuses a
    // nonce it has seen takes both.
    expect(first).not.toBe(second);
    expect(verify(first)).toBe(true);
    expect(verify(second)).toBe(true);
  });

  it('signs every value of one call over the same nonce', () => {
    const header = signHostRequest([secret, previous], call, now);
    const [, nonceOf] = /,n=([0-9a-f]{32}),/.exec(header) ?? [];

    expect(header.match(/,n=/g)).toHaveLength(1);
    expect(header).toBe(sign([secret, previous], nonceOf));
  });

  it('is accepted with the secret and the call it was made for', () => {
    expect(verify(sign())).toBe(true);
  });

  it('is refused with another secret', () => {
    expect(verify(sign(), {}, now, 'another-secret')).toBe(false);
  });

  it('is refused when the body changed, by a single character', () => {
    expect(
      verify(sign(), { body: call.body.replace('user-2', 'user-3') }),
    ).toBe(false);
    expect(verify(sign(), { body: `${call.body} ` })).toBe(false);
  });

  it('is refused for another contract: a call cannot be replayed to another one', () => {
    expect(verify(sign(), { contract: 'account-card' })).toBe(false);
    expect(verify(sign(), { contract: 'agent-directory/describe' })).toBe(
      false,
    );
  });

  it('is refused for another organization', () => {
    expect(verify(sign(), { organization: 'acme' })).toBe(false);
  });

  it('is refused when its timestamp was changed', () => {
    expect(verify(sign().replace(`t=${now}`, `t=${now + 1}`))).toBe(false);
  });

  it('is refused when its nonce was changed', () => {
    expect(verify(sign().replace(`n=${nonce}`, `n=${'f'.repeat(32)}`))).toBe(
      false,
    );
  });

  it('is accepted up to five minutes away, in either direction, and refused beyond', () => {
    const tolerance = SIGNATURE_TOLERANCE_SECONDS;

    expect(tolerance).toBe(300);
    expect(verify(sign(), {}, now + tolerance)).toBe(true);
    expect(verify(sign(), {}, now - tolerance)).toBe(true);
    // Old: made more than five minutes ago.
    expect(verify(sign(), {}, now + tolerance + 1)).toBe(false);
    // From the future: made more than five minutes ahead of the host's clock.
    expect(verify(sign(), {}, now - tolerance - 1)).toBe(false);
  });

  it('takes another tolerance when given one', () => {
    expect(verifyHostSignature(secret, sign(), call, now + 10, 5)).toBe(false);
    expect(verifyHostSignature(secret, sign(), call, now + 10, 10)).toBe(true);
  });

  it('is accepted, while a secret is being replaced, by a host with either secret', () => {
    const header = sign([secret, previous]);

    expect(verify(header)).toBe(true);
    expect(verify(header, {}, now, previous)).toBe(true);
    expect(verify(header, {}, now, 'another-secret')).toBe(false);
    expect(verify(header, { contract: 'account-card' }, now, previous)).toBe(
      false,
    );
  });

  it(`takes ${MAX_SIGNATURES} signatures at most`, () => {
    const others = (count: number) =>
      Array.from({ length: count }, (_, index) => `other-${index}`);

    expect(MAX_SIGNATURES).toBe(4);
    expect(verify(sign([...others(3), secret]))).toBe(true);
    // The matching one is there, but the header carries too many.
    expect(verify(sign([...others(4), secret]))).toBe(false);
  });

  const hex = (char: string) => char.repeat(64);
  const n = `n=${nonce}`;
  it.each([
    ['empty', ''],
    ['without a timestamp', `${n},v1=${hex('a')}`],
    ['without a nonce', `t=${now},v1=${hex('a')}`],
    ['without a signature', `t=${now},${n}`],
    ['with the parts swapped', `${n},t=${now},v1=${hex('a')}`],
    ['with a short nonce', `t=${now},n=${'a'.repeat(31)},v1=${hex('a')}`],
    ['with a long nonce', `t=${now},n=${'a'.repeat(33)},v1=${hex('a')}`],
    ['with an upper-case nonce', `t=${now},n=${'A'.repeat(32)},v1=${hex('a')}`],
    ['with two nonces', `t=${now},${n},${n},v1=${hex('a')}`],
    ['with a short signature', `t=${now},${n},v1=${'a'.repeat(63)}`],
    ['with upper-case hex', `t=${now},${n},v1=${hex('A')}`],
    ['with a negative timestamp', `t=-${now},${n},v1=${hex('a')}`],
    ['with spaces', `t=${now}, ${n},v1=${hex('a')}`],
    ['with another scheme', `t=${now},${n},v0=${hex('a')}`],
    ['with a trailing comma', `t=${now},${n},v1=${hex('a')},`],
    [
      'with two wrong signatures',
      `t=${now},${n},v1=${hex('a')},v1=${hex('b')}`,
    ],
  ])('refuses a header %s', (_label, header) => {
    expect(verify(header)).toBe(false);
  });
});
