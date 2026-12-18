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
 * screen over several tasks; one frame keeps them together. Paths asked for
 * while a request is on its way wait for it and go together in the next.
 */
export const BATCH_WINDOW_MS = 16;
/**
 * A request that fails for a passing reason (too many requests, the server
 * unavailable, no connection) is sent again after these waits, or as long as
 * the server asks, then given up until a grant is asked for again.
 */
const RETRY_DELAYS_MS = [1_000, 4_000, 15_000] as const;
export const MAX_GRANT_RETRIES = RETRY_DELAYS_MS.length;
const MAX_RETRY_AFTER_MS = 60_000;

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

/**
 * What came of asking for a grant: the grant, or none, `refused` when that
 * is final (the server answered without it, refused the request, or no one
 * is signed in) rather than a request that could not be made.
 */
export interface GrantOutcome {
  grant: MediaGrant | null;
  refused: boolean;
}

const REFUSED: GrantOutcome = { grant: null, refused: true };
const FAILED: GrantOutcome = { grant: null, refused: false };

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

interface Queued {
  path: string;
  resolve: (outcome: GrantOutcome) => void;
}

const grants = new Map<string, MediaGrant>();
const asked = new Map<string, Promise<GrantOutcome>>();
let queued: Queued[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
// This session's requests on their way, or waiting to be sent again.
let inFlight = new Set<object>();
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
  inFlight = new Set();
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const dropped = queued;
  queued = [];
  for (const { resolve } of dropped) resolve(FAILED);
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

// A header of an answer, whatever the case of its name.
function headerOf(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const reader = headers as { get?: (name: string) => unknown };
  const value =
    typeof reader.get === 'function'
      ? reader.get(name)
      : Object.entries(headers).find(
          ([key]) => key.toLowerCase() === name,
        )?.[1];
  return value === undefined || value === null ? null : String(value);
}

// How long a Retry-After header asks to wait: seconds, or a date.
function retryAfterMs(value: string | null, now: number): number | null {
  if (value === null) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

type Attempt =
  | { kind: 'answered'; answer: GrantsAnswer; serverNow: number | null }
  | { kind: 'refused' }
  | { kind: 'failed'; retryAfter: number | null };

async function attempt(paths: string[]): Promise<Attempt> {
  try {
    const response = await apiClient.post<GrantsAnswer>(
      '/media/grants',
      { paths },
      {
        // A passing refusal is read as an answer, for how long to wait.
        validateStatus: (status) =>
          (status >= 200 && status < 300) || status === 429 || status >= 500,
      },
    );
    if (response.status >= 200 && response.status < 300) {
      const date = Date.parse(headerOf(response.headers, 'date') ?? '');
      return {
        kind: 'answered',
        answer: response.data,
        serverNow: Number.isNaN(date) ? null : date,
      };
    }
    return {
      kind: 'failed',
      retryAfter: retryAfterMs(
        headerOf(response.headers, 'retry-after'),
        Date.now(),
      ),
    };
  } catch (error) {
    // No answer at all (no connection) or a passing one may go another
    // time; any other refusal of the request is final.
    const { status, isNetworkError } = (error ?? {}) as {
      status?: number;
      isNetworkError?: boolean;
    };
    if (
      isNetworkError ||
      status === undefined ||
      status === 429 ||
      status >= 500
    ) {
      return { kind: 'failed', retryAfter: null };
    }
    return { kind: 'refused' };
  }
}

function settle(
  batch: Queued[],
  current: boolean,
  outcomeOf: (path: string) => GrantOutcome,
): void {
  for (const { path, resolve } of batch) {
    if (current) asked.delete(path);
    resolve(outcomeOf(path));
  }
}

// Asks for the grants of a batch, and asks again after a passing failure,
// a bounded number of times, with what was asked for meanwhile.
async function ask(batch: Queued[]): Promise<void> {
  const asOf = generation;
  const flight = inFlight;
  const request = {};
  flight.add(request);
  let sending = batch;
  try {
    for (let retry = 0; ; retry += 1) {
      const startedAt = Date.now();
      const result = await attempt(sending.map(({ path }) => path));
      if (asOf !== generation) {
        settle(sending, false, () => FAILED);
        return;
      }
      if (result.kind === 'answered') {
        const { answer } = result;
        const expiresAt =
          startedAt + lifetimeOf(answer, result.serverNow ?? startedAt);
        settle(sending, true, (path) => {
          const address = answer?.urls?.[path];
          if (typeof address !== 'string' || !address.startsWith(GRANT_PATH)) {
            return REFUSED;
          }
          const grant = { url: `${apiSite()}${address}`, expiresAt };
          grants.set(path, grant);
          return { grant, refused: false };
        });
        return;
      }
      if (result.kind === 'refused') {
        settle(sending, true, () => REFUSED);
        return;
      }
      if (retry >= RETRY_DELAYS_MS.length) {
        settle(sending, true, () => FAILED);
        return;
      }
      const wait = Math.min(
        MAX_RETRY_AFTER_MS,
        result.retryAfter ?? RETRY_DELAYS_MS[retry],
      );
      await new Promise((done) => setTimeout(done, wait));
      if (asOf !== generation) {
        settle(sending, false, () => FAILED);
        return;
      }
      sending = [
        ...sending,
        ...queued.splice(0, MAX_PATHS_PER_REQUEST - sending.length),
      ];
    }
  } finally {
    flight.delete(request);
    // What was asked for while this request was on its way goes now.
    if (flight === inFlight && flight.size === 0 && queued.length > 0) {
      flush();
    }
  }
}

function flush(): void {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  // A request on its way takes what is asked meanwhile when it returns.
  if (inFlight.size > 0) return;
  const batch = queued;
  queued = [];
  for (let at = 0; at < batch.length; at += MAX_PATHS_PER_REQUEST) {
    void ask(batch.slice(at, at + MAX_PATHS_PER_REQUEST));
  }
}

/**
 * A grant for the stored file at `path` (storedFilePath), and whether its
 * absence is final. One on hand that is still good answers at once, unless
 * `renew` asks for a new one (a file refused with it). Paths asked for
 * together go in one request, and a path already asked for is not asked for
 * twice. Refused when no one is signed in, or when the server answers without
 * the path or refuses the request; not refused when the request could not be
 * made, after it was tried again a few times.
 */
export function askGrant(
  path: string,
  { renew = false }: { renew?: boolean } = {},
): Promise<GrantOutcome> {
  if (!renew) {
    const fresh = freshGrant(path);
    if (fresh) return Promise.resolve({ grant: fresh, refused: false });
  }
  const pending = asked.get(path);
  if (pending) return pending;
  if (!useAuthStore.getState().isAuthenticated) {
    return Promise.resolve(REFUSED);
  }
  watchSession();
  const promise = new Promise<GrantOutcome>((resolve) => {
    queued.push({ path, resolve });
  });
  asked.set(path, promise);
  if (inFlight.size === 0) flushTimer ??= setTimeout(flush, BATCH_WINDOW_MS);
  return promise;
}

/** The grant of askGrant, or null with none. */
export function requestGrant(
  path: string,
  options: { renew?: boolean } = {},
): Promise<MediaGrant | null> {
  return askGrant(path, options).then(({ grant }) => grant);
}
