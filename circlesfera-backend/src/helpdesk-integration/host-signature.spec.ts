import { describe, expect, it } from 'vitest';
import { signAsHelpdesk } from '../common/testing/helpdesk-host-signing.js';
import {
  checkHostSignature,
  MAX_SIGNATURES,
  SIGNATURE_TOLERANCE_SECONDS,
  type SignedCall,
} from './host-signature.js';

describe("CircleSfera's check of the Help Desk's signature", () => {
  // The fixed vector of the Help Desk's host-signature.spec.ts, copied: the
  // two products share no code, so these values are what keeps the format
  // the same on both sides.
  const secret = 'hds_test_7f3c9a1e5b2d4f60';
  const previous = 'hds_test_previous_0a1b2c3d';
  const nonce = '0123456789abcdef0123456789abcdef';
  const call = {
    organization: 'circlesfera',
    contract: 'requester-directory/describe',
    body: '{"requesterRefs":["user-1","user-2"]}',
  };
  const now = 1_797_580_800;
  const VECTOR =
    't=1797580800,n=0123456789abcdef0123456789abcdef,v1=2c52940a7b30be515b8771066d3cf821929e87fa6db0d66972367ebf835efb38';
  const VECTOR_ROTATING =
    't=1797580800,n=0123456789abcdef0123456789abcdef,v1=2c52940a7b30be515b8771066d3cf821929e87fa6db0d66972367ebf835efb38,v1=131569928fb1d6c9a6f56e4194462c2940e7b814a916fadae42c0461302e2e78';

  const check = (
    header: string,
    changes: Partial<SignedCall> = {},
    at = now,
    withSecret = secret,
  ) => checkHostSignature(withSecret, header, { ...call, ...changes }, at);

  it("takes the Help Desk's fixed vector, over the body as text and as the bytes received", () => {
    expect(check(VECTOR)).toEqual({ ok: true, nonce });
    expect(check(VECTOR, { body: Buffer.from(call.body) }).ok).toBe(true);
    // The test signer agrees with the vector, so the other tests sign alike.
    expect(signAsHelpdesk(secret, call, now, nonce)).toBe(VECTOR);
    expect(signAsHelpdesk([secret, previous], call, now, nonce)).toBe(
      VECTOR_ROTATING,
    );
  });

  it('takes either value while the Help Desk replaces a secret, and gives the one nonce of the call', () => {
    expect(check(VECTOR_ROTATING)).toEqual({ ok: true, nonce });
    expect(check(VECTOR_ROTATING, {}, now, previous)).toEqual({
      ok: true,
      nonce,
    });
    expect(check(VECTOR_ROTATING, {}, now, 'another-secret').ok).toBe(false);
  });

  it('takes two calls alike made in the same second, and tells them apart by their nonce', () => {
    const first = signAsHelpdesk(secret, call, now);
    const second = signAsHelpdesk(secret, call, now);
    const one = check(first);
    const other = check(second);

    expect(first).not.toBe(second);
    expect(one.ok && other.ok).toBe(true);
    expect(one.ok && other.ok && one.nonce !== other.nonce).toBe(true);
  });

  it('refuses another secret', () => {
    expect(check(VECTOR, {}, now, 'another-secret')).toEqual({
      ok: false,
      refusal: 'mismatch',
    });
  });

  it('refuses a changed nonce: the nonce is part of what is signed', () => {
    expect(check(VECTOR.replace(nonce, 'f'.repeat(32)))).toEqual({
      ok: false,
      refusal: 'mismatch',
    });
  });

  it('refuses a body changed by one byte', () => {
    expect(
      check(VECTOR, { body: '{"requesterRefs":["user-1","user-3"]}' }).ok,
    ).toBe(false);
    expect(check(VECTOR, { body: `${call.body} ` }).ok).toBe(false);
    const bytes = Buffer.from(call.body);
    bytes[bytes.length - 2] ^= 1;
    expect(check(VECTOR, { body: bytes }).ok).toBe(false);
  });

  it('refuses another contract or another organization', () => {
    expect(check(VECTOR, { contract: 'account-card' }).ok).toBe(false);
    expect(check(VECTOR, { contract: 'agent-directory/describe' }).ok).toBe(
      false,
    );
    expect(check(VECTOR, { organization: 'acme' }).ok).toBe(false);
  });

  it('takes a call up to five minutes away either way, and refuses a stale or future one', () => {
    expect(SIGNATURE_TOLERANCE_SECONDS).toBe(300);
    expect(check(VECTOR, {}, now + 300).ok).toBe(true);
    expect(check(VECTOR, {}, now - 300).ok).toBe(true);
    expect(check(VECTOR, {}, now + 301)).toEqual({
      ok: false,
      refusal: 'stale',
    });
    expect(check(VECTOR, {}, now - 301)).toEqual({
      ok: false,
      refusal: 'stale',
    });
  });

  it('refuses a changed timestamp', () => {
    expect(check(VECTOR.replace(`t=${now}`, `t=${now + 1}`)).ok).toBe(false);
  });

  it('takes 1 to 4 values, and refuses 0 or 5 even with the right one among them', () => {
    const others = (count: number) =>
      Array.from({ length: count }, (_, index) => `other-${index}`);
    const sign = (secrets: string[]) => signAsHelpdesk(secrets, call, now);

    expect(MAX_SIGNATURES).toBe(4);
    expect(check(sign([...others(3), secret])).ok).toBe(true);
    expect(check(sign([...others(4), secret]))).toEqual({
      ok: false,
      refusal: 'malformed',
    });
    expect(check(`t=${now},n=${nonce}`)).toEqual({
      ok: false,
      refusal: 'malformed',
    });
  });

  const hex = (char: string) => char.repeat(64);
  const value = VECTOR.split(',v1=')[1];
  it.each([
    ['empty', ''],
    ['without a timestamp', VECTOR.replace(`t=${now},`, '')],
    ['without a nonce (the old format)', `t=${now},v1=${value}`],
    ['with the nonce after the values', `t=${now},v1=${value},n=${nonce}`],
    ['with the parts swapped', `n=${nonce},t=${now},v1=${value}`],
    ['with a short nonce', VECTOR.replace(nonce, nonce.slice(1))],
    ['with a long nonce', VECTOR.replace(nonce, `${nonce}0`)],
    ['with an upper-case nonce', VECTOR.replace(nonce, nonce.toUpperCase())],
    ['with a nonce not in hex', VECTOR.replace(nonce, 'g'.repeat(32))],
    ['with an empty nonce', VECTOR.replace(nonce, '')],
    ['with two nonces', VECTOR.replace(`n=${nonce}`, `n=${nonce},n=${nonce}`)],
    ['with a short value', `t=${now},n=${nonce},v1=${'a'.repeat(63)}`],
    ['with upper-case hex', VECTOR.replace(value, value.toUpperCase())],
    ['with a negative timestamp', `t=-${now},n=${nonce},v1=${hex('a')}`],
    ['with spaces', VECTOR.replace(',v1=', ', v1=')],
    ['with another scheme', VECTOR.replace('v1=', 'v0=')],
    ['with a trailing comma', `${VECTOR},`],
    ['sent twice, as a server joins two headers', `${VECTOR}, ${VECTOR}`],
  ])('refuses a header %s', (_label, header) => {
    expect(check(header)).toEqual({ ok: false, refusal: 'malformed' });
  });
});
