import { hostOf } from '../../common/config/origin.config.js';

/** Whether an address is a full one of the web, with its host. */
export function isWebAddress(address: string): boolean {
  return /^https?:\/\//i.test(address) && URL.canParse(address);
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
