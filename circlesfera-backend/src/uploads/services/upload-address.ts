import { hostOf } from '../../common/config/origin.config.js';

/** Whether an address is a full one of the web, with its host. */
export function isWebAddress(address: string): boolean {
  return /^https?:\/\//i.test(address) && URL.canParse(address);
}

/**
 * How a storage may write the file a full address leads to: with neither
 * query, fragment nor user, decoded, and with either scheme.
 */
export function plainForms(address: string): string[] {
  const { host, pathname } = new URL(address);
  let file = pathname;
  try {
    file = decodeURIComponent(pathname);
  } catch {
    // Not a name any storage writes.
  }
  return ['https', 'http'].map(
    (scheme) => `${scheme}://${host.replace(/\.(?=:|$)/, '')}${file}`,
  );
}

/**
 * The address of a file under /uploads/ of this server as the storage writes
 * it: without the host (nor the query) when it is written with one of
 * `ownHosts`, and as it is when it has no host. Null for any other address:
 * one of another host, however much it looks like it, names no file here.
 */
export function uploadAddressHere(
  address: unknown,
  ownHosts: ReadonlySet<string>,
): string | null {
  if (typeof address !== 'string') return null;
  let file = address;
  if (isWebAddress(address)) {
    if (!ownHosts.has(hostOf(address) ?? '')) return null;
    file = new URL(address).pathname;
  }
  return file.startsWith('/uploads/') ? file : null;
}
