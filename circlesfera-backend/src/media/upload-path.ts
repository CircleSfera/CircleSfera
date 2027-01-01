import type { Logger } from '@nestjs/common';

// The name of a video's stream folder: the UUID of the video file.
export const STREAM_FOLDER =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The first segment of a file served with a grant in its address
// (/uploads/g/<token>/<path>). Only the grant's own check decides such an
// address: no stored file lives under it.
export const GRANT_PREFIX = 'g';

// A segment at least this long is left out of a log line: a grant is
// longer, however its address spells it, and is never written to a log.
const LOGGED_SEGMENT_MAX = 100;

/**
 * An address of a stored file as it may be written to a log: any segment
 * long enough to hold a grant is replaced by "-".
 */
export function loggableUploadUri(uri: string): string {
  return uri
    .split('/')
    .map((segment) => (segment.length >= LOGGED_SEGMENT_MAX ? '-' : segment))
    .join('/');
}

// A control character (a line break, NUL, DEL, ...) or half of a UTF-16
// surrogate pair: no stored file is named with one. Nginx's patterns read a
// line break at the end of an address as its end, and a lone surrogate
// cannot be written back into an address.
function hasUnnameableCharacter(path: string): boolean {
  for (const character of path) {
    const point = character.codePointAt(0) ?? 0;
    if (
      point < 0x20 ||
      point === 0x7f ||
      (point >= 0xd800 && point <= 0xdfff)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The address of a stored file as the database rows hold it, without
 * `/uploads/`, or null when the address is not written that way.
 *
 * Nginx passes the raw, undecoded $request_uri (including any query
 * string/fragment) via X-Original-URI, but resolves the file it serves from
 * the decoded, query-stripped path. Matching rows against the raw string
 * would let a crafted suffix (`?x=1`, stray percent-encoding, ...) miss
 * every ownership lookup and fall through to the public-asset default while
 * Nginx still serves the real (protected) file underneath, so the path is
 * normalised the way Nginx's own path resolution would.
 */
export function canonicalUploadPath(
  uri: string,
  logger?: Pick<Logger, 'warn'>,
): string | null {
  let pathOnly = uri.split(/[?#]/, 1)[0] ?? '';
  try {
    pathOnly = decodeURIComponent(pathOnly);
  } catch {
    logger?.warn(
      `Malformed percent-encoding in upload path: ${loggableUploadUri(uri)}`,
    );
    return null;
  }

  // Handles both "/uploads/foo/bar.jpg" and "foo/bar.jpg".
  const normalised = pathOnly.replace(/^\/uploads\//, '');
  // Only a canonical path is looked up: Nginx resolves "./", "%2e/", "//"
  // and the like before it serves the file, but the database rows hold the
  // canonical address, so any other spelling would match no row and fall
  // through to the public-asset default while the protected file is served.
  // Nor is a path with a character no file is named with: Nginx may read
  // the address without it and serve the file it names.
  const segments = normalised.split('/');
  if (
    !normalised ||
    normalised.includes('\\') ||
    hasUnnameableCharacter(normalised) ||
    segments.some(
      (segment) => segment === '' || segment === '.' || segment === '..',
    )
  ) {
    logger?.warn(
      `Rejected non-canonical upload path: ${loggableUploadUri(uri)}`,
    );
    return null;
  }
  return normalised;
}
