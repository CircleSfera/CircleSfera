import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { profileApi } from '../services/profile.service';
import { forgetBrowserPush } from '../utils/pushServiceWorker';
import { useAuthStore } from './authStore';

vi.mock('../utils/pushServiceWorker', () => ({ forgetBrowserPush: vi.fn() }));

vi.mock('../services/profile.service', () => ({
  profileApi: { switchProfile: vi.fn(), getMyProfile: vi.fn() },
}));

describe('authStore.switchProfile', () => {
  const deleteCache = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('caches', { delete: deleteCache });
    deleteCache.mockResolvedValue(true);
    vi.mocked(profileApi.switchProfile).mockResolvedValue({} as never);
    useAuthStore.setState({
      profile: { id: 'p-old', username: 'old' } as never,
      isAuthenticated: true,
      isCreatorModeActive: true,
      isSessionChecked: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clears the cached API responses before the session changes Profile', async () => {
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p-new', username: 'new' },
    } as never);

    await useAuthStore.getState().switchProfile?.('p-new');

    expect(deleteCache).toHaveBeenCalledWith('api-cache');
    expect(deleteCache.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(profileApi.switchProfile).mock.invocationCallOrder[0],
    );
    expect(useAuthStore.getState()).toMatchObject({
      profile: { id: 'p-new' },
      isCreatorModeActive: false,
    });
    // The browser's push is the person's, whichever Profile they use.
    expect(forgetBrowserPush).not.toHaveBeenCalled();
  });

  it('does not switch when the cache cannot be cleared', async () => {
    deleteCache.mockRejectedValue(new Error('blocked'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      useAuthStore.getState().switchProfile?.('p-new'),
    ).rejects.toThrow();

    expect(profileApi.switchProfile).not.toHaveBeenCalled();
    expect(useAuthStore.getState().profile).toMatchObject({ id: 'p-old' });
  });

  it('a failed refresh after the switch still counts as switched', async () => {
    vi.mocked(profileApi.getMyProfile).mockRejectedValue(new Error('down'));

    await expect(
      useAuthStore.getState().switchProfile?.('p-new'),
    ).resolves.toBeUndefined();

    // The reload that follows loads the new Profile again, and the one
    // before is not shown meanwhile.
    expect(useAuthStore.getState()).toMatchObject({
      isSessionChecked: false,
      isAuthenticated: true,
      profile: null,
    });
  });

  it('does not take what the service worker kept as the new Profile', async () => {
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p-old' },
      headers: { 'x-from-cache': '1' },
    } as never);
    await useAuthStore.getState().switchProfile?.('p-new');
    expect(useAuthStore.getState().profile).toBeNull();
  });

  it('does not take back the Profile before, asked for before the switch', async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(profileApi.getMyProfile)
      .mockReturnValueOnce(
        new Promise((done) => {
          answer = done;
        }) as never,
      )
      .mockResolvedValueOnce({ data: { id: 'p-new' } } as never);
    useAuthStore.setState({ isSessionChecked: false });
    const checking = useAuthStore.getState().checkSession();

    await useAuthStore.getState().switchProfile?.('p-new');
    answer({ data: { id: 'p-old' } });
    await checking;

    expect(useAuthStore.getState().profile).toEqual({ id: 'p-new' });

    // Nor one that a save on its way brings.
    useAuthStore.getState().setProfile({ id: 'p-old' } as never);
    expect(useAuthStore.getState().profile).toEqual({ id: 'p-new' });
  });

  it('loads the page again when the browser shows it as it was before', async () => {
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p-new' },
    } as never);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    await useAuthStore.getState().switchProfile?.('p-new');

    const shown = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    shown(false);
    expect(reload).not.toHaveBeenCalled();
    shown(true);
    expect(reload).toHaveBeenCalledOnce();
  });
});
