import { Capacitor } from '@capacitor/core';
import { useAuthStore } from '../stores/authStore';
import { apiClient } from './api';

// Stored files in the native apps. Every file under /uploads/ needs a
// session, and the apps load files from another origin than the API's, so
// an image, a video or a sound never carries the session cookie. The API
// answers short-lived grants instead: an address of the form
// /uploads/g/<grant>/<path>, which works with no cookie for the session that
// asked for it. The web app is on the API's own origin and never uses them.

/** At most this many paths go in one request, the server's limit. */
export const MAX_PATHS_PER_REQUEST = 100;
/** A grant is used until this long before it expires, then asked again. */
export const RENEW_BEFORE_MS = 2 * 60_000;
/**
 * Paths asked for within this window go in one request. React may build a
 * screen over several tasks; one frame keeps them together.
 */
export const BATCH_WINDOW_MS = 16;

// The server's grants last between 10 and 20 minutes from when they are
// issued, which is after the request left: the lifetime it answers, counted
// from the request, is held inside that range, so a phone whose clock is
// wrong neither keeps a grant past its end by more than the margin nor asks
// again at every use.
const MIN_LIFETIME_MS = 10 * 60_000;
const MAX_LIFETIME_MS = 20 * 60_000;
const MAX_PATH_LENGTH = 1024;
const GRANT_PATH = '/uploads/g/';
const GRANT_ADDRESS = /\/uploads\/g\/[^/]+\//;

/** A grant to read one stored file, as the app keeps it. */
export interface MediaGrant {
  /** The granted address, absolute, on the API's origin. */
  url: string;
  /** When the grant stops working, in this device's milliseconds. */
  expiresAt: number;
}

interface GrantsAnswer {
  expiresAt: string;
  urls: Record<string, string>;
}

/** Whether this is the iOS or Android app rather than the web app. */
export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

// Scheme and host, compared as written: the origin of an address on a
// custom scheme (capacitor://localhost) is opaque, so two of them never
// compare equal as origins.
function siteOf(url: URL): string {
  return `${url.protocol}//${url.host}`;
}

function apiSite(): string {
  return siteOf(
    new URL(
      import.meta.env.VITE_API_URL || 'http://localhost:3000',
      window.location.href,
    ),
  );
}

// Where stored files are served from: the app's own address (the backend
// answers relative addresses), the API's, and the development address the
// backend writes into some records (sanitizeUrl rewrites it).
function storedFileSites(): Set<string> {
  return new Set([
    siteOf(new URL(window.location.href)),
    apiSite(),
    'http://localhost:3000',
    'https://localhost:3000',
  ]);
}

/**
 * The /uploads/... path of an address that names a stored file, or null:
 * for a granted address, a blob: or data: address, another host, or a path
 * longer than the server takes.
 */
export function storedFilePath(url: string | null | undefined): string | null {
  const value = url?.trim();
  if (!value || /^(blob|data):/i.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value, window.location.href);
  } catch {
    return null;
  }
  const path = parsed.pathname;
  if (
    !path.startsWith('/uploads/') ||
    path.startsWith(GRANT_PATH) ||
    path.length > MAX_PATH_LENGTH ||
    !storedFileSites().has(siteOf(parsed))
  ) {
    return null;
  }
  return path;
}

/**
 * The address to load `url` from with `grant`: the granted address, with
 * the query and the fragment of `url` (a video's #t=, a version query).
 */
export function grantedAddress(url: string, grant: MediaGrant): string {
  try {
    const parsed = new URL(url, window.location.href);
    return `${grant.url}${parsed.search}${parsed.hash}`;
  } catch {
    return grant.url;
  }
}

/** The grant of a granted address, or null when it is not one. */
export function grantOf(url: string): string | null {
  const match = /\/uploads\/g\/([^/]+)\//.exec(url);
  return match ? match[1] : null;
}

/** A granted address with its grant replaced by `grant`. */
export function withGrant(url: string, grant: string): string {
  return url.replace(GRANT_ADDRESS, `${GRANT_PATH}${grant}/`);
}

const grants = new Map<string, MediaGrant>();
const asked = new Map<string, Promise<MediaGrant | null>>();
let queued: Array<{
  path: string;
  resolve: (grant: MediaGrant | null) => void;
}> = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
// Bumped whenever the grants on hand stop being this session's: an answer
// to a request made before is dropped.
let generation = 0;
let watchingSession = false;

/** The grant on hand for `path`, while it is good for some time yet. */
export function freshGrant(
  path: string,
  now: number = Date.now(),
): MediaGrant | null {
  const grant = grants.get(path);
  return grant && now < grant.expiresAt - RENEW_BEFORE_MS ? grant : null;
}

/**
 * Forgets every grant, and every answer still on its way. A grant names the
 * person, the Profile and the sign-in of the session that asked for it:
 * after a sign-out or a switch it would show files as someone else.
 */
export function clearGrants(): void {
  generation += 1;
  grants.clear();
  asked.clear();
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const dropped = queued;
  queued = [];
  for (const { resolve } of dropped) resolve(null);
}

function watchSession(): void {
  if (watchingSession) return;
  watchingSession = true;
  useAuthStore.subscribe((state, previous) => {
    if (
      state.isAuthenticated !== previous.isAuthenticated ||
      state.profile?.id !== previous.profile?.id ||
      state.profile?.userId !== previous.profile?.userId
    ) {
      clearGrants();
    }
  });
}

function lifetimeOf(answer: GrantsAnswer, serverNow: number): number {
  const expiresAt = Date.parse(answer.expiresAt);
  if (Number.isNaN(expiresAt)) return MIN_LIFETIME_MS;
  return Math.min(
    MAX_LIFETIME_MS,
    Math.max(MIN_LIFETIME_MS, expiresAt - serverNow),
  );
}

async function ask(
  batch: Array<{ path: string; resolve: (grant: MediaGrant | null) => void }>,
): Promise<void> {
  const asOf = generation;
  const startedAt = Date.now();
  let answer: GrantsAnswer | null = null;
  let serverNow = startedAt;
  try {
    const response = await apiClient.post<GrantsAnswer>('/media/grants', {
      paths: batch.map(({ path }) => path),
    });
    answer = response.data;
    const date = Date.parse(String(response.headers?.date ?? ''));
    if (!Number.isNaN(date)) serverNow = date;
  } catch {
    // A refused or failed request leaves its files without a grant: they
    // show as they would with none, and nothing asks again by itself.
  }
  const current = asOf === generation;
  const expiresAt = answer
    ? startedAt + lifetimeOf(answer, serverNow)
    : startedAt;
  for (const { path, resolve } of batch) {
    const address = answer?.urls?.[path];
    const grant =
      current && typeof address === 'string' && address.startsWith(GRANT_PATH)
        ? { url: `${apiSite()}${address}`, expiresAt }
        : null;
    if (grant) grants.set(path, grant);
    if (current) asked.delete(path);
    resolve(grant);
  }
}

function flush(): void {
  flushTimer = null;
  const batch = queued;
  queued = [];
  for (let at = 0; at < batch.length; at += MAX_PATHS_PER_REQUEST) {
    void ask(batch.slice(at, at + MAX_PATHS_PER_REQUEST));
  }
}

/**
 * A grant for the stored file at `path` (storedFilePath). One on hand that
 * is still good answers at once, unless `renew` asks for a new one (a file
 * refused with it). Paths asked for together go in one request, and a path
 * already asked for is not asked for twice. Null when no one is signed in,
 * when the request fails, or when the server grants nothing for the path.
 */
export function requestGrant(
  path: string,
  { renew = false }: { renew?: boolean } = {},
): Promise<MediaGrant | null> {
  if (!renew) {
    const fresh = freshGrant(path);
    if (fresh) return Promise.resolve(fresh);
  }
  const pending = asked.get(path);
  if (pending) return pending;
  if (!useAuthStore.getState().isAuthenticated) return Promise.resolve(null);
  watchSession();
  const promise = new Promise<MediaGrant | null>((resolve) => {
    queued.push({ path, resolve });
  });
  asked.set(path, promise);
  flushTimer ??= setTimeout(flush, BATCH_WINDOW_MS);
  return promise;
}
