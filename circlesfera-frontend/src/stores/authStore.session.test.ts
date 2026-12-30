import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi } from '../services/auth.service';
import { profileApi } from '../services/profile.service';
import { forgetBrowserPush } from '../utils/pushServiceWorker';
import { useTabLeftBehind } from '../utils/sharedSession';
import { useAuthStore } from './authStore';

vi.mock('../utils/pushServiceWorker', () => ({
  forgetBrowserPush: vi.fn(async () => true),
}));

// Signing out loads the app again, which jsdom cannot do.
const originalLocation = window.location;

vi.mock('../services/profile.service', () => ({
  profileApi: { getMyProfile: vi.fn(), switchProfile: vi.fn() },
}));
vi.mock('../services/auth.service', () => ({
  authApi: { logout: vi.fn() },
}));

const reset = (state: Partial<ReturnType<typeof useAuthStore.getState>>) =>
  useAuthStore.setState({
    profile: null,
    isAuthenticated: false,
    isCreatorModeActive: false,
    isSessionChecked: false,
    isCheckingSession: false,
    ...state,
  });

describe('authStore session check', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reset({});
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign: vi.fn() },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('does not call the server when nothing was remembered', async () => {
    await useAuthStore.getState().checkSession();

    expect(profileApi.getMyProfile).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isSessionChecked).toBe(true);
    // With nobody signed in the browser shows no one's notices; there is no
    // session to tell the server with.
    expect(vi.mocked(forgetBrowserPush).mock.calls).toEqual([[false]]);
  });

  it('refreshes a remembered session with the current profile', async () => {
    reset({ isAuthenticated: true, profile: { id: 'old' } as never });
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p1' },
    } as never);

    await useAuthStore.getState().checkSession();

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      isSessionChecked: true,
      isCheckingSession: false,
      profile: { id: 'p1' },
    });
    expect(forgetBrowserPush).not.toHaveBeenCalled();
  });

  it('checks once even when asked several times at once', async () => {
    reset({ isAuthenticated: true });
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p1' },
    } as never);

    await Promise.all([
      useAuthStore.getState().checkSession(),
      useAuthStore.getState().checkSession(),
    ]);
    await useAuthStore.getState().checkSession();

    expect(profileApi.getMyProfile).toHaveBeenCalledTimes(1);
  });

  it('forgets a session the server rejects', async () => {
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    vi.mocked(profileApi.getMyProfile).mockRejectedValue(
      Object.assign(new Error('401'), { status: 401 }),
    );

    await useAuthStore.getState().checkSession();

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: false,
      profile: null,
      isSessionChecked: true,
    });
    expect(vi.mocked(forgetBrowserPush).mock.calls).toEqual([[false]]);
  });

  it.each([
    ['there is no connection', undefined],
    ['the server is down', 503],
    ['there were too many requests', 429],
  ])(
    'keeps the person signed in when %s, and asks again later',
    async (_, status) => {
      vi.useFakeTimers();
      reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
      vi.mocked(profileApi.getMyProfile)
        .mockRejectedValueOnce(Object.assign(new Error('not now'), { status }))
        .mockResolvedValueOnce({ data: { id: 'p1', bio: 'new' } } as never);

      await useAuthStore.getState().checkSession();
      expect(useAuthStore.getState()).toMatchObject({
        isAuthenticated: true,
        profile: { id: 'p1' },
        isSessionChecked: true,
        isCheckingSession: false,
      });

      await vi.advanceTimersByTimeAsync(10_000);
      expect(useAuthStore.getState().profile).toEqual({ id: 'p1', bio: 'new' });
      vi.useRealTimers();
    },
  );

  it('waits for the server when no Profile is remembered, asking until it answers', async () => {
    vi.useFakeTimers();
    reset({ isAuthenticated: true });
    vi.mocked(profileApi.getMyProfile)
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { id: 'p2' } } as never);

    await useAuthStore.getState().checkSession();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      isSessionChecked: false,
    });

    // As soon as there is a connection, without waiting for its turn.
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(useAuthStore.getState()).toMatchObject({
      profile: { id: 'p2' },
      isSessionChecked: true,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(profileApi.getMyProfile).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('opens with the Profile remembered while the server takes long, and takes its answer later', async () => {
    vi.useFakeTimers();
    let answer: (value: unknown) => void = () => {};
    vi.mocked(profileApi.getMyProfile).mockReturnValueOnce(
      new Promise((done) => {
        answer = done;
      }) as never,
    );
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    const checking = useAuthStore.getState().checkSession();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(useAuthStore.getState().isSessionChecked).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useAuthStore.getState()).toMatchObject({
      isSessionChecked: true,
      isAuthenticated: true,
      profile: { id: 'p1' },
    });

    // Asked once only: a session renewed on the way is not renewed twice.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(profileApi.getMyProfile).toHaveBeenCalledOnce();
    answer({ data: { id: 'p1', bio: 'new' } });
    await checking;
    expect(useAuthStore.getState().profile).toEqual({ id: 'p1', bio: 'new' });
    vi.useRealTimers();
  });

  it('asks again at once when the connection comes back while it waits', async () => {
    reset({ isAuthenticated: true });
    vi.mocked(profileApi.getMyProfile)
      .mockReturnValueOnce(new Promise(() => {}) as never)
      .mockResolvedValueOnce({ data: { id: 'p1' } } as never);
    const checking = useAuthStore.getState().checkSession();
    window.dispatchEvent(new Event('online'));
    await checking;
    expect(useAuthStore.getState()).toMatchObject({
      isSessionChecked: true,
      profile: { id: 'p1' },
    });

    // And no more once it has been answered.
    window.dispatchEvent(new Event('online'));
    expect(profileApi.getMyProfile).toHaveBeenCalledTimes(2);
  });

  it('does not take what the service worker kept as the answer of the server', async () => {
    vi.useFakeTimers();
    vi.mocked(profileApi.getMyProfile)
      .mockResolvedValueOnce({
        data: { id: 'p0' },
        headers: { 'x-from-cache': '1' },
      } as never)
      .mockResolvedValueOnce({ data: { id: 'p1', bio: 'new' } } as never);
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    await useAuthStore.getState().checkSession();
    expect(useAuthStore.getState()).toMatchObject({
      isSessionChecked: true,
      profile: { id: 'p1' },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(useAuthStore.getState().profile).toEqual({ id: 'p1', bio: 'new' });
    vi.useRealTimers();
  });

  it('opens with what the service worker kept when nothing is remembered, and asks again', async () => {
    vi.useFakeTimers();
    vi.mocked(profileApi.getMyProfile)
      .mockResolvedValueOnce({
        data: { id: 'p1' },
        headers: { 'x-from-cache': '1' },
      } as never)
      .mockResolvedValueOnce({ data: { id: 'p1', bio: 'new' } } as never);
    reset({ isAuthenticated: true });
    await useAuthStore.getState().checkSession();
    expect(useAuthStore.getState()).toMatchObject({
      isSessionChecked: true,
      profile: { id: 'p1' },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(useAuthStore.getState().profile).toEqual({ id: 'p1', bio: 'new' });
    vi.useRealTimers();
  });

  it('is not changed under what is half made when left behind by another tab', async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    Object.assign(window.location, { reload });
    vi.mocked(profileApi.getMyProfile).mockResolvedValueOnce({
      data: { id: 'p2' },
    } as never);
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    useTabLeftBehind.setState({
      now: { signedIn: true, username: 'dos', before: 'uno' },
    });
    await useAuthStore.getState().checkSession();
    useAuthStore.getState().setProfile({ id: 'p2' } as never);
    expect(useAuthStore.getState().profile).toEqual({ id: 'p1' });
    expect(reload).not.toHaveBeenCalled();
    useTabLeftBehind.setState({ now: null });
    // It would ask again.
    vi.mocked(authApi.logout).mockResolvedValue({} as never);
    await useAuthStore.getState().logout();
    vi.useRealTimers();
  });

  it('opens in the same time however often the connection comes and goes', async () => {
    vi.useFakeTimers();
    vi.mocked(profileApi.getMyProfile).mockReturnValue(
      new Promise(() => {}) as never,
    );
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    void useAuthStore.getState().checkSession();
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(3_000);
      window.dispatchEvent(new Event('online'));
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(profileApi.getMyProfile).toHaveBeenCalledTimes(4);
    expect(useAuthStore.getState().isSessionChecked).toBe(true);
    vi.mocked(profileApi.getMyProfile).mockReset();
    vi.useRealTimers();
  });

  it('does not open as who signed out while the server took long', async () => {
    vi.useFakeTimers();
    vi.mocked(authApi.logout).mockResolvedValue({} as never);
    vi.mocked(profileApi.getMyProfile).mockReturnValueOnce(
      new Promise(() => {}) as never,
    );
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    void useAuthStore.getState().checkSession();
    await useAuthStore.getState().logout();
    // Someone else signing in, not checked yet.
    reset({ isAuthenticated: true, profile: { id: 'p2' } as never });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(useAuthStore.getState().isSessionChecked).toBe(false);
    vi.useRealTimers();
  });

  it('starts over when it had opened as a Profile the session is not of', async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    Object.assign(window.location, { reload });
    let answer: (value: unknown) => void = () => {};
    vi.mocked(profileApi.getMyProfile).mockReturnValueOnce(
      new Promise((done) => {
        answer = done;
      }) as never,
    );
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    const checking = useAuthStore.getState().checkSession();
    await vi.advanceTimersByTimeAsync(10_000);
    answer({ data: { id: 'p2' } });
    await checking;
    expect(useAuthStore.getState().profile).toEqual({ id: 'p2' });
    expect(reload).toHaveBeenCalledOnce();

    // In time, nothing had been shown yet.
    vi.mocked(profileApi.getMyProfile).mockResolvedValueOnce({
      data: { id: 'p2' },
    } as never);
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    await useAuthStore.getState().checkSession();
    expect(reload).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it.each([
    ['another Profile', { isAuthenticated: true, profile: { id: 'p2' } }, true],
    ['nobody', { isAuthenticated: false, profile: null }, true],
    [
      'the same person',
      { isAuthenticated: true, profile: { id: 'p1' } },
      false,
    ],
  ])(
    'a page the browser kept is loaded again only if the session is of someone else: %s',
    (_, state, reloads) => {
      reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
      const reload = vi.fn();
      Object.assign(window.location, { reload });
      localStorage.setItem('auth-storage', JSON.stringify({ state }));

      const shown = (persisted: boolean) =>
        window.dispatchEvent(
          Object.assign(new Event('pageshow'), { persisted }),
        );
      shown(false);
      expect(reload).not.toHaveBeenCalled();
      shown(true);
      expect(reload).toHaveBeenCalledTimes(reloads ? 1 : 0);
    },
  );

  it('keeps the page when what is remembered cannot be read', () => {
    const reload = vi.fn();
    Object.assign(window.location, { reload });
    localStorage.setItem('auth-storage', 'not json');
    window.dispatchEvent(
      Object.assign(new Event('pageshow'), { persisted: true }),
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('asks no more once the person has signed out, whatever was on its way', async () => {
    vi.useFakeTimers();
    vi.mocked(authApi.logout).mockResolvedValue({} as never);
    const refused = Object.assign(new Error('401'), { status: 401 });

    // Signed out while it waits to ask again.
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    vi.mocked(profileApi.getMyProfile).mockRejectedValueOnce(
      new Error('offline'),
    );
    await useAuthStore.getState().checkSession();
    await useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(profileApi.getMyProfile).toHaveBeenCalledOnce();

    // Signed out, and in again, while the server was being asked.
    let refuse: (error: Error) => void = () => {};
    vi.mocked(profileApi.getMyProfile).mockReturnValueOnce(
      new Promise((_, reject) => {
        refuse = reject;
      }) as never,
    );
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    const checking = useAuthStore.getState().checkSession();
    await useAuthStore.getState().logout();
    reset({ isAuthenticated: true, profile: { id: 'p2' } as never });
    refuse(refused);
    await checking;
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      profile: { id: 'p2' },
    });
    vi.useRealTimers();
  });

  it('signs out locally even when the server cannot be reached', async () => {
    reset({
      isAuthenticated: true,
      isCreatorModeActive: true,
      profile: { id: 'p1' } as never,
    });
    vi.mocked(authApi.logout).mockRejectedValue(new Error('offline'));
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    await useAuthStore.getState().logout();

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: false,
      isCreatorModeActive: false,
      profile: null,
    });
    consoleError.mockRestore();
  });

  it('signs out when any request reports the session ended', async () => {
    reset({ isAuthenticated: true, profile: { id: 'p1' } as never });
    vi.mocked(authApi.logout).mockResolvedValue({} as never);

    window.dispatchEvent(new Event('auth:unauthorized'));

    await vi.waitFor(() =>
      expect(useAuthStore.getState().isAuthenticated).toBe(false),
    );
    await vi.waitFor(() => expect(authApi.logout).toHaveBeenCalled());
  });
});
