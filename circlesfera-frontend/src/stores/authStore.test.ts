import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi } from '../services/auth.service';
import {
  markSessionRenewed,
  msUntilRenewalDue,
} from '../services/sessionFreshness';
import type { Profile } from '../types';
import { forgetBrowserPush } from '../utils/pushServiceWorker';
import { useAuthStore } from './authStore';

vi.mock('../utils/pushServiceWorker', () => ({
  forgetBrowserPush: vi.fn(async () => true),
}));

vi.mock('../services/auth.service', () => ({
  authApi: {
    logout: vi.fn().mockResolvedValue({ data: {} }),
  },
}));

const assign = vi.fn();
const originalLocation = window.location;

describe('authStore', () => {
  beforeEach(() => {
    useAuthStore.setState({
      profile: null,
      isAuthenticated: false,
    });
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('should have initial state', () => {
    const state = useAuthStore.getState();
    expect(state.profile).toBeNull();
    expect(state.isAuthenticated).toBe(false);
  });

  it('should set authenticated status', () => {
    useAuthStore.getState().setAuthenticated();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('should set profile', () => {
    const mockProfile = { id: '1', username: 'testuser' } as unknown as Profile;
    useAuthStore.getState().setProfile(mockProfile);

    expect(useAuthStore.getState().profile).toEqual(mockProfile);
  });

  // The creator mode the Profile page toggles survives a reload, and signing
  // out turns it off so the next person does not start in it.
  it('keeps the creator mode across reloads until signing out', async () => {
    useAuthStore.getState().setCreatorMode(true);
    expect(useAuthStore.getState().isCreatorModeActive).toBe(true);
    expect(
      JSON.parse(localStorage.getItem('auth-storage') ?? '{}').state,
    ).toMatchObject({ isCreatorModeActive: true });

    useAuthStore.getState().setCreatorMode(false);
    expect(useAuthStore.getState().isCreatorModeActive).toBe(false);

    useAuthStore.getState().setCreatorMode(true);
    await useAuthStore.getState().logout();
    expect(useAuthStore.getState().isCreatorModeActive).toBe(false);
    expect(
      JSON.parse(localStorage.getItem('auth-storage') ?? '{}').state,
    ).toMatchObject({ isCreatorModeActive: false });
  });

  it('should clear state on logout', async () => {
    useAuthStore.getState().setAuthenticated();
    const mockProfile = { id: '1', username: 'testuser' } as unknown as Profile;
    useAuthStore.getState().setProfile(mockProfile);

    await useAuthStore.getState().logout();

    const state = useAuthStore.getState();
    expect(state.profile).toBeNull();
    expect(state.isAuthenticated).toBe(false);
    expect(authApi.logout).toHaveBeenCalledTimes(1);
  });

  // The next person to sign in on this browser starts with no record of how
  // fresh a session is.
  it('forgets when the session was last renewed on logout', async () => {
    markSessionRenewed('/auth/refresh');
    expect(msUntilRenewalDue('/auth/refresh')).toBeGreaterThan(0);

    await useAuthStore.getState().logout();

    expect(msUntilRenewalDue('/auth/refresh')).toBe(0);
  });

  // The query cache and the in-memory stores hold what the person who left
  // was shown: the app loads again so none of it reaches the next person.
  it('loads the app again at sign-in once the session is revoked', async () => {
    useAuthStore.getState().setAuthenticated();

    await useAuthStore.getState().logout();

    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/accounts/login');
    expect(vi.mocked(authApi.logout).mock.invocationCallOrder[0]).toBeLessThan(
      assign.mock.invocationCallOrder[0],
    );
  });

  it('leaves a known notice for the sign-in page, and nothing else', async () => {
    await useAuthStore.getState().logout('deletion_scheduled');
    expect(assign).toHaveBeenLastCalledWith(
      '/accounts/login?notice=deletion_scheduled',
    );

    // A click handler given straight to an onClick passes its event.
    await useAuthStore.getState().logout(new MouseEvent('click') as never);
    expect(assign).toHaveBeenLastCalledWith('/accounts/login');
  });

  // A session that ran out: the sign-out ends where the 401 handler sends,
  // with the page to return to, so neither navigation loses it.
  it('ends a sign-out for a session that ran out on sign-in with the page to return to', async () => {
    window.dispatchEvent(
      new CustomEvent('auth:unauthorized', {
        detail: { returnTo: '/accounts/login?next=%2Fana%3Ftab%3Dtagged' },
      }),
    );
    await vi.waitFor(() =>
      expect(assign).toHaveBeenLastCalledWith(
        '/accounts/login?next=%2Fana%3Ftab%3Dtagged',
      ),
    );
    expect(authApi.logout).toHaveBeenCalledTimes(1);
  });

  it('follows only a sign-in address as the page to return to', async () => {
    await useAuthStore
      .getState()
      .logout(undefined, 'https://evil.example/accounts/login');
    expect(assign).toHaveBeenLastCalledWith('/accounts/login');

    await useAuthStore.getState().logout(undefined, '/p/1');
    expect(assign).toHaveBeenLastCalledWith('/accounts/login');

    // An event without a page to return to, as before.
    window.dispatchEvent(new CustomEvent('auth:unauthorized'));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(3));
    expect(assign).toHaveBeenLastCalledWith('/accounts/login');
  });

  it('takes the browser off push while the session is still open', async () => {
    useAuthStore.setState({
      profile: { userId: 'u1' } as unknown as Profile,
    });
    await useAuthStore.getState().logout();

    expect(forgetBrowserPush).toHaveBeenCalledTimes(1);
    expect(forgetBrowserPush).toHaveBeenCalledWith(true, 'u1');
    expect(
      vi.mocked(forgetBrowserPush).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(authApi.logout).mock.invocationCallOrder[0]);
  });

  it('loads the app again even when the server cannot be told', async () => {
    vi.mocked(authApi.logout).mockRejectedValueOnce(new Error('offline'));
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await useAuthStore.getState().logout();

    expect(assign).toHaveBeenCalledWith('/accounts/login');
    consoleError.mockRestore();
  });
});
