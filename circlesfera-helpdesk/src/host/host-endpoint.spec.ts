import { describe, expect, it } from 'vitest';
import { hostBaseUrlOf, newHostSigningSecret } from './host-endpoint.js';

describe("the base URL of a host's endpoint", () => {
  it.each([
    ['https://host.example.com', 'https://host.example.com'],
    ['https://host.example.com/', 'https://host.example.com'],
    [
      'https://host.example.com/api/helpdesk',
      'https://host.example.com/api/helpdesk',
    ],
    [
      'https://host.example.com/api/helpdesk//',
      'https://host.example.com/api/helpdesk',
    ],
    ['https://Host.Example.com:8443/x', 'https://host.example.com:8443/x'],
  ])('takes %s as %s', (value, kept) => {
    expect(hostBaseUrlOf(value, false)).toBe(kept);
  });

  it.each([
    ['plain HTTP', 'http://host.example.com'],
    [
      'plain HTTP to this machine, outside development and test',
      'http://localhost:4000',
    ],
    ['a query', 'https://host.example.com/helpdesk?key=1'],
    ['an empty query', 'https://host.example.com/helpdesk?'],
    ['a fragment', 'https://host.example.com/helpdesk#part'],
    ['a user', 'https://user@host.example.com'],
    ['a user and a password', 'https://user:pass@host.example.com'],
    ['another scheme', 'ftp://host.example.com'],
    ['no scheme', 'host.example.com'],
    ['nothing', ''],
    ['not a URL', 'not a url'],
  ])('refuses %s', (_label, value) => {
    expect(hostBaseUrlOf(value, false)).toBeNull();
  });

  it('takes this machine, over HTTP or HTTPS, only when allowed', () => {
    for (const value of [
      'http://localhost:4000/helpdesk',
      'https://localhost:4000',
      'http://127.0.0.1:4000',
      'http://[::1]:4000',
    ]) {
      expect(hostBaseUrlOf(value, true)).toBe(value);
      expect(hostBaseUrlOf(value, false)).toBeNull();
    }
    expect(hostBaseUrlOf('ftp://localhost', true)).toBeNull();
    expect(hostBaseUrlOf('http://host.example.com', true)).toBeNull();
    expect(hostBaseUrlOf('https://localhost.example.com', false)).toBe(
      'https://localhost.example.com',
    );
  });

  it.each([
    ['localhost', 'https://localhost'],
    ['localhost with a final dot', 'https://localhost./helpdesk'],
    ['localhost in capitals', 'https://LOCALHOST'],
    ['a name under localhost', 'https://api.localhost'],
    ['a name under localhost with a final dot', 'https://api.localhost.'],
    ['IPv4 loopback', 'https://127.0.0.1'],
    ['IPv4 loopback, elsewhere in its range', 'https://127.1.2.3'],
    ['IPv4 loopback as one number', 'https://2130706433'],
    ['IPv4 loopback in hex', 'https://0x7f.1'],
    ['IPv4 loopback with a final dot', 'https://127.0.0.1.'],
    ['10/8', 'https://10.0.0.5'],
    ['172.16/12, its start', 'https://172.16.0.1'],
    ['172.16/12, its end', 'https://172.31.255.254'],
    ['192.168/16', 'https://192.168.1.10'],
    ['IPv4 link-local, the cloud metadata address', 'https://169.254.169.254'],
    ['IPv4 unspecified', 'https://0.0.0.0'],
    ['IPv4 unspecified, written short', 'https://0'],
    ['IPv6 loopback', 'https://[::1]'],
    ['IPv6 unspecified', 'https://[::]'],
    ['IPv6 link-local', 'https://[fe80::1]'],
    ['IPv6 link-local, elsewhere in fe80::/10', 'https://[febf::1]'],
    ['IPv6 unique-local fc00::/7', 'https://[fc00::1]'],
    ['IPv6 unique-local fd00::/8', 'https://[FD12:3456::1]'],
    ['IPv4-mapped loopback', 'https://[::ffff:127.0.0.1]'],
    ['IPv4-mapped 10/8', 'https://[::ffff:10.1.2.3]'],
    ['IPv4-mapped link-local, in hex', 'https://[::ffff:a9fe:a9fe]'],
    ['IPv4-compatible loopback', 'https://[::127.0.0.1]'],
    ['shared address space 100.64/10, its start', 'https://100.64.0.1'],
    ['the shared-space metadata address', 'https://100.100.100.200'],
    ['shared address space, its end', 'https://100.127.255.254'],
    ['IPv4-mapped shared-space metadata', 'https://[::ffff:100.100.100.200]'],
    ['192.0.0.0/24', 'https://192.0.0.8'],
    ['documentation 192.0.2.0/24', 'https://192.0.2.1'],
    ['benchmarking 198.18.0.0/15', 'https://198.19.255.1'],
    ['documentation 198.51.100.0/24', 'https://198.51.100.7'],
    ['documentation 203.0.113.0/24', 'https://203.0.113.9'],
    ['IPv4 multicast', 'https://224.0.0.1'],
    ['IPv4 multicast, its end', 'https://239.255.255.255'],
    ['IPv4 reserved 240/4', 'https://240.0.0.1'],
    ['IPv4 broadcast', 'https://255.255.255.255'],
    ['NAT64 of the metadata address', 'https://[64:ff9b::a9fe:a9fe]'],
    ['NAT64 of loopback', 'https://[64:ff9b::127.0.0.1]'],
    ['local-use NAT64', 'https://[64:ff9b:1::a9fe:a9fe]'],
    ['6to4 of the metadata address', 'https://[2002:a9fe:a9fe::]'],
    ['6to4 of a public address', 'https://[2002:5db8:d70e::1]'],
    ['IPv4-translated metadata address', 'https://[::ffff:0:a9fe:a9fe]'],
    ['IPv6 site-local', 'https://[fec0::1]'],
    ['IPv6 multicast', 'https://[ff02::1]'],
    ['IPv6 documentation', 'https://[2001:db8::1]'],
  ])('refuses a host that points inward: %s', (_label, value) => {
    expect(hostBaseUrlOf(value, false)).toBeNull();
  });

  it('refuses the private networks in development and test too', () => {
    for (const value of [
      'http://10.0.0.5',
      'https://10.0.0.5',
      'https://192.168.1.10',
      'https://[fd00::1]',
      'https://api.localhost',
      'http://api.localhost',
      'https://127.1.2.3',
    ]) {
      expect(hostBaseUrlOf(value, true)).toBeNull();
    }
  });

  it.each([
    ['a public IPv4 literal', 'https://93.184.215.14', 'https://93.184.215.14'],
    ['just outside 172.16/12', 'https://172.32.0.1', 'https://172.32.0.1'],
    [
      'just before 172.16/12',
      'https://172.15.255.255',
      'https://172.15.255.255',
    ],
    [
      'a public IPv6 literal',
      'https://[2606:4700::1111]',
      'https://[2606:4700::1111]',
    ],
    [
      'an IPv4-mapped public address',
      'https://[::ffff:93.184.215.14]',
      'https://[::ffff:5db8:d70e]',
    ],
    [
      'a name that only looks inward',
      'https://10.0.0.5.example.com',
      'https://10.0.0.5.example.com',
    ],
    [
      'just before 100.64/10',
      'https://100.63.255.255',
      'https://100.63.255.255',
    ],
    ['just after 100.64/10', 'https://100.128.0.1', 'https://100.128.0.1'],
    [
      'just before multicast',
      'https://223.255.255.254',
      'https://223.255.255.254',
    ],
    ['just after 198.18/15', 'https://198.20.0.1', 'https://198.20.0.1'],
    [
      'a public IPv6 next to NAT64',
      'https://[64:ff9c::1]',
      'https://[64:ff9c::1]',
    ],
    ['a public IPv6 next to 6to4', 'https://[2003::1]', 'https://[2003::1]'],
  ])('takes %s', (_label, value, kept) => {
    expect(hostBaseUrlOf(value, false)).toBe(kept);
  });
});

describe('a signing secret', () => {
  it('is 32 random bytes in base64url, new every time', () => {
    const one = newHostSigningSecret();
    const other = newHostSigningSecret();

    expect(one).toMatch(/^[\w-]{43}$/);
    expect(Buffer.from(one, 'base64url')).toHaveLength(32);
    expect(one).not.toBe(other);
  });
});
