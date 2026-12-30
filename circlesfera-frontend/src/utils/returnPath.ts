// Where a visitor goes back to after signing in: content asks for
// an account, so a signed-out visitor who opens a link to a post or a
// Profile is sent to sign in with that address, and returns to it after.

/** The query parameter of the sign-in and sign-up pages that carries it. */
export const RETURN_PARAM = 'next';

const SIGN_IN = '/accounts/login';

// Pages that a visitor is never sent back to: a sign-in page, where going
// back would land them on a sign-in again, and the pages of a one-time link
// from an email, whose token is spent once used and must not be copied into
// the sign-in address or the history.
const NOT_A_RETURN = new Set([
  SIGN_IN,
  '/accounts/signup',
  '/accounts/emailsignup',
  '/verify-email',
  '/reset-password',
  '/accounts/two-step-reset',
  '/newsletter/unsubscribe',
  '/waitlist/leave',
]);

type Place = { pathname: string; search?: string; hash?: string };

/**
 * The address of this app that `raw` names, or `/` for anything else: an
 * address of another site, one that only looks like a path (`//host`,
 * `/\host`), or a sign-in page.
 */
export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw?.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) {
    return '/';
  }
  try {
    const base = window.location.origin;
    const url = new URL(raw, base);
    // The address is normalised (`/.//x`, `/%2e//x` and `/a/..//x` become
    // `//x`): what is returned is checked again, as the router would read it
    // as another site.
    const path = url.pathname;
    if (
      url.origin !== base ||
      path.startsWith('//') ||
      path.startsWith('/\\') ||
      NOT_A_RETURN.has(path)
    ) {
      return '/';
    }
    return `${path}${url.search}${url.hash}`;
  } catch {
    return '/';
  }
}

/** The sign-in page, carrying the address to return to unless it is home. */
export function signInPathFor(place: Place): string {
  const target = safeReturnPath(
    `${place.pathname}${place.search ?? ''}${place.hash ?? ''}`,
  );
  if (target === '/') return SIGN_IN;
  return `${SIGN_IN}?${RETURN_PARAM}=${encodeURIComponent(target)}`;
}

/** `path` carrying the same address to return to, when there is one. */
export function withReturnPath(path: string, raw: string | null): string {
  const target = safeReturnPath(raw);
  if (target === '/') return path;
  return `${path}?${RETURN_PARAM}=${encodeURIComponent(target)}`;
}
