import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pushApi } from '../services/push.service';
import {
  forgetBrowserPush,
  getExistingPushRegistration,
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
