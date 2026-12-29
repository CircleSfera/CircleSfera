// Stands for this server when an address names no host of its own.
const HERE = 'http://this-server.invalid';

/**
 * The address under /uploads/ of the file a browser would load from this
 * server at `address`, as the storage writes it: decoded, without query, and
 * without the host when it is one of `ownOrigins`. Null for any other address:
 * one of another host, however much it looks like it, names no file here.
 */
export function uploadAddressHere(
  address: unknown,
  ownOrigins: ReadonlySet<string>,
): string | null {
  if (typeof address !== 'string' || !URL.canParse(address, HERE)) return null;
  const { origin, pathname } = new URL(address, HERE);
  if (origin !== HERE && !ownOrigins.has(origin)) return null;
  try {
    const path = decodeURIComponent(pathname);
    return path.startsWith('/uploads/') ? path : null;
  } catch {
    return null;
  }
}
