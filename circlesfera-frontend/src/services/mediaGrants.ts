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
const MAX_PATHS_PER_REQUEST = 100;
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
/**
 * Requests start at least this far apart: at most 100 a minute, under the
 * server's 120. Paths asked for meanwhile go together in the next.
 */
export const MIN_REQUEST_GAP_MS = 600;
/**
 * A request with no answer by then is given up and taken as a passing
 * failure: one that hangs (a connection gone after a network switch) would
 * otherwise hold every path asked for after it.
 */
export const GRANT_REQUEST_TIMEOUT_MS = 10_000;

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
 * is signed in) rather than a request that could not be made. `ended` when
 * the session it was asked for ended (a sign-out, a switch of Profile)
 * before the answer: final for that session, and nothing granted to it is to
 * be used any more.
 */
export interface GrantOutcome {
  grant: MediaGrant | null;
  refused: boolean;
  ended?: boolean;
}

const REFUSED: GrantOutcome = { grant: null, refused: true };
const FAILED: GrantOutcome = { grant: null, refused: false };
const ENDED: GrantOutcome = { grant: null, refused: true, ended: true };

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
// This session's requests on their way, or waiting to be sent again, with
// what each is asking for.
interface Flight {
  sending: Queued[];
}
let inFlight = new Set<Flight>();
let lastSentAt = Number.NEGATIVE_INFINITY;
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
  // Whatever was asked for that session ends now, the requests on their way
  // too: their answers are dropped when they come.
  const dropped = [
    ...queued,
    ...Array.from(inFlight).flatMap(({ sending }) => sending),
  ];
  queued = [];
  inFlight = new Set();
  // The server counts requests per session: the next one owes nothing to
  // the last of the session before.
  lastSentAt = Number.NEGATIVE_INFINITY;
  for (const { resolve } of dropped) resolve(ENDED);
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

// The headers of an answer as name and value, the names as sent.
function headerEntries(headers: unknown): Array<[string, unknown]> {
  if (!headers || typeof headers !== 'object') return [];
  const json = (headers as { toJSON?: () => object }).toJSON;
  return Object.entries(
    typeof json === 'function' ? json.call(headers) : headers,
  );
}

// A header of an answer, whatever the case of its name.
function headerOf(headers: unknown, name: string): string | null {
  const value = headerEntries(headers).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
  return value === undefined || value === null ? null : String(value);
}

// How long a Retry-After header asks to wait: seconds, or a date.
function retryAfterMs(value: string, now: number): number | null {
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

// How long a refusal for too many requests asks to wait: the longest of its
// Retry-After headers. The API's throttler names each after the limit that
// was reached (Retry-After-short), and sends the plain one for an unnamed
// limit only.
function retryAfterOf(headers: unknown, now: number): number | null {
  let longest: number | null = null;
  for (const [key, value] of headerEntries(headers)) {
    if (!/^retry-after(-.+)?$/i.test(key) || value == null) continue;
    const wait = retryAfterMs(String(value), now);
    if (wait !== null && (longest === null || wait > longest)) longest = wait;
  }
  return longest;
}

// The request, or a passing failure when it has no answer in time. It is
// dropped then, so one still waiting for something before it is sent (the
// CSRF token) is never sent late, beside its retry.
function inTime<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const dropped = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        Object.assign(new Error('No answer in time'), { isNetworkError: true }),
      );
      dropped.abort();
    }, GRANT_REQUEST_TIMEOUT_MS);
  });
  return Promise.race([send(dropped.signal), late]).finally(() =>
    clearTimeout(timer),
  );
}

type Attempt =
  | { kind: 'answered'; answer: GrantsAnswer; serverNow: number | null }
  | { kind: 'refused' }
  | { kind: 'failed'; retryAfter: number | null };

async function attempt(paths: string[]): Promise<Attempt> {
  lastSentAt = Date.now();
  try {
    const response = await inTime((signal) =>
      apiClient.post<GrantsAnswer>(
        '/media/grants',
        { paths },
        {
          signal,
          // A passing refusal is read as an answer, for how long to wait.
          validateStatus: (status) =>
            (status >= 200 && status < 300) || status === 429 || status >= 500,
        },
      ),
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
      retryAfter: retryAfterOf(response.headers, Date.now()),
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
  const flights = inFlight;
  const flight: Flight = { sending: batch };
  flights.add(flight);
  try {
    for (let retry = 0; ; retry += 1) {
      const startedAt = Date.now();
      const result = await attempt(flight.sending.map(({ path }) => path));
      const sending = flight.sending;
      // The session ended meanwhile: its paths were answered then.
      if (asOf !== generation) return;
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
      const wait = Math.max(
        Math.min(
          MAX_RETRY_AFTER_MS,
          result.retryAfter ?? RETRY_DELAYS_MS[retry],
        ),
        gapLeft(),
      );
      await new Promise((done) => setTimeout(done, wait));
      if (asOf !== generation) return;
      flight.sending = [
        ...sending,
        ...queued.splice(0, MAX_PATHS_PER_REQUEST - sending.length),
      ];
    }
  } finally {
    flights.delete(flight);
    // What was asked for while this request was on its way goes next.
    if (flights === inFlight) schedule();
  }
}

// What is left of the gap after the last request. Never more than the gap:
// a clock set back would otherwise hold every request.
function gapLeft(): number {
  return Math.min(
    MIN_REQUEST_GAP_MS,
    Math.max(0, lastSentAt + MIN_REQUEST_GAP_MS - Date.now()),
  );
}

// Sends the next request when none is on its way: a frame after the first
// path of it was asked for, and no sooner than the gap after the last.
function schedule(): void {
  if (flushTimer !== null || inFlight.size > 0 || queued.length === 0) return;
  flushTimer = setTimeout(flush, Math.max(BATCH_WINDOW_MS, gapLeft()));
}

function flush(): void {
  flushTimer = null;
  if (inFlight.size > 0) return;
  const batch = queued.splice(0, MAX_PATHS_PER_REQUEST);
  if (batch.length > 0) void ask(batch);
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
  schedule();
  return promise;
}

/** The grant of askGrant, or null with none. */
export function requestGrant(
  path: string,
  options: { renew?: boolean } = {},
): Promise<MediaGrant | null> {
  return askGrant(path, options).then(({ grant }) => grant);
}
