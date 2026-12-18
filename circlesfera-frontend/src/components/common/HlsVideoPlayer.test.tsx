import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantStoredMedia } from '../../services/mediaGrantRewriter';
import { useAuthStore } from '../../stores/authStore';
import HlsVideoPlayer from './HlsVideoPlayer';

const hls = vi.hoisted(() => {
  const instances: Array<Record<string, ReturnType<typeof vi.fn>>> = [];
  const state = { supported: true, loads: 0 };
  return { instances, state };
});

vi.mock('hls.js', () => {
  hls.state.loads += 1;
  class FakeHls {
    static isSupported = () => hls.state.supported;
    static Events = { ERROR: 'hlsError', FRAG_LOADED: 'hlsFragLoaded' };
    static ErrorTypes = {
      NETWORK_ERROR: 'networkError',
      MEDIA_ERROR: 'mediaError',
    };
    static ErrorDetails = {
      MANIFEST_LOAD_ERROR: 'manifestLoadError',
      FRAG_LOAD_ERROR: 'fragLoadError',
    };
    handlers = new Map<string, (event: string, data: unknown) => void>();
    loadSource = vi.fn();
    attachMedia = vi.fn();
    startLoad = vi.fn();
    recoverMediaError = vi.fn();
    destroy = vi.fn();
    on = vi.fn((event: string, handler: (e: string, d: unknown) => void) => {
      this.handlers.set(event, handler);
    });
    options: unknown;
    constructor(options: unknown) {
      this.options = options;
      hls.instances.push(this as never);
    }
  }
  return { default: FakeHls };
});

vi.mock('../../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const media = vi.hoisted(() => ({ renewSessionForMedia: vi.fn() }));
vi.mock('../../services/mediaSession', () => ({
  renewSessionForMedia: media.renewSessionForMedia,
  isUploadsAddress: (url: string) => url.includes('/uploads/'),
}));

// The web app unless a test says it is a native one.
const grants = vi.hoisted(() => ({
  native: false,
  requestGrant: vi.fn(),
  askGrant: vi.fn(),
}));
vi.mock('../../services/mediaGrants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/mediaGrants')>()),
  isNativeApp: () => grants.native,
  requestGrant: grants.requestGrant,
  askGrant: grants.askGrant,
}));

// By default the server answers as requestGrant does: no grant is a refusal.
function askAsRequested() {
  grants.askGrant
    .mockReset()
    .mockImplementation(async (path: string, options?: object) => {
      const grant = await grants.requestGrant(path, options);
      return { grant, refused: grant === null };
    });
}

const video = (container: HTMLElement) =>
  container.querySelector('video') as HTMLVideoElement;

type FakeStream = {
  handlers: Map<string, (event: string, data: unknown) => void>;
  loadSource: ReturnType<typeof vi.fn>;
  startLoad: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  options: {
    xhrSetup: (
      xhr: { withCredentials: boolean } | XMLHttpRequest,
      url: string,
    ) => void;
  };
};

// Stored files, at the API's address the player resolves them to.
const CLIP = 'http://localhost:3000/uploads/clip.mp4';
const STREAM = 'http://localhost:3000/uploads/clip/master.m3u8';

async function playStream() {
  const rendered = render(<HlsVideoPlayer src={CLIP} hlsUrl={STREAM} />);
  await waitFor(() => expect(hls.instances).toHaveLength(1));
  const stream = hls.instances[0] as never as FakeStream;
  const fail = (data: unknown) => stream.handlers.get('hlsError')?.('', data);
  return { ...rendered, stream, fail };
}

const refused = (details: string) => ({
  fatal: true,
  type: 'networkError',
  details,
  response: { code: 403, text: 'Forbidden' },
});

describe('HlsVideoPlayer', () => {
  beforeEach(() => {
    hls.instances.length = 0;
    hls.state.supported = true;
    HTMLMediaElement.prototype.load = vi.fn();
    media.renewSessionForMedia.mockReset().mockResolvedValue(true);
    grants.native = false;
    grants.requestGrant.mockReset();
  });

  it('plays a plain video without creating a stream', async () => {
    const { container } = render(
      <HlsVideoPlayer src="https://cdn.test/clip.mp4" />,
    );

    expect(video(container).src).toBe('https://cdn.test/clip.mp4');
    await Promise.resolve();
    expect(hls.instances).toHaveLength(0);
    // The streaming library is not even downloaded for a plain video. The
    // count is never reset, so loading it with the component would show here.
    expect(hls.state.loads).toBe(0);
  });

  it('plays a stream through the streaming library and frees it when removed', async () => {
    const { container, unmount } = render(
      <HlsVideoPlayer
        src="https://cdn.test/clip.mp4"
        hlsUrl="https://cdn.test/clip/master.m3u8"
      />,
    );

    await waitFor(() => expect(hls.instances).toHaveLength(1));
    expect(hls.state.loads).toBe(1);
    const stream = hls.instances[0];
    expect(stream.loadSource).toHaveBeenCalledWith(
      'https://cdn.test/clip/master.m3u8',
    );
    expect(stream.attachMedia).toHaveBeenCalledWith(video(container));
    expect((stream as never as { options: unknown }).options).toMatchObject({
      autoStartLoad: true,
    });

    unmount();
    expect(stream.destroy).toHaveBeenCalled();
  });

  it('holds back the download of a stream that is only next in line, then starts it', async () => {
    const props = {
      src: 'https://cdn.test/clip.mp4',
      hlsUrl: 'https://cdn.test/clip/master.m3u8',
    };
    const { rerender } = render(<HlsVideoPlayer {...props} isNext />);

    await waitFor(() => expect(hls.instances).toHaveLength(1));
    expect(
      (hls.instances[0] as never as { options: unknown }).options,
    ).toMatchObject({ autoStartLoad: false });

    rerender(<HlsVideoPlayer {...props} isNext={false} />);

    await waitFor(() => expect(hls.instances).toHaveLength(2));
    expect(
      (hls.instances[1] as never as { options: unknown }).options,
    ).toMatchObject({ autoStartLoad: true });
  });

  it('recovers from stream errors and falls back to the plain video on a fatal one', async () => {
    const { container } = render(
      <HlsVideoPlayer
        src="https://cdn.test/clip.mp4"
        hlsUrl="https://cdn.test/clip/master.m3u8"
      />,
    );
    await waitFor(() => expect(hls.instances).toHaveLength(1));
    const stream = hls.instances[0] as never as {
      handlers: Map<string, (event: string, data: unknown) => void>;
      startLoad: ReturnType<typeof vi.fn>;
      recoverMediaError: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    };
    const fail = (data: unknown) => stream.handlers.get('hlsError')?.('', data);

    fail({ fatal: false, type: 'networkError' });
    expect(stream.startLoad).not.toHaveBeenCalled();

    fail({ fatal: true, type: 'networkError' });
    expect(stream.startLoad).toHaveBeenCalled();

    fail({ fatal: true, type: 'mediaError' });
    expect(stream.recoverMediaError).toHaveBeenCalled();

    fail({ fatal: true, type: 'otherError' });
    expect(stream.destroy).toHaveBeenCalled();
    expect(video(container).src).toBe('https://cdn.test/clip.mp4');
  });

  it('uses the browser own stream support when the library cannot run', async () => {
    hls.state.supported = false;
    HTMLMediaElement.prototype.canPlayType = vi.fn(() => 'maybe') as never;
    const { container } = render(
      <HlsVideoPlayer
        src="https://cdn.test/clip.mp4"
        hlsUrl="https://cdn.test/clip/master.m3u8"
      />,
    );

    await waitFor(() =>
      expect(video(container).src).toBe('https://cdn.test/clip/master.m3u8'),
    );
    expect(hls.instances).toHaveLength(0);
  });

  it('plays the plain video when streams are not supported at all', async () => {
    hls.state.supported = false;
    HTMLMediaElement.prototype.canPlayType = vi.fn(() => '') as never;
    const { container } = render(
      <HlsVideoPlayer
        src="https://cdn.test/clip.mp4"
        hlsUrl="https://cdn.test/clip/master.m3u8"
      />,
    );

    await waitFor(() =>
      expect(video(container).src).toBe('https://cdn.test/clip.mp4'),
    );
  });

  it('ignores a stream address that is not a playlist', async () => {
    const { container } = render(
      <HlsVideoPlayer
        src="https://cdn.test/clip.mp4"
        hlsUrl="https://cdn.test/clip.mov"
      />,
    );

    expect(video(container).src).toBe('https://cdn.test/clip.mp4');
    await Promise.resolve();
    expect(hls.instances).toHaveLength(0);
  });

  it('asks for a refused playlist once more after renewing the session, and stops on a second refusal', async () => {
    const { container, stream, fail } = await playStream();
    expect(stream.loadSource).toHaveBeenCalledTimes(1);

    fail(refused('manifestLoadError'));
    await waitFor(() => expect(stream.loadSource).toHaveBeenCalledTimes(2));
    expect(media.renewSessionForMedia).toHaveBeenCalledTimes(1);
    expect(stream.loadSource).toHaveBeenLastCalledWith(STREAM);
    // A refusal is not the network failure the library retries by itself.
    expect(stream.startLoad).not.toHaveBeenCalled();

    fail(refused('manifestLoadError'));
    await Promise.resolve();
    expect(media.renewSessionForMedia).toHaveBeenCalledTimes(1);
    expect(stream.loadSource).toHaveBeenCalledTimes(2);
    expect(stream.destroy).toHaveBeenCalled();
    expect(video(container).getAttribute('src')).toBe(CLIP);
  });

  it('goes on loading a refused part after renewing, and gives the next failure its own try once a part loads', async () => {
    const { stream, fail } = await playStream();

    fail(refused('fragLoadError'));
    await waitFor(() => expect(stream.startLoad).toHaveBeenCalledTimes(1));
    expect(stream.loadSource).toHaveBeenCalledTimes(1);

    stream.handlers.get('hlsFragLoaded')?.('', {});
    fail(refused('fragLoadError'));
    await waitFor(() => expect(stream.startLoad).toHaveBeenCalledTimes(2));
    expect(media.renewSessionForMedia).toHaveBeenCalledTimes(2);
    expect(stream.destroy).not.toHaveBeenCalled();
  });

  it('stops the stream when the session cannot be renewed', async () => {
    media.renewSessionForMedia.mockResolvedValue(false);
    const { container, stream, fail } = await playStream();

    fail(refused('fragLoadError'));

    await waitFor(() => expect(stream.destroy).toHaveBeenCalled());
    expect(stream.startLoad).not.toHaveBeenCalled();
    expect(video(container).getAttribute('src')).toBe(CLIP);
  });

  it('sends the session cookie for stored files only', async () => {
    const { stream } = await playStream();
    const stored = { withCredentials: false };
    const elsewhere = { withCredentials: false };

    stream.options.xhrSetup(stored, 'http://localhost:3000/uploads/a.ts');
    stream.options.xhrSetup(elsewhere, 'https://cdn.test/a.ts');

    expect(stored.withCredentials).toBe(true);
    expect(elsewhere.withCredentials).toBe(false);
  });

  it('asks for no grant on the web', async () => {
    await playStream();
    expect(grants.requestGrant).not.toHaveBeenCalled();
  });
});

describe('HlsVideoPlayer in the native apps', () => {
  const MINUTE = 60_000;
  const PATH = '/uploads/clip/master.m3u8';
  const grantOf = (name: string, minutes = 15) => ({
    url: `http://localhost:3000/uploads/g/${name}/clip/master.m3u8`,
    expiresAt: Date.now() + minutes * MINUTE,
  });
  const bridge = window as Window & {
    CapacitorWebXMLHttpRequest?: { open: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    hls.instances.length = 0;
    hls.state.supported = true;
    HTMLMediaElement.prototype.load = vi.fn();
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    media.renewSessionForMedia.mockReset().mockResolvedValue(true);
    grants.native = true;
    // Each grant expires counted from when it is given.
    grants.requestGrant
      .mockReset()
      .mockImplementation(async () => grantOf('G1'));
    askAsRequested();
    bridge.CapacitorWebXMLHttpRequest = { open: vi.fn() };
  });

  afterEach(() => {
    delete bridge.CapacitorWebXMLHttpRequest;
    vi.useRealTimers();
  });

  it('loads the playlist from its granted address', async () => {
    const { stream } = await playStream();

    expect(grants.requestGrant).toHaveBeenCalledWith(PATH);
    expect(stream.loadSource).toHaveBeenCalledWith(
      'http://localhost:3000/uploads/g/G1/clip/master.m3u8',
    );
  });

  it('sends every part with the newest grant, past the end of the first, from the WebView and with no cookie', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
      shouldAdvanceTime: true,
    });
    const { stream } = await playStream();
    const part = (name: string) =>
      `http://localhost:3000/uploads/g/${name}/clip/720/part-7.ts`;

    const first = { withCredentials: false };
    stream.options.xhrSetup(first, part('G1'));
    expect(bridge.CapacitorWebXMLHttpRequest?.open).toHaveBeenLastCalledWith(
      'GET',
      part('G1'),
      true,
    );
    expect(bridge.CapacitorWebXMLHttpRequest?.open.mock.contexts.at(-1)).toBe(
      first,
    );
    expect(first.withCredentials).toBe(false);

    // Renewed before the first grant expires, without a new request of the
    // library: a part named with the old grant goes with the new one.
    grants.requestGrant.mockImplementation(async () => grantOf('G2'));
    await vi.advanceTimersByTimeAsync(13 * MINUTE);
    expect(grants.requestGrant).toHaveBeenCalledTimes(2);
    expect(grants.requestGrant).toHaveBeenLastCalledWith(PATH);

    const later = { withCredentials: false };
    stream.options.xhrSetup(later, part('G1'));
    expect(bridge.CapacitorWebXMLHttpRequest?.open).toHaveBeenLastCalledWith(
      'GET',
      part('G2'),
      true,
    );
    expect(later.withCredentials).toBe(false);
  });

  it('opens with the WebView request itself when there is no native bridge', async () => {
    delete bridge.CapacitorWebXMLHttpRequest;
    const open = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const { stream } = await playStream();

    const xhr = new XMLHttpRequest();
    stream.options.xhrSetup(
      xhr,
      'http://localhost:3000/uploads/g/OLD/clip/a.ts',
    );

    expect(open).toHaveBeenCalledWith(
      'GET',
      'http://localhost:3000/uploads/g/G1/clip/a.ts',
      true,
    );
    expect(xhr.withCredentials).toBe(false);
    open.mockRestore();
  });

  it.each([
    [403, 'manifestLoadError'],
    [0, 'manifestLoadError'],
  ])(
    'asks for a new grant, not a new session, for a playlist refused with %s',
    async (code, details) => {
      const { stream, fail } = await playStream();
      grants.requestGrant.mockResolvedValue(grantOf('G2'));

      fail({ fatal: true, type: 'networkError', details, response: { code } });

      await waitFor(() => expect(stream.loadSource).toHaveBeenCalledTimes(2));
      expect(grants.requestGrant).toHaveBeenLastCalledWith(PATH, {
        renew: true,
      });
      expect(media.renewSessionForMedia).not.toHaveBeenCalled();
      expect(stream.loadSource).toHaveBeenLastCalledWith(
        'http://localhost:3000/uploads/g/G2/clip/master.m3u8',
      );
    },
  );

  it('goes on with the stream when a part gets no answer and no new grant can be asked for (no connection)', async () => {
    const { container, stream, fail } = await playStream();
    // With no connection, the new grant cannot be asked for either.
    grants.requestGrant.mockImplementation(
      async (_path: string, options?: { renew?: boolean }) =>
        options?.renew ? null : grantOf('G1'),
    );
    grants.askGrant.mockImplementation(async () => ({
      grant: null,
      refused: false,
    }));

    fail({
      fatal: true,
      type: 'networkError',
      details: 'fragLoadError',
      response: { code: 0 },
    });

    await waitFor(() => expect(stream.startLoad).toHaveBeenCalledTimes(1));
    expect(stream.destroy).not.toHaveBeenCalled();
    expect(video(container).getAttribute('src')).not.toBe(CLIP);

    // Still none: the library's own recovery, as for any lost connection.
    fail({
      fatal: true,
      type: 'networkError',
      details: 'fragLoadError',
      response: { code: 0 },
    });
    expect(stream.startLoad).toHaveBeenCalledTimes(2);
    expect(stream.destroy).not.toHaveBeenCalled();
  });

  it('plays the plain video when the server refuses the stream a new grant', async () => {
    const { container, stream, fail } = await playStream();
    grants.askGrant.mockImplementation(async () => ({
      grant: null,
      refused: true,
    }));

    fail({
      fatal: true,
      type: 'networkError',
      details: 'fragLoadError',
      response: { code: 0 },
    });

    await waitFor(() => expect(stream.destroy).toHaveBeenCalled());
    expect(video(container).getAttribute('src')).toBe(CLIP);
  });

  it('keeps a plain video it preloaded when it becomes the current one', async () => {
    // The page's addresses are granted as in the app: the element reads its
    // granted address back, never the one the player gave it.
    const granted = 'http://localhost:3000/uploads/g/G1/clip.mp4';
    grants.requestGrant.mockImplementation(async () => ({
      url: granted,
      expiresAt: Date.now() + 15 * MINUTE,
    }));
    useAuthStore.setState({ isAuthenticated: true });
    const stop = grantStoredMedia();
    try {
      const { container, rerender } = render(
        <HlsVideoPlayer src={CLIP} isNext />,
      );
      await waitFor(() =>
        expect(video(container).getAttribute('src')).toBe(granted),
      );
      const loads = vi.mocked(HTMLMediaElement.prototype.load).mock.calls
        .length;

      rerender(<HlsVideoPlayer src={CLIP} isNext={false} />);
      await Promise.resolve();

      expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(loads);
      expect(video(container).getAttribute('src')).toBe(granted);
      expect(grants.requestGrant).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      useAuthStore.setState({ isAuthenticated: false });
    }
  });

  it('plays the plain video when the stream gets no grant', async () => {
    grants.requestGrant.mockResolvedValue(null);
    const { container } = render(<HlsVideoPlayer src={CLIP} hlsUrl={STREAM} />);

    await waitFor(() =>
      expect(video(container).getAttribute('src')).toBe(CLIP),
    );
    expect(hls.instances).toHaveLength(0);
  });

  it('gives the system player the playlist on a new grant before the old one expires, at the same moment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    hls.state.supported = false;
    HTMLMediaElement.prototype.canPlayType = vi.fn(() => 'maybe') as never;
    const { container } = render(<HlsVideoPlayer src={CLIP} hlsUrl={STREAM} />);
    await vi.waitFor(() =>
      expect(video(container).getAttribute('src')).toBe(grantOf('G1').url),
    );
    const player = video(container);
    let time = 95;
    Object.defineProperty(player, 'paused', {
      configurable: true,
      value: false,
    });
    Object.defineProperty(player, 'currentTime', {
      configurable: true,
      get: () => time,
      set: (value: number) => {
        time = value;
      },
    });

    grants.requestGrant.mockImplementation(async () => grantOf('G2'));
    await vi.advanceTimersByTimeAsync(13 * MINUTE);

    expect(grants.requestGrant).toHaveBeenCalledTimes(2);
    expect(player.getAttribute('src')).toBe(grantOf('G2').url);
    time = 0;
    player.dispatchEvent(new Event('loadedmetadata'));
    expect(time).toBe(95);
    expect(player.play).toHaveBeenCalled();
  });
});

// Last of the file: the library it fails to download stays so for every
// test after it.
describe('HlsVideoPlayer with no streaming library', () => {
  beforeEach(() => {
    hls.instances.length = 0;
    grants.native = false;
  });

  it('plays the plain video when the streaming library cannot be downloaded', async () => {
    // A fresh copy of the component, so the library is requested again and
    // this time the download fails.
    vi.resetModules();
    vi.doMock('hls.js', () => {
      throw new Error('chunk failed to load');
    });
    const { default: FreshPlayer } = await import('./HlsVideoPlayer');
    const { container } = render(
      <FreshPlayer
        src="https://cdn.test/clip.mp4"
        hlsUrl="https://cdn.test/clip/master.m3u8"
      />,
    );

    await waitFor(() =>
      expect(video(container).src).toBe('https://cdn.test/clip.mp4'),
    );
    expect(hls.instances).toHaveLength(0);
  });
});
