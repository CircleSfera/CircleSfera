import { apiErrorStatus } from '../utils/apiErrorMessage';

/**
 * Whether a renewal, or a check of the session, failed because the session is
 * over. One that could not be asked for (no connection, a server that is down,
 * too many tries), or that came late to a session already renewed, says
 * nothing about the session, and nobody is signed out for it.
 */
export function isSessionOver(error: unknown): boolean {
  const status = apiErrorStatus(error);
  if (!status || status === 408 || status === 409 || status === 429) {
    return false;
  }
  return status < 500;
}

// The address that renews each kind of session: a participant's or staff's.
export type RenewalPath = '/auth/refresh' | '/admin-auth/refresh';

// How long the access cookie of each session lives once the server sets it:
// the cookie's own lifetime and its token's on the server. The server does
// not say it in its answers, so the app keeps the same figures.
export const ACCESS_LIFETIME_MS: Record<RenewalPath, number> = {
  '/auth/refresh': 15 * 60_000,
  '/admin-auth/refresh': 10 * 60_000,
};

// The session is renewed this long before its access cookie runs out, so a
// file or request on its way at that moment still carries a valid one.
export const RENEW_AHEAD_MS = 3 * 60_000;

// When the session was last given a new access cookie, kept in this tab and
// shared with the other tabs of the same browser, which share the cookie.
// It holds a time only, never a token.
const renewedAt = new Map<RenewalPath, number>();

export function renewalStorageKey(path: RenewalPath): string {
  return `circlesfera:session-renewed-at${path}`;
}

function storage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

// The id of the renewal that has no answer yet. The server may have done it:
// sent again with the same id, by any tab and however late, it is known as
// the same one and not taken for a stolen session. It is of no use without
// the session's cookie, which no script can read.
const unanswered = new Map<RenewalPath, string>();
const renewalIdKey = (path: RenewalPath) =>
  `circlesfera:session-renewal-id${path}`;

export function unansweredRenewal(path: RenewalPath): string | null {
  let kept: string | null | undefined;
  try {
    kept = storage()?.getItem(renewalIdKey(path));
  } catch {
    // Only this tab knows, then.
  }
  // What could not be written, with the storage full, is known here only.
  return kept ?? unanswered.get(path) ?? null;
}

export function startRenewal(path: RenewalPath): string {
  const id = unansweredRenewal(path) ?? crypto.randomUUID();
  unanswered.set(path, id);
  try {
    storage()?.setItem(renewalIdKey(path), id);
  } catch {
    // Only this tab knows, then.
  }
  return id;
}

export function endRenewal(path: RenewalPath): void {
  unanswered.delete(path);
  try {
    storage()?.removeItem(renewalIdKey(path));
  } catch {
    // Nothing kept to forget.
  }
}

export function markSessionRenewed(path: RenewalPath, at = Date.now()): void {
  endRenewal(path);
  renewedAt.set(path, at);
  try {
    storage()?.setItem(renewalStorageKey(path), String(at));
  } catch {
    // Without storage this tab still knows; other tabs renew on their own.
  }
}

export function forgetSessionRenewals(): void {
  for (const path of Object.keys(ACCESS_LIFETIME_MS) as RenewalPath[]) {
    renewedAt.delete(path);
    endRenewal(path);
    try {
      storage()?.removeItem(renewalStorageKey(path));
    } catch {
      // Nothing kept to forget.
    }
  }
}

// The latest renewal any tab recorded, or null when none is known. A time
// ahead of the clock (the clock was moved back) is not trusted.
export function lastRenewedAt(
  path: RenewalPath,
  now = Date.now(),
): number | null {
  let stored: number | undefined;
  try {
    const raw = storage()?.getItem(renewalStorageKey(path));
    stored = raw ? Number(raw) : undefined;
  } catch {
    stored = undefined;
  }
  const known = [renewedAt.get(path), stored].filter(
    (at): at is number => typeof at === 'number' && Number.isFinite(at),
  );
  if (known.length === 0) return null;
  const latest = Math.max(...known);
  return latest > now ? null : latest;
}

// How long until the session should be renewed: 0 when it is due now, or
// when nothing says how old its access cookie is.
export function msUntilRenewalDue(path: RenewalPath, now = Date.now()): number {
  const at = lastRenewedAt(path, now);
  if (at === null) return 0;
  return Math.max(0, at + ACCESS_LIFETIME_MS[path] - RENEW_AHEAD_MS - now);
}
