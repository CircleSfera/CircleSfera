import { describe, expect, it } from 'vitest';
import { destinationFor, normalizeDestination } from './ad-destination.js';

describe('the destination of an ad', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    [' https://EXAMPLE.com/Shop?a=1#top ', 'https://example.com/Shop?a=1#top'],
    ['https://example.com:443/a/../b', 'https://example.com/b'],
    ['https://example.com./x', 'https://example.com/x'],
    ['https://ñandú.es/', 'https://xn--and-6ma2c.es/'],
    ['https://shop.example.co.uk/a b', 'https://shop.example.co.uk/a%20b'],
  ])('stores %j in its normal form', (raw, stored) => {
    expect(normalizeDestination(raw)).toBe(stored);
  });

  it.each([
    ['http', 'http://example.com'],
    ['no scheme', 'example.com'],
    ['a script', 'javascript:alert(1)'],
    ['a user', 'https://ana@example.com'],
    ['a user and a password', 'https://ana:secret@example.com'],
    ['localhost', 'https://localhost'],
    ['localhost with a dot', 'https://localhost.'],
    ['a name under localhost', 'https://app.localhost'],
    ['a single label', 'https://intranet/x'],
    ['an IPv4 address', 'https://93.184.216.34'],
    ['an IPv4 address in hexadecimal', 'https://0x7f.0.0.1'],
    ['an IPv4 address as one number', 'https://2130706433'],
    ['an IPv6 address', 'https://[2606:2800:220:1::1]'],
    ['a printer of the network', 'https://printer.local/'],
    ['a machine of the company', 'https://router.internal./'],
    ['a name for tests', 'https://a.test/'],
    ['another port', 'https://example.com:8443/'],
    ['nothing', ''],
  ])('refuses %s', (_case, raw) => {
    expect(normalizeDestination(raw)).toBeNull();
  });

  it('takes up to 2048 characters, counted in its normal form', () => {
    const base = 'https://example.com/';
    const longest = base + 'a'.repeat(2048 - base.length);
    expect(normalizeDestination(longest)).toBe(longest);
    expect(normalizeDestination(`${longest}a`)).toBeNull();
    // Each of these letters takes six characters once written.
    expect(normalizeDestination(base + 'ñ'.repeat(400))).toBeNull();
  });

  it('is only for clicks on a link, and may be missing in a draft', () => {
    expect(destinationFor('LINK_CLICKS', 'https://example.com')).toBe(
      'https://example.com/',
    );
    expect(destinationFor('LINK_CLICKS', undefined)).toBeNull();
    expect(() => destinationFor('LINK_CLICKS', 'http://example.com')).toThrow(
      expect.objectContaining({ errorCode: 'AD_DESTINATION_INVALID' }),
    );
    for (const objective of ['REACH', 'PROFILE_VISITS', 'MESSAGES'] as const) {
      expect(destinationFor(objective, null)).toBeNull();
      expect(() => destinationFor(objective, 'https://example.com')).toThrow(
        expect.objectContaining({ errorCode: 'AD_DESTINATION_NOT_ALLOWED' }),
      );
    }
  });
});
