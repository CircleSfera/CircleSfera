import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../stores/authStore';
import { apiClient } from './api';
import {
  BATCH_WINDOW_MS,
  clearGrants,
  freshGrant,
  grantedAddress,
  grantOf,
  MAX_PATHS_PER_REQUEST,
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
// `minutes`, as the server's clock says.
function grantEverything(minutes = 15) {
  post.mockImplementation(async (_url, body) => {
    const { paths } = body as { paths: string[] };
    // The Date header counts whole seconds.
    const serverNow = Math.floor(Date.now() / 1000) * 1000;
    return {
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
    const paths = Array.from(
      { length: MAX_PATHS_PER_REQUEST + 5 },
      (_, at) => `/uploads/posts/${at}.jpg`,
    );
    const answers = paths.map((path) => requestGrant(path));
    // The same path asked again while on its way is not asked twice.
    const again = requestGrant(paths[0]);
    expect(post).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][0]).toBe('/media/grants');
    expect(askedPaths(0)).toHaveLength(MAX_PATHS_PER_REQUEST);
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
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    expect(post).toHaveBeenCalledTimes(2);
    expect((await renewed)?.url).toContain('/uploads/g/grant-2/');
  });

  it('counts the lifetime by the server clock, held within what the server gives', async () => {
    // A phone whose clock is an hour behind the server's.
    post.mockImplementation(
      async () =>
        ({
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

  it('gives no grant for a path the server leaves out, or when the request fails, and does not ask again by itself', async () => {
    post.mockResolvedValueOnce({
      data: { expiresAt: new Date(NOW + 15 * MINUTE).toISOString(), urls: {} },
      headers: {},
    } as never);
    const left = requestGrant('/uploads/exports/a.zip');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(await left).toBeNull();

    post.mockRejectedValueOnce(new Error('429'));
    const failed = requestGrant('/uploads/posts/b.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(await failed).toBeNull();

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(post).toHaveBeenCalledTimes(2);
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
