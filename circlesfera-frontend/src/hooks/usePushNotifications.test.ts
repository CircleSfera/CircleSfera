import { PushNotifications } from '@capacitor/push-notifications';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../services';
import { apiClient } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import { usePushNotifications } from './usePushNotifications';

// Whether the tests run as the app on a phone, and which one; the web by
// default.
const platform = vi.hoisted(() => ({
  native: false,
  os: 'ios' as 'ios' | 'android',
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => platform.native,
    getPlatform: () => (platform.native ? platform.os : 'web'),
  },
}));

vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    checkPermissions: vi.fn(),
    requestPermissions: vi.fn(),
    register: vi.fn(),
    unregister: vi.fn(),
    addListener: vi.fn(),
  },
}));

vi.mock('../services', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));
vi.mock('../services/api', () => ({ apiClient: { delete: vi.fn() } }));

const mockPushManager = {
  getSubscription: vi.fn(),
  subscribe: vi.fn(),
};

function mockServiceWorkerReady(
  registration: Partial<ServiceWorkerRegistration> = {},
) {
  const registered = { pushManager: mockPushManager, ...registration };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      ready: Promise.resolve(registered),
      getRegistration: async () => registered,
    },
  });
}

// A browser that keeps its subscription until it is undone, across reloads.
function keepingBrowser(held = false) {
  const browser = {
    held,
    subscription: {
      endpoint: 'https://push.example.com/abc',
      toJSON: () => ({ endpoint: 'https://push.example.com/abc' }),
      unsubscribe: vi.fn(async () => {
        browser.held = false;
        return true;
      }),
    },
  };
  mockPushManager.getSubscription.mockImplementation(async () =>
    browser.held ? browser.subscription : null,
  );
  mockPushManager.subscribe.mockImplementation(async () => {
    browser.held = true;
    return browser.subscription;
  });
  vi.mocked(api.get).mockResolvedValue({
    data: { publicKey: 'AQIDBA==' },
  } as never);
  return browser;
}

describe('usePushNotifications (web)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'PushManager', {
      configurable: true,
      value: function PushManager() {},
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: {
        permission: 'granted',
        requestPermission: vi.fn().mockResolvedValue('granted'),
      },
    });
    mockPushManager.getSubscription.mockResolvedValue(null);
    mockServiceWorkerReady();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    localStorage.clear();
  });

  it('detects web push support', async () => {
    const { result } = renderHook(() => usePushNotifications());

    await waitFor(() => {
      expect(result.current.isSupported).toBe(true);
    });
    expect(result.current.isSubscribed).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it('subscribes via VAPID key and posts subscription JSON', async () => {
    const subscription = {
      endpoint: 'https://push.example.com/abc',
      toJSON: () => ({
        endpoint: 'https://push.example.com/abc',
        keys: { p256dh: 'p', auth: 'a' },
      }),
    };
    mockPushManager.subscribe.mockResolvedValue(subscription);
    vi.mocked(api.get).mockResolvedValue({
      data: { publicKey: 'AQIDBA==' },
    } as never);
    vi.mocked(api.post).mockResolvedValue({} as never);

    const { result } = renderHook(() => usePushNotifications());

    await waitFor(() => {
      expect(result.current.isSupported).toBe(true);
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.requestPermission();
    });

    expect(ok).toBe(true);
    expect(result.current.isSubscribed).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(api.get).toHaveBeenCalledWith('/push/public-key');
    expect(api.post).toHaveBeenCalledWith('/push/subscribe', {
      endpoint: 'https://push.example.com/abc',
      keys: { p256dh: 'p', auth: 'a' },
    });
  });

  it('leaves the browser with no subscription when it could not be saved', async () => {
    keepingBrowser();
    const failure = new Error('not saved');
    vi.mocked(api.post).mockRejectedValueOnce(failure);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const first = renderHook(() => usePushNotifications());
    await waitFor(() => expect(first.result.current.isSupported).toBe(true));
    let ok = true;
    await act(async () => {
      ok = await first.result.current.requestPermission();
    });

    expect(ok).toBe(false);
    expect(first.result.current.isSubscribed).toBe(false);
    expect(logged).toHaveBeenCalledWith(
      'Failed to subscribe to push notifications',
      failure,
    );

    // The page is loaded again, by whoever is signed in then.
    first.unmount();
    mockPushManager.getSubscription.mockClear();
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() =>
      expect(mockPushManager.getSubscription).toHaveBeenCalled(),
    );
    await act(async () => undefined);
    expect(result.current.isSubscribed).toBe(false);
  });

  it('keeps the subscription the browser already had when saving it again fails', async () => {
    const browser = keepingBrowser(true);
    vi.mocked(api.post).mockRejectedValueOnce(new Error('not saved'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.isSubscribed).toBe(true));

    await act(async () => {
      expect(await result.current.requestPermission()).toBe(false);
    });

    expect(browser.held).toBe(true);
    expect(result.current.isSubscribed).toBe(true);
  });

  // What signing out does to the browser, without the page that it loads.
  const signOut = (browser: { held: boolean }) => {
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    browser.held = false;
  };

  it('subscribes the browser again for a person who had push on here, and for nobody else', async () => {
    const browser = keepingBrowser();
    vi.mocked(api.post).mockResolvedValue({} as never);
    signIn('u1');
    const { result } = renderHook(() => usePushNotifications());
    await act(async () => {
      await result.current.requestPermission();
    });
    expect(api.post).toHaveBeenCalledTimes(1);

    act(() => signOut(browser));
    act(() => signIn('u2'));
    await act(async () => undefined);
    expect(browser.held).toBe(false);

    act(() => signOut(browser));
    act(() => signIn('u1'));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(browser.held).toBe(true);

    // Turned off here, it stays off.
    await act(async () => {
      await result.current.unsubscribeUser();
    });
    act(() => signOut(browser));
    act(() => signIn('u1'));
    await act(async () => undefined);
    expect(browser.held).toBe(false);
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it('saves again, once, the subscription the browser kept for a person who has push on here', async () => {
    const browser = keepingBrowser(true);
    vi.mocked(api.post).mockResolvedValue({} as never);
    localStorage.setItem('cs_browser_push_on:kept', '1');
    signIn('kept');
    const first = renderHook(() => usePushNotifications());
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    first.unmount();
    renderHook(() => usePushNotifications());
    await act(async () => undefined);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(browser.held).toBe(true);
  });

  it('saves it for a second person after the first, never as if it were done', async () => {
    const browser = keepingBrowser();
    let answer: () => void = () => {};
    vi.mocked(api.post)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = () => resolve({} as never);
        }),
      )
      .mockResolvedValue({} as never);
    signIn('u1');
    const { result } = renderHook(() => usePushNotifications());
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.requestPermission();
    });
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));

    act(() => signIn('u2'));
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      second = result.current.requestPermission();
    });
    await act(async () => undefined);
    expect(api.post).toHaveBeenCalledTimes(1);

    answer();
    await act(async () => {
      expect(await Promise.all([first, second])).toEqual([true, true]);
    });
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(browser.held).toBe(true);
  });

  it('does not subscribe again what the browser no longer allows', async () => {
    const browser = keepingBrowser();
    localStorage.setItem('cs_browser_push_on:u1', '1');
    Object.assign(window.Notification, { permission: 'denied' });
    signIn('u1');
    renderHook(() => usePushNotifications());
    await act(async () => undefined);
    expect(browser.held).toBe(false);
  });

  it('saves nothing for a person who signed out meanwhile', async () => {
    const browser = keepingBrowser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    signIn('u1');
    const { result } = renderHook(() => usePushNotifications());
    mockPushManager.subscribe.mockImplementationOnce(async () => {
      signOut(browser);
      browser.held = true;
      return browser.subscription;
    });

    await act(async () => {
      expect(await result.current.requestPermission()).toBe(false);
    });

    expect(api.post).not.toHaveBeenCalled();
    expect(browser.held).toBe(false);
  });

  it('returns false when the user denies notification permission', async () => {
    vi.mocked(window.Notification.requestPermission).mockResolvedValueOnce(
      'denied',
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => usePushNotifications());

    await waitFor(() => {
      expect(result.current.isSupported).toBe(true);
    });

    let ok = true;
    await act(async () => {
      ok = await result.current.requestPermission();
    });

    expect(ok).toBe(false);
    expect(result.current.isSubscribed).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(api.post).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      'Failed to subscribe to push notifications',
      new Error('Permission not granted for web push notifications'),
    );
  });

  it('unsubscribes and notifies backend', async () => {
    const { subscription } = keepingBrowser(true);
    vi.mocked(apiClient.delete).mockResolvedValue({} as never);

    const { result } = renderHook(() => usePushNotifications());

    await waitFor(() => {
      expect(result.current.isSubscribed).toBe(true);
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.unsubscribeUser();
    });

    expect(ok).toBe(true);
    expect(subscription.unsubscribe).toHaveBeenCalled();
    expect(apiClient.delete).toHaveBeenCalledWith(
      '/push/unsubscribe?endpoint=https%3A%2F%2Fpush.example.com%2Fabc',
      expect.anything(),
    );
    expect(result.current.isSubscribed).toBe(false);
  });

  it('stays on when the browser keeps its subscription', async () => {
    const { subscription } = keepingBrowser(true);
    subscription.unsubscribe.mockRejectedValueOnce(new Error('not now'));
    vi.mocked(apiClient.delete).mockResolvedValue({} as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.isSubscribed).toBe(true));

    await act(async () => {
      expect(await result.current.unsubscribeUser()).toBe(false);
    });
    expect(result.current.isSubscribed).toBe(true);
  });
});

// The account signed in on the phone (User.id).
function signIn(userId: string) {
  useAuthStore.setState({
    isAuthenticated: true,
    profile: { userId } as never,
  });
}

// The listener the hook gave the phone for Apple's token.
function registrationListener() {
  const calls = vi.mocked(PushNotifications.addListener).mock
    .calls as unknown as [string, (token: { value: string }) => void][];
  return calls.find(([event]) => event === 'registration')?.[1];
}

describe('usePushNotifications (on a phone)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    platform.native = true;
    vi.mocked(PushNotifications.addListener).mockResolvedValue({
      remove: vi.fn(),
    } as never);
    vi.mocked(PushNotifications.unregister).mockResolvedValue(
      undefined as never,
    );
  });

  afterEach(() => {
    // The hook goes before the account does: signing out under a mounted hook
    // would start a new check of the phone after the test.
    cleanup();
    vi.restoreAllMocks();
    platform.native = false;
    platform.os = 'ios';
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    localStorage.clear();
  });

  it("sends the iPhone's Apple token to the server once the phone gives it", async () => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive: 'granted',
    } as never);
    vi.mocked(api.post).mockResolvedValue({} as never);
    signIn('u1');
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe('granted'));

    const registration = registrationListener();
    expect(registration).toBeDefined();
    act(() => registration?.({ value: 'a1b2c3' }));

    expect(api.post).toHaveBeenCalledWith('/push/subscribe-native', {
      token: 'a1b2c3',
      platform: 'ios',
    });
    expect(localStorage.getItem('cs_native_push_token')).toBe('a1b2c3');
  });

  it('registers the iPhone again once a person is signed in and the phone allows push', async () => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive: 'granted',
    } as never);
    useAuthStore.setState({ isAuthenticated: false });
    const { result, rerender } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe('granted'));
    expect(PushNotifications.register).not.toHaveBeenCalled();

    act(() => signIn('u1'));
    rerender();

    await waitFor(() => expect(PushNotifications.register).toHaveBeenCalled());
    await waitFor(() => expect(result.current.isSubscribed).toBe(true));
  });

  it('does not register again after the person turned push off here, and shows it off', async () => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive: 'granted',
    } as never);
    signIn('u1');
    const first = renderHook(() => usePushNotifications());
    await waitFor(() => expect(PushNotifications.register).toHaveBeenCalled());

    await act(async () => {
      await first.result.current.unsubscribeUser();
    });
    first.unmount();
    vi.mocked(PushNotifications.register).mockClear();

    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe('granted'));
    expect(result.current.isSubscribed).toBe(false);
    expect(PushNotifications.register).not.toHaveBeenCalled();

    // Turning it on again here clears that.
    await act(async () => {
      await result.current.requestPermission();
    });
    expect(PushNotifications.register).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('cs_native_push_off:u1')).toBeNull();
  });

  it('does not send the token Apple gives after push was turned off here, and takes the phone off again', async () => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive: 'granted',
    } as never);
    signIn('u1');
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(PushNotifications.register).toHaveBeenCalled());

    await act(async () => {
      await result.current.unsubscribeUser();
    });
    vi.mocked(PushNotifications.unregister).mockClear();
    // Apple answers the earlier register() only now.
    registrationListener()?.({ value: 'a1b2c3' });

    expect(api.post).not.toHaveBeenCalled();
    expect(PushNotifications.unregister).toHaveBeenCalled();
    expect(localStorage.getItem('cs_native_push_token')).toBeNull();
  });

  it('does not send the token Apple gives once nobody is signed in', async () => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive: 'granted',
    } as never);
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe('granted'));

    registrationListener()?.({ value: 'a1b2c3' });

    expect(api.post).not.toHaveBeenCalled();
    expect(PushNotifications.unregister).toHaveBeenCalled();
  });

  it('registers nothing when push is turned off while the phone is still being asked', async () => {
    let answer: (status: { receive: string }) => void = () => undefined;
    vi.mocked(PushNotifications.checkPermissions).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve as never;
        }) as never,
    );
    signIn('u1');
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() =>
      expect(PushNotifications.checkPermissions).toHaveBeenCalled(),
    );

    await act(async () => {
      await result.current.unsubscribeUser();
    });
    await act(async () => {
      answer({ receive: 'granted' });
    });

    expect(PushNotifications.register).not.toHaveBeenCalled();
  });

  it('keeps push turned off for the account that turned it off only', async () => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive: 'granted',
    } as never);
    signIn('u1');
    const first = renderHook(() => usePushNotifications());
    await waitFor(() => expect(PushNotifications.register).toHaveBeenCalled());
    await act(async () => {
      await first.result.current.unsubscribeUser();
    });
    first.unmount();
    vi.mocked(PushNotifications.register).mockClear();

    // Another person signs in on the same phone.
    signIn('u2');
    const { result } = renderHook(() => usePushNotifications());

    await waitFor(() => expect(PushNotifications.register).toHaveBeenCalled());
    await waitFor(() => expect(result.current.isSubscribed).toBe(true));
  });

  it('offers no push in the Android app: it asks nothing and registers nothing', async () => {
    platform.os = 'android';
    const { result } = renderHook(() => usePushNotifications());

    let subscribed: boolean | undefined;
    await act(async () => {
      subscribed = await result.current.requestPermission();
    });

    expect(subscribed).toBe(false);
    expect(result.current.isSupported).toBe(false);
    expect(result.current.isAndroidApp).toBe(true);
    expect(PushNotifications.checkPermissions).not.toHaveBeenCalled();
    expect(PushNotifications.requestPermissions).not.toHaveBeenCalled();
    expect(PushNotifications.addListener).not.toHaveBeenCalled();
    expect(PushNotifications.register).not.toHaveBeenCalled();
  });

  it.each([
    ['granted', 'granted'],
    ['denied', 'denied'],
    ['prompt', 'default'],
    ['prompt-with-rationale', 'default'],
  ])('reads "%s" from the phone as "%s"', async (receive, expected) => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive,
    } as never);

    const { result } = renderHook(() => usePushNotifications());

    await waitFor(() => expect(result.current.permission).toBe(expected));
    expect(result.current.isSubscribed).toBe(receive === 'granted');
  });

  it('says blocked, not undecided, when the person refuses the question of the phone', async () => {
    vi.mocked(PushNotifications.checkPermissions).mockResolvedValue({
      receive: 'prompt',
    } as never);
    vi.mocked(PushNotifications.requestPermissions).mockResolvedValue({
      receive: 'denied',
    } as never);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() =>
      expect(PushNotifications.checkPermissions).toHaveBeenCalled(),
    );

    let subscribed: boolean | undefined;
    await act(async () => {
      subscribed = await result.current.requestPermission();
    });

    expect(subscribed).toBe(false);
    expect(result.current.permission).toBe('denied');
    expect(PushNotifications.register).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      'Failed to subscribe to push notifications',
      new Error('User denied native permissions'),
    );
  });
});
