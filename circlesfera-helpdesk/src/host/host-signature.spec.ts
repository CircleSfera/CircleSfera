import { describe, expect, it } from 'vitest';
import {
  MAX_SIGNATURES,
  SIGNATURE_TOLERANCE_SECONDS,
  type SignedCall,
  signHostRequest,
  verifyHostSignature,
} from './host-signature.js';

describe('the signature of a call to a host', () => {
  const secret = 'hds_test_7f3c9a1e5b2d4f60';
  const previous = 'hds_test_previous_0a1b2c3d';
  const call: SignedCall = {
    organization: 'circlesfera',
    contract: 'requester-directory/describe',
    body: '{"requesterRefs":["user-1","user-2"]}',
  };
  const now = 1_797_580_800;
  const sign = (secrets: string | string[] = secret) =>
    signHostRequest(secrets, call, now);
  const verify = (
    header: string,
    changes: Partial<SignedCall> = {},
    at = now,
    withSecret = secret,
  ) => verifyHostSignature(withSecret, header, { ...call, ...changes }, at);

  it('matches the fixed vectors, which the host side asserts too', () => {
    // Computed apart with node:crypto: HMAC-SHA256(secret,
    // `${t}.${organization}.${contract}.${body}`), one v1 per secret.
    expect(sign()).toBe(
      't=1797580800,v1=afa16b1425bd9eae68359c44f3029ee6b2ee8b489799305097e6218177bbf3fc',
    );
    expect(sign([secret, previous])).toBe(
      't=1797580800,v1=afa16b1425bd9eae68359c44f3029ee6b2ee8b489799305097e6218177bbf3fc,v1=c320c74329bbba20eca4d6eaf9a7cfa7eb8e6a096717bc9d0a314398183f5707',
    );
  });

  it('takes the whole seconds of a time with milliseconds', () => {
    expect(signHostRequest(secret, call, now + 0.999)).toBe(sign());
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
  it.each([
    ['empty', ''],
    ['without a timestamp', `v1=${hex('a')}`],
    ['without a signature', `t=${now}`],
    ['with the parts swapped', `v1=${hex('a')},t=${now}`],
    ['with a short signature', `t=${now},v1=${'a'.repeat(63)}`],
    ['with upper-case hex', `t=${now},v1=${hex('A')}`],
    ['with a negative timestamp', `t=-${now},v1=${hex('a')}`],
    ['with spaces', `t=${now}, v1=${hex('a')}`],
    ['with another scheme', `t=${now},v0=${hex('a')}`],
    ['with a trailing comma', `t=${now},v1=${hex('a')},`],
    ['with two wrong signatures', `t=${now},v1=${hex('a')},v1=${hex('b')}`],
  ])('refuses a header %s', (_label, header) => {
    expect(verify(header)).toBe(false);
  });
});
