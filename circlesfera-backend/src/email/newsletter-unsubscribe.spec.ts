import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { NewsletterUnsubscribe } from './newsletter-unsubscribe.js';
import { WaitlistInvitation, WaitlistLeave } from './waitlist-leave.js';

const withSecret = (secret: string | undefined) =>
  new NewsletterUnsubscribe({
    get: (key: string) => (key === 'JWT_SECRET' ? secret : undefined),
  } as unknown as ConfigService);

describe('NewsletterUnsubscribe', () => {
  const tokens = withSecret('a-long-server-secret');

  it('a token names the account it was made for', () => {
    expect(tokens.verify(tokens.tokenFor('user-1'))).toBe('user-1');
  });

  it('still takes the links of the newsletters already sent', () => {
    expect(
      tokens.verify('dXNlci0x.kcxhB7_AV2HL4VzduQahkatUjOidPCdm94BhFIovU1Y'),
    ).toBe('user-1');
  });

  it('refuses a token changed to name another account', () => {
    const [, signature] = tokens.tokenFor('user-1').split('.');
    const forged = `${Buffer.from('user-2').toString('base64url')}.${signature}`;

    expect(tokens.verify(forged)).toBeNull();
  });

  it('refuses a token signed with another secret', () => {
    expect(tokens.verify(withSecret('other').tokenFor('user-1'))).toBeNull();
  });

  it('refuses a token of the link that leaves the Waitlist, and the other way round', () => {
    const waitlist = new WaitlistLeave({
      get: () => 'a-long-server-secret',
    } as unknown as ConfigService);
    expect(tokens.verify(waitlist.tokenFor('one'))).toBeNull();
    expect(waitlist.verify(tokens.tokenFor('one'))).toBeNull();
    expect(waitlist.verify(waitlist.tokenFor('one'))).toBe('one');
  });

  it('creates no account with the link that leaves the Waitlist, nor leaves with an invitation', () => {
    const config = {
      get: () => 'a-long-server-secret',
    } as unknown as ConfigService;
    const leave = new WaitlistLeave(config);
    const invitation = new WaitlistInvitation(config);
    const email = 'ana@example.com';
    expect(invitation.verify(leave.tokenForEmail(email))).toBeNull();
    expect(leave.verify(invitation.tokenForEmail(email))).toBeNull();
    expect(invitation.verify(invitation.tokenForEmail(email))).not.toBeNull();
  });

  it('names an address of the Waitlist by its hash, the same however it is written', () => {
    const waitlist = new WaitlistLeave({
      get: () => 'a-long-server-secret',
    } as unknown as ConfigService);
    const token = waitlist.tokenForEmail('ana@example.com');
    expect(waitlist.tokenForEmail(' Ana@Example.com ')).toBe(token);
    expect(waitlist.verify(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses anything that is not a token', () => {
    for (const value of [
      undefined,
      null,
      42,
      '',
      'abc',
      'a.b.c',
      '.x',
      `x.${'y'.repeat(300)}`,
    ]) {
      expect(tokens.verify(value)).toBeNull();
    }
  });

  it('without a server secret no token is made or accepted', () => {
    const none = withSecret(undefined);

    expect(() => none.tokenFor('user-1')).toThrow();
    expect(none.verify(tokens.tokenFor('user-1'))).toBeNull();
  });
});
