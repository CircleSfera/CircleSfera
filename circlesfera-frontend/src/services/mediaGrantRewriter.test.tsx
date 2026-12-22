import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PostGrid from '../components/profile/PostGrid';
import UserAvatar from '../components/UserAvatar';
import { useAuthStore } from '../stores/authStore';
import { renderWithProviders } from '../test/test-utils';
import type { Post } from '../types';
import { initialsAvatarUrl } from '../utils/initialsAvatar';
import { apiClient } from './api';
import {
  grantStoredMedia,
  RENEWAL_CHECK_MS,
  watchStoredMedia,
} from './mediaGrantRewriter';
import {
  BATCH_WINDOW_MS,
  clearGrants,
  MAX_GRANT_RETRIES,
  MIN_REQUEST_GAP_MS,
} from './mediaGrants';
import { retryMediaAfterRenewal } from './mediaSession';

vi.mock('./api', () => ({ apiClient: { post: vi.fn() } }));
vi.mock('./mediaSession', () => ({
  retryMediaAfterRenewal: vi.fn(() => () => {}),
}));

const API = 'https://api.test';
const MINUTE = 60_000;
const FAKED: Array<
  'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval' | 'Date'
> = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'];
const post = vi.mocked(apiClient.post);

// How many times the server has been asked; each answer names its grants
// after it, so a renewed grant is a new address.
let answers = 0;
// Paths the server leaves out of its answers.
let refused = new Set<string>();

function grantAsked() {
  post.mockImplementation(async (_url, body) => {
    answers += 1;
    const { paths } = body as { paths: string[] };
    const serverNow = Math.floor(Date.now() / 1000) * 1000;
    return {
      status: 200,
      data: {
        expiresAt: new Date(serverNow + 15 * MINUTE).toISOString(),
        urls: Object.fromEntries(
          paths
            .filter((path) => !refused.has(path))
            .map((path) => [
              path,
              path.replace('/uploads/', `/uploads/g/G${answers}/`),
            ]),
        ),
      },
      headers: { date: new Date(serverNow).toUTCString() },
    } as never;
  });
}

const granted = (path: string, answer = 1) =>
  `${API}${path.replace('/uploads/', `/uploads/g/G${answer}/`)}`;

// Lets the batch go and its answer be written.
const settle = () =>
  new Promise((done) => setTimeout(done, BATCH_WINDOW_MS + 20));
// The same for a request after another: requests keep a gap between them.
const settleNext = () =>
  new Promise((done) => setTimeout(done, MIN_REQUEST_GAP_MS + 20));

// Every value an attribute of `element` ever had, from now on.
function historyOf(element: Element, attribute: string): () => string[] {
  const seen: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.oldValue !== null) seen.push(record.oldValue);
    }
  });
  observer.observe(element, {
    attributes: true,
    attributeFilter: [attribute],
    attributeOldValue: true,
  });
  return () => {
    for (const record of observer.takeRecords()) {
      if (record.oldValue !== null) seen.push(record.oldValue);
    }
    const now = element.getAttribute(attribute);
    return now === null ? seen : [...seen, now];
  };
}

function playing(video: HTMLMediaElement, at: number) {
  let time = at;
  Object.defineProperty(video, 'paused', { configurable: true, value: false });
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => time,
    set: (value: number) => {
      time = value;
    },
  });
  return video;
}

describe('stored files in the native apps', () => {
  let stop: () => void;

  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', `${API}/api/v1`);
    answers = 0;
    refused = new Set();
    clearGrants();
    post.mockReset();
    grantAsked();
    HTMLMediaElement.prototype.load = vi.fn();
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    useAuthStore.setState({
      isAuthenticated: true,
      profile: { id: 'profile-1', userId: 'user-1' } as never,
    });
    stop = grantStoredMedia();
  });

  afterEach(() => {
    stop();
    document.body.innerHTML = '';
    clearGrants();
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('never gives an image the address with no grant, and gives it the granted one when it comes', async () => {
    // React writes an element's attributes before it is in the page.
    const img = document.createElement('img');
    const history = historyOf(img, 'src');
    img.setAttribute('src', '/uploads/posts/a.jpg');

    expect(img.hasAttribute('src')).toBe(false);
    expect(img.src).toBe('');
    expect(img.getAttribute('data-grant-src')).toBe('/uploads/posts/a.jpg');
    document.body.append(img);

    await settle();

    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg'));
    expect(img.hasAttribute('data-grant-src')).toBe(false);
    expect(history()).toEqual([granted('/uploads/posts/a.jpg')]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('writes a grant it holds at once, with the address query and fragment', async () => {
    const first = document.createElement('img');
    first.setAttribute('src', '/uploads/posts/a.jpg');
    await settle();

    const second = document.createElement('img');
    second.src = '/uploads/posts/a.jpg?v=2';
    expect(second.getAttribute('src')).toBe(
      `${granted('/uploads/posts/a.jpg')}?v=2`,
    );
    const video = document.createElement('video');
    video.src = `${API}/uploads/posts/a.jpg#t=0.1`;
    expect(video.getAttribute('src')).toBe(
      `${granted('/uploads/posts/a.jpg')}#t=0.1`,
    );
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('grants pictures loaded out of the page and sounds made with new Audio', async () => {
    const preload = new Image();
    preload.src = '/uploads/posts/full.jpg';
    const sound = new Audio('/uploads/voice/v.m4a');
    expect(sound).toBeInstanceOf(HTMLAudioElement);
    expect(sound.hasAttribute('src')).toBe(false);

    await settle();

    expect(preload.getAttribute('src')).toBe(
      granted('/uploads/posts/full.jpg'),
    );
    expect(sound.getAttribute('src')).toBe(granted('/uploads/voice/v.m4a'));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('grants every candidate of a srcset in one request and leaves out one with no grant', async () => {
    refused.add('/uploads/posts/b.jpg');
    const img = document.createElement('img');
    img.setAttribute(
      'srcset',
      '/uploads/posts/a.jpg 1x, /uploads/posts/b.jpg 2x, https://cdn.test/c.jpg 3x',
    );
    expect(img.hasAttribute('srcset')).toBe(false);

    await settle();

    expect(post).toHaveBeenCalledTimes(1);
    expect(img.getAttribute('srcset')).toBe(
      `${granted('/uploads/posts/a.jpg')} 1x, https://cdn.test/c.jpg 3x`,
    );
  });

  it('grants a video, its poster and its sources, and loads the video again for a source', async () => {
    const video = document.createElement('video');
    video.setAttribute('poster', '/uploads/posts/cover.jpg');
    const source = document.createElement('source');
    source.setAttribute('src', '/uploads/posts/clip.mp4');
    video.append(source);
    document.body.append(video);
    // The video looked for a source while the source had none.
    Object.defineProperty(video, 'networkState', {
      configurable: true,
      value: HTMLMediaElement.NETWORK_NO_SOURCE,
    });

    await settle();

    expect(video.getAttribute('poster')).toBe(
      granted('/uploads/posts/cover.jpg'),
    );
    expect(source.getAttribute('src')).toBe(granted('/uploads/posts/clip.mp4'));
    expect(video.load).toHaveBeenCalledTimes(1);
    const picture = document.createElement('picture');
    const pictureSource = document.createElement('source');
    pictureSource.srcset = '/uploads/posts/cover.jpg 1x';
    picture.append(pictureSource);
    expect(pictureSource.getAttribute('srcset')).toBe(
      `${granted('/uploads/posts/cover.jpg')} 1x`,
    );
  });

  it('plays a video asked to play while it waited for its grant', async () => {
    const video = document.createElement('video');
    video.setAttribute('src', '/uploads/posts/clip.mp4');
    Object.defineProperty(video, 'paused', {
      configurable: true,
      value: false,
    });

    await settle();

    expect(video.getAttribute('src')).toBe(granted('/uploads/posts/clip.mp4'));
    expect(video.play).toHaveBeenCalledTimes(1);
  });

  it('writes back the address it was given when no grant comes, once, and asks no more', async () => {
    refused.add('/uploads/posts/gone.jpg');
    const img = document.createElement('img');
    document.body.append(img);
    const history = historyOf(img, 'src');
    img.setAttribute('src', '/uploads/posts/gone.jpg');

    await settle();
    await settle();

    // The element shows the error it would have shown with no grants.
    expect(img.getAttribute('src')).toBe('/uploads/posts/gone.jpg');
    expect(history()).toEqual(['/uploads/posts/gone.jpg']);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('takes a new address written over one waiting for its grant, and drops the old answer', async () => {
    const img = document.createElement('img');
    img.setAttribute('src', '/uploads/posts/a.jpg');
    img.setAttribute('src', '/uploads/posts/b.jpg');

    await settle();

    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/b.jpg'));
    expect(img.getAttribute('data-grant-src')).toBeNull();
  });

  it('leaves an element with no address when its address is taken away before the grant comes', async () => {
    const img = document.createElement('img');
    img.setAttribute('src', '/uploads/posts/a.jpg');
    img.removeAttribute('src');

    await settle();

    expect(img.hasAttribute('src')).toBe(false);
    expect(img.hasAttribute('data-grant-src')).toBe(false);
  });

  it('tells its own writes from a new value written after them, and does not loop on them', async () => {
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/a.jpg');
    await settle();
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg'));

    // React writes the next post's picture into the same element.
    img.setAttribute('src', '/uploads/posts/b.jpg');
    await settleNext();
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/b.jpg', 2));

    await settleNext();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('grants what reaches the page by other routes than the setters', async () => {
    document.body.innerHTML =
      '<div><img alt="" src="/uploads/posts/parsed.jpg"></div>';
    const other = document.createElement('img');
    document.body.append(other);
    other.setAttributeNS(null, 'src', '/uploads/posts/ns.jpg');

    await settle();

    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      granted('/uploads/posts/parsed.jpg'),
    );
    expect(other.getAttribute('src')).toBe(granted('/uploads/posts/ns.jpg'));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('writes stored files as given and asks for nothing when no one is signed in', async () => {
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/a.jpg');

    await settle();

    expect(img.getAttribute('src')).toBe('/uploads/posts/a.jpg');
    expect(post).not.toHaveBeenCalled();
  });

  it('leaves other addresses as they are', () => {
    const img = document.createElement('img');
    img.setAttribute('src', 'blob:https://app.test/1');
    img.setAttribute('alt', 'x');
    const video = document.createElement('video');
    video.src = 'https://cdn.test/clip.mp4';

    expect(img.getAttribute('src')).toBe('blob:https://app.test/1');
    expect(video.getAttribute('src')).toBe('https://cdn.test/clip.mp4');
    expect(post).not.toHaveBeenCalled();
  });

  it('gives a playing video a new grant before its grant expires, at the same moment', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
      ],
    });
    const video = document.createElement('video');
    document.body.append(video);
    video.setAttribute('src', '/uploads/posts/clip.mp4');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(video.getAttribute('src')).toBe(granted('/uploads/posts/clip.mp4'));
    playing(video, 42);

    // Not yet: the grant is good for more than the margin.
    await vi.advanceTimersByTimeAsync(12 * MINUTE);
    expect(post).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(RENEWAL_CHECK_MS * 2 + BATCH_WINDOW_MS);
    expect(post).toHaveBeenCalledTimes(2);
    expect(video.getAttribute('src')).toBe(
      granted('/uploads/posts/clip.mp4', 2),
    );

    // The new address loads from the start: the video goes back to where it was.
    video.currentTime = 0;
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBe(42);
    expect(video.play).toHaveBeenCalled();
  });

  it('keeps an image waiting through a 429, and gives it its grant when the server answers', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    post.mockResolvedValueOnce({
      status: 429,
      data: {},
      headers: { 'retry-after': '2' },
    } as never);
    const img = document.createElement('img');
    document.body.append(img);
    const history = historyOf(img, 'src');
    img.setAttribute('src', '/uploads/posts/a.jpg');

    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(img.hasAttribute('src')).toBe(false);
    expect(img.getAttribute('data-grant-src')).toBe('/uploads/posts/a.jpg');

    await vi.advanceTimersByTimeAsync(2000);
    expect(post).toHaveBeenCalledTimes(2);
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg'));
    // Never the address with no grant, which would only be refused.
    expect(history()).toEqual([granted('/uploads/posts/a.jpg')]);
  });

  it('keeps a picture loading out of the page waiting while the server cannot be reached, and asks again when the app comes back', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    post.mockRejectedValue(
      Object.assign(new Error('Network Error'), { isNetworkError: true }),
    );
    // A picture loaded before it is shown, out of the page.
    const img = new Image();
    img.setAttribute('src', '/uploads/posts/a.jpg');

    // A few tries, then no more by itself.
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(post).toHaveBeenCalledTimes(1 + MAX_GRANT_RETRIES);
    expect(img.hasAttribute('src')).toBe(false);
    expect(img.getAttribute('data-grant-src')).toBe('/uploads/posts/a.jpg');

    post.mockReset();
    grantAsked();
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    expect(post).toHaveBeenCalledTimes(1);
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg'));
  });

  it('asks again at the next check for an image in the page left waiting, once each check, until it is granted', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    // Thirty seconds with no connection, the app open.
    post.mockRejectedValue(
      Object.assign(new Error('Network Error'), { isNetworkError: true }),
    );
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(img.hasAttribute('src')).toBe(false);

    // The connection is back: by the next check the picture has its grant.
    post.mockReset();
    grantAsked();
    await vi.advanceTimersByTimeAsync(RENEWAL_CHECK_MS + MIN_REQUEST_GAP_MS);

    expect(post).toHaveBeenCalledTimes(1);
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg'));
    // Granted, nothing more is asked for it.
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('asks again for an image left waiting once the server answers another request', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    post.mockRejectedValue(
      Object.assign(new Error('Network Error'), { isNetworkError: true }),
    );
    const first = document.createElement('img');
    first.setAttribute('src', '/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(first.hasAttribute('src')).toBe(false);

    post.mockReset();
    grantAsked();
    // The next row of the list is built.
    const next = document.createElement('img');
    next.setAttribute('src', '/uploads/posts/b.jpg');
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);

    expect(next.getAttribute('src')).toBe(granted('/uploads/posts/b.jpg'));
    expect(first.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg', 2));
  });

  it('gives a picture not loaded yet a new grant when the app comes back, before it is scrolled to', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    // Below the fold, waiting to be scrolled to; and one already shown.
    const lazy = document.createElement('img');
    lazy.loading = 'lazy';
    Object.defineProperty(lazy, 'complete', {
      configurable: true,
      value: false,
    });
    const shown = document.createElement('img');
    Object.defineProperty(shown, 'complete', {
      configurable: true,
      value: true,
    });
    document.body.append(lazy, shown);
    lazy.setAttribute('src', '/uploads/posts/below.jpg');
    shown.setAttribute('src', '/uploads/posts/top.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(lazy.getAttribute('src')).toBe(granted('/uploads/posts/below.jpg'));

    // Longer in the background than a grant lasts: no timer ran meanwhile.
    vi.setSystemTime(Date.now() + 25 * MINUTE);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][1]).toEqual({
      paths: ['/uploads/posts/below.jpg'],
    });
    // Scrolled to now, it loads on a grant that works.
    expect(lazy.getAttribute('src')).toBe(
      granted('/uploads/posts/below.jpg', 2),
    );
    expect(shown.getAttribute('src')).toBe(granted('/uploads/posts/top.jpg'));
  });

  it('gives a picture not loaded yet a new grant before its grant expires, with the app open', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const lazy = document.createElement('img');
    Object.defineProperty(lazy, 'complete', {
      configurable: true,
      value: false,
    });
    document.body.append(lazy);
    lazy.setAttribute('src', '/uploads/posts/below.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    await vi.advanceTimersByTimeAsync(14 * MINUTE);

    expect(post).toHaveBeenCalledTimes(2);
    expect(lazy.getAttribute('src')).toBe(
      granted('/uploads/posts/below.jpg', 2),
    );
  });

  it('stops giving new grants to a picture taken out of the page, and takes it up again when it comes back', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const lazy = document.createElement('img');
    Object.defineProperty(lazy, 'complete', {
      configurable: true,
      value: false,
    });
    document.body.append(lazy);
    lazy.setAttribute('src', '/uploads/posts/below.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    // A row of a list taken out of the page, still held somewhere.
    lazy.remove();

    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(post).toHaveBeenCalledTimes(1);

    // Put back, it is renewed as before.
    document.body.append(lazy);
    await vi.advanceTimersByTimeAsync(RENEWAL_CHECK_MS + MIN_REQUEST_GAP_MS);
    expect(post).toHaveBeenCalledTimes(2);
    expect(lazy.getAttribute('src')).toBe(
      granted('/uploads/posts/below.jpg', 2),
    );
  });

  it('stops giving new grants to a video taken out of the page', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const video = document.createElement('video');
    document.body.append(video);
    video.setAttribute('src', '/uploads/posts/clip.mp4');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    video.remove();

    await vi.advanceTimersByTimeAsync(30 * MINUTE);

    expect(post).toHaveBeenCalledTimes(1);
  });

  it('gives a sound out of the page a new grant when it is played again after a pause', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const sound = new Audio('/uploads/voice/note.webm');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    // Paused past the end of its grant: nothing is asked for it.
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(post).toHaveBeenCalledTimes(1);

    playing(sound, 0);
    sound.dispatchEvent(new Event('play'));
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    expect(sound.getAttribute('src')).toBe(
      granted('/uploads/voice/note.webm', 2),
    );

    // Playing on, it is kept renewed.
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(sound.getAttribute('src')).toBe(
      granted('/uploads/voice/note.webm', 3),
    );
  });

  it('gives a sound refused out of the page one new grant and one more try', async () => {
    const sound = new Audio('/uploads/voice/note.webm');
    await settle();

    sound.dispatchEvent(new Event('error'));
    await settleNext();
    expect(sound.getAttribute('src')).toBe(
      granted('/uploads/voice/note.webm', 2),
    );

    sound.dispatchEvent(new Event('error'));
    await settleNext();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not take a playing video back to the moment a renewal failed at', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const video = document.createElement('video');
    document.body.append(video);
    video.setAttribute('src', '/uploads/posts/clip.mp4');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    playing(video, 700);
    // No connection when the grant is to be renewed.
    post.mockRejectedValue(
      Object.assign(new Error('offline'), { isNetworkError: true }),
    );
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(video.getAttribute('src')).toBe(granted('/uploads/posts/clip.mp4'));

    // It plays on, and the connection comes back.
    video.currentTime = 760;
    // The speed a new address leaves it at is the normal one, as when a
    // browser loads it.
    let speedOf = { address: video.getAttribute('src'), speed: 1.5 };
    Object.defineProperty(video, 'playbackRate', {
      configurable: true,
      get: () =>
        speedOf.address === video.getAttribute('src') ? speedOf.speed : 1,
      set: (speed: number) => {
        speedOf = { address: video.getAttribute('src'), speed };
      },
    });
    grantAsked();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(video.getAttribute('src')).toBe(
      granted('/uploads/posts/clip.mp4', 2),
    );
    video.currentTime = 0;
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(video.currentTime).toBe(760);
    expect(video.playbackRate).toBe(1.5);
  });

  it('writes a newer grant held for the file into a picture still on an older one, with no request', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const lazy = document.createElement('img');
    Object.defineProperty(lazy, 'complete', {
      configurable: true,
      value: false,
    });
    document.body.append(lazy);
    lazy.setAttribute('src', '/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    // A minute later another picture of the file is refused and renewed.
    await vi.advanceTimersByTimeAsync(MINUTE);
    const other = document.createElement('img');
    document.body.append(other);
    other.setAttribute('src', '/uploads/posts/a.jpg');
    other.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);
    expect(post).toHaveBeenCalledTimes(2);
    expect(lazy.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg'));

    // The first grant comes near its end; the newer one is good for longer.
    await vi.advanceTimersByTimeAsync(12 * MINUTE);

    expect(lazy.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg', 2));
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not take a video back to an earlier moment once it plays another file', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const video = document.createElement('video');
    document.body.append(video);
    video.setAttribute('src', '/uploads/posts/clip.mp4');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    playing(video, 42);
    // Renewed before its grant ends: it is to go back to 42 once loaded.
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(video.getAttribute('src')).toBe(
      granted('/uploads/posts/clip.mp4', 2),
    );

    // Another file before that load came: it starts from its own beginning.
    video.setAttribute('src', 'https://cdn.test/other.mp4');
    video.currentTime = 0;
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(video.currentTime).toBe(0);
  });

  it('drops a grant on its way when another route writes an address that needs none', async () => {
    let answer: (value: unknown) => void = () => {};
    post.mockImplementationOnce(
      () =>
        new Promise((done) => {
          answer = done;
        }) as never,
    );
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/a.jpg');
    await settle();

    img.setAttributeNS(null, 'src', 'https://cdn.test/b.jpg');
    await settle();
    answer({
      status: 200,
      data: {
        expiresAt: new Date(Date.now() + 15 * MINUTE).toISOString(),
        urls: { '/uploads/posts/a.jpg': '/uploads/g/G1/posts/a.jpg' },
      },
      headers: {},
    });
    await settle();

    expect(img.getAttribute('src')).toBe('https://cdn.test/b.jpg');
    expect(img.hasAttribute('data-grant-src')).toBe(false);
  });

  it('changes nothing with an answer that comes after it stopped', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    let answer: (value: unknown) => void = () => {};
    post.mockImplementationOnce(
      () =>
        new Promise((done) => {
          answer = done;
        }) as never,
    );
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    stop();
    answer({
      status: 200,
      data: {
        expiresAt: new Date(Date.now() + 15 * MINUTE).toISOString(),
        urls: { '/uploads/posts/a.jpg': '/uploads/g/G1/posts/a.jpg' },
      },
      headers: {},
    });
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    expect(img.hasAttribute('src')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    // Stopping twice (here and after the test) is harmless.
    stop = () => {};
  });

  it('gives an image refused on its grant one new grant and one more try', async () => {
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/late.jpg');
    await settle();

    img.dispatchEvent(new Event('error'));
    await settleNext();
    // Asked again although the grant looked good.
    expect(post).toHaveBeenCalledTimes(2);
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/late.jpg', 2));

    img.dispatchEvent(new Event('error'));
    await settleNext();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not load a video again without end when it loads and then fails at the same part', async () => {
    const video = document.createElement('video');
    document.body.append(video);
    video.setAttribute('src', '/uploads/posts/broken.mp4');
    await settle();
    const failed = vi.fn();
    video.addEventListener('error', failed);

    for (let time = 0; time < 3; time += 1) {
      video.dispatchEvent(new Event('loadeddata'));
      video.dispatchEvent(new Event('error'));
      await settleNext();
    }

    expect(post).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it('gives a video its try again when it played on since the last one', async () => {
    const video = playing(document.createElement('video'), 30);
    document.body.append(video);
    video.setAttribute('src', '/uploads/posts/clip.mp4');
    await settle();
    video.dispatchEvent(new Event('error'));
    await settleNext();
    video.dispatchEvent(new Event('loadedmetadata'));

    // Taken back by the person and played, then a failure there.
    video.currentTime = 12;
    Object.defineProperty(video, 'played', {
      configurable: true,
      value: { length: 1, start: () => 5, end: () => 12 },
    });
    video.dispatchEvent(new Event('error'));
    await settleNext();

    expect(video.getAttribute('src')).toBe(
      granted('/uploads/posts/clip.mp4', 3),
    );
  });

  it('loads a failed file once more when the server gives the same grant again', async () => {
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/blip.jpg');
    await settle();
    const failed = vi.fn();
    img.addEventListener('error', failed);
    // The same answer as before, as within the minutes a grant is shared.
    answers = 0;
    const written = vi.fn();
    const writes = new MutationObserver((records) =>
      records.forEach(() => {
        written();
      }),
    );
    writes.observe(img, { attributes: true, attributeFilter: ['src'] });

    img.dispatchEvent(new Event('error'));
    await settleNext();
    // Written again, which loads it; the page is not told of the error.
    expect(written).toHaveBeenCalledTimes(1);
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/blip.jpg'));
    expect(failed).not.toHaveBeenCalled();

    img.dispatchEvent(new Event('error'));
    await settleNext();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('gives a sound out of the page its try again when it is loaded again after it could get no grant', async () => {
    const sound = new Audio('/uploads/voice/note.webm');
    await settle();
    refused.add('/uploads/voice/note.webm');
    sound.dispatchEvent(new Event('error'));
    await settleNext();
    expect(sound.getAttribute('src')).toBe(granted('/uploads/voice/note.webm'));

    refused.clear();
    sound.dispatchEvent(new Event('error'));
    await settleNext();

    expect(sound.getAttribute('src')).toBe(
      granted('/uploads/voice/note.webm', 3),
    );
  });

  it('gives a video its try again when it is refused on a grant that ran out', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    const video = document.createElement('video');
    document.body.append(video);
    video.setAttribute('src', '/uploads/posts/clip.mp4');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);
    video.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);
    expect(post).toHaveBeenCalledTimes(2);

    // In the background no timer runs.
    vi.setSystemTime(Date.now() + 25 * MINUTE);
    video.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(MIN_REQUEST_GAP_MS);

    expect(video.getAttribute('src')).toBe(
      granted('/uploads/posts/clip.mp4', 3),
    );
  });

  it('does not give the error of a file to the one shown in its place meanwhile', async () => {
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/gone.jpg');
    await settle();
    const failed = vi.fn();
    img.addEventListener('error', failed);
    refused.add('/uploads/posts/gone.jpg');

    img.dispatchEvent(new Event('error'));
    img.setAttribute('src', 'https://cdn.test/next.jpg');
    await settleNext();

    expect(post).toHaveBeenCalledTimes(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it('keeps an avatar on its file while its one more try is on its way, and shows the default when that fails too', async () => {
    renderWithProviders(
      <UserAvatar src="/uploads/avatars/alice.jpg" alt="alice" />,
    );
    await settle();
    const img = screen.getByAltText('alice') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(granted('/uploads/avatars/alice.jpg'));

    fireEvent.error(img);
    await settleNext();
    // The component's own handler did not run: the file, newly granted.
    expect(img.getAttribute('src')).toBe(
      granted('/uploads/avatars/alice.jpg', 2),
    );

    // Refused again: the component's default.
    fireEvent.error(img);
    expect(img.getAttribute('src')).toBe(initialsAvatarUrl('alice'));
  });

  it("shows a post's fallback when its picture gets no new grant", async () => {
    renderWithProviders(
      <PostGrid
        items={[
          {
            id: 'p1',
            caption: 'beach',
            media: [{ url: '/uploads/posts/beach.jpg', type: 'image' }],
            _count: { likes: 0, comments: 0 },
          } as Post,
        ]}
        emptyMessage=""
        emptySubtext=""
        icon={null}
      />,
    );
    await settle();
    const img = screen.getByAltText('beach') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/beach.jpg'));

    // The server no longer grants it: the fallback, once that is known.
    refused.add('/uploads/posts/beach.jpg');
    fireEvent.error(img);
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/beach.jpg'));
    await settleNext();

    expect(img.getAttribute('src')).toBe('#noimagex400?text=No+Image');
  });

  it("keeps a post's video shown while its one more try is on its way, and hides it when refused again", async () => {
    renderWithProviders(
      <PostGrid
        items={[
          {
            id: 'p1',
            caption: '',
            media: [{ url: '/uploads/posts/clip.mp4', type: 'video' }],
            _count: { likes: 0, comments: 0 },
          } as Post,
        ]}
        emptyMessage=""
        emptySubtext=""
        icon={null}
      />,
    );
    await settle();
    const video = document.querySelector('video') as HTMLVideoElement;
    expect(video.getAttribute('src')).toContain('/uploads/g/G1/posts/clip.mp4');

    fireEvent.error(video);
    expect(video.style.display).toBe('');
    await settleNext();
    expect(video.getAttribute('src')).toContain('/uploads/g/G2/posts/clip.mp4');
    expect(video.style.display).toBe('');

    // Refused again: hidden, as the component does.
    fireEvent.error(video);
    expect(video.style.display).toBe('none');
  });

  it('asks again as the Profile signed in now for an image whose grant was on its way when the session changed', async () => {
    vi.useFakeTimers({ toFake: FAKED });
    post.mockImplementationOnce(() => new Promise(() => {}) as never);
    const img = document.createElement('img');
    document.body.append(img);
    img.setAttribute('src', '/uploads/posts/a.jpg');
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    // Another Profile of the same person signs in.
    clearGrants();
    useAuthStore.setState({
      isAuthenticated: true,
      profile: { id: 'profile-2', userId: 'user-1' } as never,
    });
    await vi.advanceTimersByTimeAsync(BATCH_WINDOW_MS);

    expect(post).toHaveBeenCalledTimes(2);
    expect(img.getAttribute('src')).toBe(granted('/uploads/posts/a.jpg'));
  });
});

describe('the web app', () => {
  it('watches stored files with the session, and changes nothing of the DOM', () => {
    const setAttribute = HTMLImageElement.prototype.setAttribute;
    const src = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      'src',
    );
    const AudioBefore = window.Audio;
    post.mockReset();

    const stop = watchStoredMedia(false);

    expect(retryMediaAfterRenewal).toHaveBeenCalledTimes(1);
    expect(HTMLImageElement.prototype.setAttribute).toBe(setAttribute);
    expect(
      Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'),
    ).toEqual(src);
    expect(window.Audio).toBe(AudioBefore);
    useAuthStore.setState({ isAuthenticated: true });
    const img = document.createElement('img');
    img.setAttribute('src', '/uploads/posts/a.jpg');
    expect(img.getAttribute('src')).toBe('/uploads/posts/a.jpg');
    expect(post).not.toHaveBeenCalled();
    stop();
    useAuthStore.setState({ isAuthenticated: false });
  });

  it('is what the native apps do not run', () => {
    vi.mocked(retryMediaAfterRenewal).mockClear();
    const stop = watchStoredMedia(true);
    expect(retryMediaAfterRenewal).not.toHaveBeenCalled();
    expect(Object.hasOwn(HTMLImageElement.prototype, 'setAttribute')).toBe(
      true,
    );
    stop();
    expect(Object.hasOwn(HTMLImageElement.prototype, 'setAttribute')).toBe(
      false,
    );
  });
});
