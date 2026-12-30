import { describe, expect, it } from 'vitest';
import { safeReturnPath, signInPathFor, withReturnPath } from './returnPath';

describe('the address to return to after signing in', () => {
  it.each([
    ['/p/post-1', '/p/post-1'],
    ['/ana?tab=tagged#top', '/ana?tab=tagged#top'],
    ['/explore/tags/sfera', '/explore/tags/sfera'],
  ])('keeps %s', (raw, kept) => {
    expect(safeReturnPath(raw)).toBe(kept);
  });

  it.each([
    null,
    undefined,
    '',
    'p/post-1',
    'https://evil.example/p/1',
    '//evil.example/p/1',
    '/\\evil.example',
    // Paths that only become another site once normalised.
    '/.//evil.example',
    '/%2e//evil.example',
    '/a/..//evil.example',
    '/./\\evil.example',
    'javascript:alert(1)',
    '/accounts/login',
    '/accounts/login?next=%2Fp%2F1',
    '/accounts/signup',
    '/accounts/emailsignup',
    // One-time links from an email: their token is never copied along.
    '/verify-email?token=t-1',
    '/reset-password?token=t-2',
    '/newsletter/unsubscribe?token=t-3',
    '/waitlist/leave?token=t-4',
    '/accounts/two-step-reset?token=t-5',
  ])('sends %j home instead', (raw) => {
    expect(safeReturnPath(raw)).toBe('/');
  });

  it('builds the sign-in address of a page, or the bare sign-in for home', () => {
    expect(signInPathFor({ pathname: '/p/post-1' })).toBe(
      '/accounts/login?next=%2Fp%2Fpost-1',
    );
    expect(
      signInPathFor({ pathname: '/ana', search: '?tab=tagged', hash: '#x' }),
    ).toBe('/accounts/login?next=%2Fana%3Ftab%3Dtagged%23x');
    expect(signInPathFor({ pathname: '/' })).toBe('/accounts/login');
    expect(signInPathFor({ pathname: '/accounts/login' })).toBe(
      '/accounts/login',
    );
  });

  it('carries the address from sign-in to sign-up, and nothing unsafe', () => {
    expect(withReturnPath('/accounts/signup', '/p/post-1')).toBe(
      '/accounts/signup?next=%2Fp%2Fpost-1',
    );
    expect(withReturnPath('/accounts/signup', '//evil.example')).toBe(
      '/accounts/signup',
    );
    expect(withReturnPath('/accounts/login', null)).toBe('/accounts/login');
  });
});
