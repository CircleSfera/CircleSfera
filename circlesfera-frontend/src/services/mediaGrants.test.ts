import { AxiosHeaders } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../stores/authStore';
import { apiClient } from './api';
import {
  askGrant,
  BATCH_WINDOW_MS,
  clearGrants,
  freshGrant,
  GRANT_REQUEST_TIMEOUT_MS,
  grantedAddress,
  grantOf,
  MAX_GRANT_RETRIES,
  MIN_REQUEST_GAP_MS,
  RENEW_BEFORE_MS,
  requestGrant,
  storedFilePath,
  withGrant,
} from './mediaGrants';

vi.mock('./api', () => ({ apiClient: { post: vi.fn() } }));

const API = 'https://api.test';
const MINUTE = 60_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');
const post = vi.mocked(apiClient.post);

// The server's answer: each path asked for, granted, expiring in
// `minutes`, as the server's clock says, after `latency` milliseconds.
function grantEverything(minutes = 15, latency = 0) {
  post.mockImplementation(async (_url, body) => {
    const { paths } = body as { paths: string[] };
    if (latency > 0) await new Promise((done) => setTimeout(done, latency));
    // The Date header counts whole seconds.
    const serverNow = Math.floor(Date.now() / 1000) * 1000;
    return {
      status: 200,
      data: {
        expiresAt: new Date(serverNow + minutes * MINUTE).toISOString(),
        urls: Object.fromEntries(
          paths.map((path) => [
            path,
            path.replace(
              '/uploads/',
              `/uploads/g/grant-${post.mock.calls.length}/`,
            ),
          ]),
        ),
      },
      headers: { date: new Date(serverNow).toUTCString() },
    } as never;
  });
}

const askedPaths = (call: number) =>
  (post.mock.calls[call][1] as { paths: string[] }).paths;

describe('storedFilePath', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', `${API}/api/v1`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['/uploads/posts/a.jpg', '/uploads/posts/a.jpg'],
    [`${API}/uploads/posts/a.jpg`, '/uploads/posts/a.jpg'],
    ['http://localhost:3000/uploads/avatars/b.png', '/uploads/avatars/b.png'],
    [`${window.location.origin}/uploads/c.mp4?v=2#t=1`, '/uploads/c.mp4'],
    [' /uploads/a%20b.jpg ', '/uploads/a%20b.jpg'],
  ])('gives the path of the stored file %s', (url, path) => {
    expect(storedFilePath(url)).toBe(path);
  });

  it.each([
    ['a granted address', `${API}/uploads/g/abc/posts/a.jpg`],
    ['a relative granted address', '/uploads/g/abc/posts/a.jpg'],
    ['a blob', 'blob:https://app.test/5d1f'],
    ['a data address', 'data:image/png;base64,AAAA'],
    ['another host', 'https://cdn.test/uploads/a.jpg'],
    ['a protocol-relative address elsewhere', '//cdn.test/uploads/a.jpg'],
    ['an address outside /uploads/', `${API}/api/v1/posts`],
    ['a path too long', `/uploads/${'a'.repeat(1020)}.jpg`],
    ['nothing', ''],
    ['null', null],
  ])('gives null for %s', (_name, url) => {
    expect(storedFilePath(url)).toBeNull();
  });
});

describe('granted addresses', () => {
  const grant = { url: `${API}/uploads/g/T1/v/master.m3u8`, expiresAt: 0 };

  it('keeps the query and the fragment of the address it grants', () => {
    expect(grantedAddress('/uploads/v/master.m3u8?v=2#t=3', grant)).toBe(
      `${API}/uploads/g/T1/v/master.m3u8?v=2#t=3`,
    );
  });

  it('reads and replaces the grant of an address', () => {
    const part = `${API}/uploads/g/OLD/v/720/part-3.ts`;
    expect(grantOf(part)).toBe('OLD');
    expect(withGrant(part, 'NEW')).toBe(`${API}/uploads/g/NEW/v/720/part-3.ts`);
    expect(grantOf(`${API}/uploads/v/a.ts`)).toBeNull();
  });
});

describe('the grants of the native apps', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.stubEnv('VITE_API_URL', `${API}/api/v1`);
    clearGrants();
    post.mockReset();
    grantEverything();
    useAuthStore.setState({
      isAuthenticated: true,
      profile: { id: 'profile-1', userId: 'user-1' } as never,
    });
  });

  afterEach(() => {
    clearGrants();
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('asks for the paths of one moment together, at most 100 a request, and each path once', async () => {
    // The server takes at most 100 paths a request: the count is the
    // server's, not the client's own.
    const paths = Array.from(
      { length: 105 },
      (_, at) => `/uploads/posts/${at}.jpg`,
    );
    const answers = paths.map((path) => requestGrant(path));
    // The same path asked again while on its way is not asked twice.
    const again = requestGrant(paths[0]);
    expect(post).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(post).toHaveBeenCalledTimes(1);
    // The rest after the first, no sooner than the gap between requests.
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);

    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][0]).toBe('/media/grants');
    expect(askedPaths(0)).toHaveLength(100);
    expect(askedPaths(1)).toHaveLength(5);
    expect(new Set([...askedPaths(0), ...askedPaths(1)]).size).toBe(
      paths.length,
    );
    const granted = await Promise.all(answers);
    expect(granted[0]?.url).toBe(`${API}/uploads/g/grant-1/posts/0.jpg`);
    expect(await again).toBe(granted[0]);
  });

  it('answers from what it holds until shortly before a grant expires, then asks again', async () => {
    const first = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    const grant = await first;
    // Counted from when the request left.
    expect(grant?.expiresAt).toBe(NOW + BATCH_WINDOW_MS + 15 * MINUTE);

    await vi.advanceTimersByTimeAsync(15 * MINUTE - RENEW_BEFORE_MS - 1000);
    expect(freshGrant('/uploads/posts/a.jpg')).toBe(grant);
    expect(await requestGrant('/uploads/posts/a.jpg')).toBe(grant);
    expect(post).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(freshGrant('/uploads/posts/a.jpg')).toBeNull();
    const renewed = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(post).toHaveBeenCalledTimes(2);
    expect((await renewed)?.url).toContain('/uploads/g/grant-2/');
  });

  it('asks again for a grant still good when told to renew it', async () => {
    const first = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    await first;

    const renewed = requestGrant('/uploads/posts/a.jpg', { renew: true });
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);

    expect(post).toHaveBeenCalledTimes(2);
    expect((await renewed)?.url).toContain('/uploads/g/grant-2/');
  });

  it('counts the lifetime by the server clock, held within what the server gives', async () => {
    // A phone whose clock is an hour behind the server's.
    post.mockImplementation(
      async () =>
        ({
          status: 200,
          data: {
            expiresAt: new Date(NOW + 60 * MINUTE + 12 * MINUTE).toISOString(),
            urls: { '/uploads/a.jpg': '/uploads/g/T/a.jpg' },
          },
          headers: { date: new Date(NOW + 60 * MINUTE).toUTCString() },
        }) as never,
    );
    const answer = requestGrant('/uploads/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect((await answer)?.expiresAt).toBe(NOW + BATCH_WINDOW_MS + 12 * MINUTE);

    // With no clock of the server's, an answer that cannot be right is held
    // to the longest a grant lasts.
    clearGrants();
    post.mockImplementation(
      async () =>
        ({
          status: 200,
          data: {
            expiresAt: new Date(NOW + 60 * MINUTE).toISOString(),
            urls: { '/uploads/a.jpg': '/uploads/g/T/a.jpg' },
          },
          headers: {},
        }) as never,
    );
    const held = requestGrant('/uploads/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    // The request left as the window closed: now.
    expect((await held)?.expiresAt).toBe(Date.now() + 20 * MINUTE);
  });

  it('asks for nothing when no one is signed in', async () => {
    useAuthStore.setState({ isAuthenticated: false, profile: null });

    const answer = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    expect(await answer).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('takes a path the server leaves out, or a request it refuses, as refused, and does not ask again by itself', async () => {
    post.mockResolvedValueOnce({
      status: 200,
      data: { expiresAt: new Date(NOW + 15 * MINUTE).toISOString(), urls: {} },
      headers: {},
    } as never);
    const left = askGrant('/uploads/exports/a.zip');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(await left).toEqual({ grant: null, refused: true });

    post.mockRejectedValueOnce(
      Object.assign(new Error('Bad Request'), { status: 400 }),
    );
    const refusedRequest = askGrant('/uploads/posts/b.jpg');
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);
    expect(await refusedRequest).toEqual({ grant: null, refused: true });

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('gathers the paths asked for while a request is on its way, so a list built over many frames sends few requests', async () => {
    grantEverything(15, 200);
    const answers: Array<Promise<unknown>> = [];
    // One row a frame, for about a second.
    for (let frame = 0; frame < 60; frame += 1) {
      answers.push(requestGrant(`/uploads/posts/${frame}.jpg`));
      await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    }
    await vi.advanceTimersByTimeAsync(1000);

    expect(post.mock.calls.length).toBeLessThanOrEqual(6);
    expect((await Promise.all(answers)).every(Boolean)).toBe(true);
    const asked = post.mock.calls.flatMap((_call, at) => askedPaths(at));
    expect(new Set(asked).size).toBe(60);
    expect(asked).toHaveLength(60);
  });

  it('waits as long as the server asks after a 429, with what was asked meanwhile, and then grants', async () => {
    post.mockResolvedValueOnce({
      status: 429,
      data: {},
      headers: { 'retry-after': '3' },
    } as never);
    const first = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(post).toHaveBeenCalledTimes(1);
    const meanwhile = requestGrant('/uploads/posts/b.jpg');

    await vi.advanceTimersByTimeAsync(2900);
    expect(post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);

    expect(post).toHaveBeenCalledTimes(2);
    expect(askedPaths(1).sort()).toEqual([
      '/uploads/posts/a.jpg',
      '/uploads/posts/b.jpg',
    ]);
    expect((await first)?.url).toContain('/uploads/g/');
    expect((await meanwhile)?.url).toContain('/uploads/g/');
  });

  it('waits as long as the throttle asks, in the header named after the limit it hit', async () => {
    // As the API's throttler answers this route: its limit is named short,
    // and Retry-After carries the name.
    post.mockResolvedValueOnce({
      status: 429,
      data: { message: 'ThrottlerException: Too Many Requests' },
      headers: new AxiosHeaders(
        'X-RateLimit-Limit-short: 120\r\nRetry-After-short: 60\r\nRetry-After-medium: 5',
      ),
    } as never);
    const answer = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    // The longest of the waits it names.
    await vi.advanceTimersByTimeAsync(59_000);
    expect(post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_100);

    expect(post).toHaveBeenCalledTimes(2);
    expect((await answer)?.url).toContain('/uploads/g/');
  });

  it('gives up on a request with no answer after a while and sends it again, with what was asked meanwhile', async () => {
    // A connection that went away without a word (a network switch).
    post.mockImplementationOnce(() => new Promise(() => {}));
    const first = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    const signal = post.mock.calls[0][2]?.signal as AbortSignal;
    const meanwhile = requestGrant('/uploads/posts/b.jpg');

    await vi.advanceTimersByTimeAsync(GRANT_REQUEST_TIMEOUT_MS - 100);
    expect(post).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);
    // Taken as a passing failure: dropped, so it is not sent late, and tried
    // again after the first wait.
    await vi.advanceTimersByTimeAsync(100 + 1_000);
    expect(signal.aborted).toBe(true);

    expect(post).toHaveBeenCalledTimes(2);
    expect(askedPaths(1).sort()).toEqual([
      '/uploads/posts/a.jpg',
      '/uploads/posts/b.jpg',
    ]);
    expect((await first)?.url).toContain('/uploads/g/');
    expect((await meanwhile)?.url).toContain('/uploads/g/');
  });

  it('sends at most about 100 requests a minute, however fast new paths come, and grants every one', async () => {
    // A quick server, and a new picture every 50 ms for a minute.
    grantEverything(15, 50);
    const answers: Array<Promise<unknown>> = [];
    for (let at = 0; at < 1200; at += 1) {
      answers.push(requestGrant(`/uploads/posts/${at}.jpg`));
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(2_000);

    expect(post.mock.calls.length).toBeLessThanOrEqual(101);
    expect((await Promise.all(answers)).every(Boolean)).toBe(true);
  });

  it('ends what is on its way when the session changes, as a refusal, at once', async () => {
    post.mockImplementationOnce(() => new Promise(() => {}));
    const onItsWay = askGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    const queuedMeanwhile = askGrant('/uploads/posts/b.jpg');

    clearGrants();

    const ended = { grant: null, refused: true, ended: true };
    expect(await onItsWay).toEqual(ended);
    expect(await queuedMeanwhile).toEqual(ended);
  });

  it('tries a request that keeps failing a bounded number of times, then waits to be asked again', async () => {
    post.mockResolvedValue({ status: 503, data: {}, headers: {} } as never);
    const answer = askGrant('/uploads/posts/a.jpg');

    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    expect(post).toHaveBeenCalledTimes(1 + MAX_GRANT_RETRIES);
    expect(await answer).toEqual({ grant: null, refused: false });
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(post).toHaveBeenCalledTimes(1 + MAX_GRANT_RETRIES);

    // With no connection at all, the same.
    post.mockReset();
    post.mockRejectedValue(
      Object.assign(new Error('Network Error'), { isNetworkError: true }),
    );
    const offline = askGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(post).toHaveBeenCalledTimes(1 + MAX_GRANT_RETRIES);
    expect(await offline).toEqual({ grant: null, refused: false });
  });

  it.each([
    ['signing out', { isAuthenticated: false, profile: null }],
    [
      'switching to another Profile',
      { profile: { id: 'profile-2', userId: 'user-1' } },
    ],
    [
      'another person signing in',
      { profile: { id: 'profile-1', userId: 'user-2' } },
    ],
  ])(
    'forgets every grant on %s, and an answer still on its way',
    async (_name, change) => {
      const held = requestGrant('/uploads/posts/a.jpg');
      await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
      await held;
      expect(freshGrant('/uploads/posts/a.jpg')).not.toBeNull();

      // An answer asked for before the change arrives after it.
      let answer: (value: unknown) => void = () => {};
      post.mockImplementationOnce(
        () =>
          new Promise((done) => {
            answer = done;
          }) as never,
      );
      const late = requestGrant('/uploads/posts/b.jpg');
      await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

      useAuthStore.setState(change as never);
      answer({
        status: 200,
        data: {
          expiresAt: new Date(NOW + 15 * MINUTE).toISOString(),
          urls: { '/uploads/posts/b.jpg': '/uploads/g/OLD/posts/b.jpg' },
        },
        headers: {},
      });

      expect(await late).toBeNull();
      expect(freshGrant('/uploads/posts/a.jpg')).toBeNull();
      expect(freshGrant('/uploads/posts/b.jpg')).toBeNull();
    },
  );

  it('keeps its grants when nothing about the session changes', async () => {
    const held = requestGrant('/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    await held;

    useAuthStore.setState({ isCreatorModeActive: true });

    expect(freshGrant('/uploads/posts/a.jpg')).not.toBeNull();
  });
});
