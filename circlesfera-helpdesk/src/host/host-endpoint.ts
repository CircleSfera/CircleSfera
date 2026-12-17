import { randomBytes } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

/** How long a host's previous signing secret is still sent after a new one. */
export const PREVIOUS_SECRET_MS = 24 * 60 * 60 * 1000;

/** This machine, which a host may be on in development and test only. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Addresses that are not a public host on the internet: loopback, private,
 * shared, link-local, unique-local, site-local, unspecified, multicast,
 * reserved and documentation ranges, and the IPv6 forms that carry an IPv4
 * address inside (NAT64, 6to4, IPv4-translated). IPv4-mapped IPv6 forms of
 * the IPv4 ranges are matched by the IPv4 rules.
 */
const INWARD = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], // this network, unspecified
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared address space, cloud metadata included
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata included
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast included
] as const) {
  INWARD.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 96], // unspecified, loopback, the old IPv4-compatible forms
  ['::ffff:0:0:0', 96], // IPv4-translated
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // local-use NAT64
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: any IPv4 address inside
  ['fc00::', 7], // unique-local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local
  ['ff00::', 8], // multicast
] as const) {
  INWARD.addSubnet(address, prefix, 'ipv6');
}

/**
 * Whether a host name points inward by itself: `localhost`, a name under it,
 * or an inward IP literal. Names are not resolved, so a name whose DNS
 * points inward passes: while only the operator sets a host's URL that is
 * the operator's call, but before anyone else can set it the destination
 * must also be checked when the connection is made.
 */
function pointsInward(hostname: string): boolean {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  const address = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  const family = isIP(address);
  if (family === 0) return false;
  return INWARD.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * The base URL of a host's endpoint as it is kept: an origin and an optional
 * path, without a trailing slash; null when the value is not one. It is
 * HTTPS, with no credentials, no query and no fragment, to a host that does
 * not point inward. This machine (localhost, 127.0.0.1, [::1]) is taken, over
 * HTTP or HTTPS, only when `allowLocalHttp` is set (development and test).
 */
export function hostBaseUrlOf(
  value: string,
  allowLocalHttp: boolean,
): string | null {
  if (value.includes('?') || value.includes('#')) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '') return null;
  // A name with a final dot is the same name.
  const hostname = url.hostname.replace(/\.$/, '');
  if (allowLocalHttp && LOCAL_HOSTS.has(hostname)) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  } else if (url.protocol !== 'https:' || pointsInward(hostname)) {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** A new signing secret for a host: 32 random bytes, in base64url. */
export function newHostSigningSecret(): string {
  return randomBytes(32).toString('base64url');
}
