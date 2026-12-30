import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pushApi } from '../services/push.service';
import {
  browserPushWanted,
  forgetBrowserPush,
  getExistingPushRegistration,
  noteBrowserPushSaved,
  setBrowserPushWanted,
  toPushSubscribePayload,
  urlBase64ToUint8Array,
} from './pushServiceWorker';

vi.mock('../services/push.service', () => ({
  pushApi: { unsubscribe: vi.fn() },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getExistingPushRegistration', () => {
  it('returns null when the API is missing', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: undefined,
    });
    await expect(getExistingPushRegistration()).resolves.toBeNull();
  });
});

describe('forgetBrowserPush', () => {
  const unsubscribe = vi.fn();
  const getRegistration = vi.fn();
  const held = { endpoint: 'https://push.example.com/abc', unsubscribe };

  beforeEach(() => {
    vi.resetAllMocks();
    unsubscribe.mockResolvedValue(true);
    vi.mocked(pushApi.unsubscribe).mockResolvedValue({} as never);
    getRegistration.mockResolvedValue({
      pushManager: { getSubscription: async () => held },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      // With no service worker, what waits for one waits for ever.
      value: { getRegistration, ready: new Promise(() => {}) },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ends the subscription of the browser, and the server forgets it', async () => {
    await expect(forgetBrowserPush()).resolves.toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(pushApi.unsubscribe).toHaveBeenCalledWith(held.endpoint);
  });

  it('ends it in the browser alone when there is no session left', async () => {
    await expect(forgetBrowserPush(false)).resolves.toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(pushApi.unsubscribe).not.toHaveBeenCalled();
  });

  it('ends it in the browser when the server cannot be told', async () => {
    vi.mocked(pushApi.unsubscribe).mockRejectedValue(new Error('offline'));
    await expect(forgetBrowserPush()).resolves.toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('ends it in the browser, and waits no more, when the server does not answer', async () => {
    vi.useFakeTimers();
    vi.mocked(pushApi.unsubscribe).mockReturnValue(new Promise(() => {}));
    const done = vi.fn();
    void forgetBrowserPush().then(done);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(done).toHaveBeenCalledWith(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('leaves alone one saved for a person while the browser was slow to answer', async () => {
    const registered = await getRegistration();
    let answer: () => void = () => {};
    getRegistration.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = () => resolve(registered);
      }),
    );
    const forgotten = forgetBrowserPush(false);
    noteBrowserPushSaved();
    answer();
    await expect(forgotten).resolves.toBe(false);
    expect(unsubscribe).not.toHaveBeenCalled();

    await expect(forgetBrowserPush(false)).resolves.toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('comes back on for the person signing out only when the subscription was theirs', async () => {
    localStorage.clear();
    const signingOut = async (count: number, ...leaving: string[]) => {
      vi.mocked(pushApi.unsubscribe).mockResolvedValue({
        data: { count },
      } as never);
      await forgetBrowserPush(true, ...leaving);
    };
    await signingOut(0, 'u1');
    // Turned off, not signed out.
    await signingOut(1);
    expect(browserPushWanted('u1')).toBe(false);
    await signingOut(1, 'u1');
    expect(browserPushWanted('u1')).toBe(true);
    expect(browserPushWanted('u2')).toBe(false);
  });

  it('takes the notices still shown with the person who leaves, and leaves them to one who stays', async () => {
    const close = vi.fn();
    getRegistration.mockResolvedValue({
      pushManager: { getSubscription: async () => null },
      getNotifications: async () => [{ close }, { close }],
    });
    await forgetBrowserPush();
    expect(close).not.toHaveBeenCalled();
    await forgetBrowserPush(true, null);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    await forgetBrowserPush(false);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(4));
  });

  it('says so when the browser keeps its subscription', async () => {
    unsubscribe.mockRejectedValue(new Error('not now'));
    await expect(forgetBrowserPush()).resolves.toBe(false);
  });

  it.each([
    ['service worker', undefined],
    ['push', {}],
    ['subscription', { pushManager: { getSubscription: async () => null } }],
  ])('has nothing to do in a browser with no %s', async (_what, registered) => {
    getRegistration.mockResolvedValue(registered);
    await expect(forgetBrowserPush()).resolves.toBe(true);
    expect(pushApi.unsubscribe).not.toHaveBeenCalled();
  });
});

describe('setBrowserPushWanted', () => {
  it('turns it off for everyone when who turned it off is not known', () => {
    localStorage.clear();
    localStorage.setItem('other', '1');
    setBrowserPushWanted('u1', true);
    setBrowserPushWanted('u2', true);
    setBrowserPushWanted('u2', false);
    expect(browserPushWanted('u1')).toBe(true);
    setBrowserPushWanted(null, false);
    expect(browserPushWanted('u1')).toBe(false);
    expect(localStorage.getItem('other')).toBe('1');
  });
});

describe('toPushSubscribePayload', () => {
  it('keeps only endpoint and keys so forbidNonWhitelisted does not reject', () => {
    const payload = toPushSubscribePayload({
      toJSON: () => ({
        endpoint: 'https://push.example.com/abc',
        expirationTime: null,
        keys: { p256dh: 'p', auth: 'a' },
      }),
    } as unknown as PushSubscription);

    expect(payload).toEqual({
      endpoint: 'https://push.example.com/abc',
      keys: { p256dh: 'p', auth: 'a' },
    });
    expect(payload).not.toHaveProperty('expirationTime');
  });

  it('throws when keys are missing', () => {
    expect(() =>
      toPushSubscribePayload({
        toJSON: () => ({ endpoint: 'https://push.example.com/abc' }),
      } as unknown as PushSubscription),
    ).toThrow('INVALID_PUSH_SUBSCRIPTION');
  });
});

describe('urlBase64ToUint8Array', () => {
  it('decodes URL-safe base64 without padding', () => {
    const bytes = urlBase64ToUint8Array('AQID');
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
  });
});
