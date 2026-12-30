import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { authApi } from '../services/auth.service';
import { profileApi } from '../services/profile.service';
import {
  forgetSessionRenewals,
  isSessionOver,
} from '../services/sessionFreshness';
import type { ProfileWithUser } from '../types';
import { isCachedAnswer } from '../utils/cachedAnswer';
import { reloadKeptPageOfAnother } from '../utils/keptPage';
import { forgetNativePushToken } from '../utils/nativePush';
import { forgetBrowserPush } from '../utils/pushServiceWorker';
import {
  followOtherTabs,
  isLeftBehind,
  sharedSessionStorage,
} from '../utils/sharedSession';

// Auth state store.
// Tokens are NO LONGER stored in this store or localStorage.
// They live exclusively in HTTP-only cookies managed by the backend.
// This store only tracks the current user profile and authentication status.
interface AuthState {
  profile: ProfileWithUser | null;
  isAuthenticated: boolean;
  isCreatorModeActive: boolean;
  // Whether the persisted session has been validated against the backend this app load.
  isSessionChecked: boolean;
  // Whether a session validation request is currently in flight (dedupe guard).
  isCheckingSession: boolean;
  setCreatorMode: (active: boolean) => void;
  setAuthenticated: () => void;
  setProfile: (profile: ProfileWithUser) => void;
  switchProfile?: (profileId: string) => Promise<void>;
  // `returnTo`: the sign-in address to go to when the session ran out
  // (signInPathFor of the page it ran out on).
  logout: (notice?: SignOutNotice, returnTo?: string) => Promise<void>;
  // Validates the locally-persisted auth state against the backend by
  // Fetching the current profile. Persisted `isAuthenticated`/`profile`
  // Can be stale (e.g. the HTTP-only session cookie expired while the
  // App was closed), so this must run once per app load before trusting
  // Them for protected routes.
  // Safe to call multiple times: it no-ops while a check is already in
  // Flight or once it has already completed for this app load.
  checkSession: () => Promise<void>;
}

// How long after the server could not be asked about the session it is asked
// again; twice as long each time, up to the longest.
const ASK_AGAIN_MS = 10_000;
const LONGEST_ASK_AGAIN_MS = 60_000;
// How long the app waits for the server before it opens with the Profile it
// remembers. The question itself may take longer, as the session may have to
// be renewed on the way.
const OPEN_WITHIN_MS = 10_000;
const STORAGE_KEY = 'auth-storage';
// Goes up when the session becomes someone else's or ends: what was asked
// about the one before is not taken.
let sessionTurn = 0;
// The Profile this page switched to. The page is about to be loaded again:
// until then, what was on its way for another Profile is not kept.
let switchedTo: string | null = null;

// A page the browser kept as it was and shows again (Back) still holds the
// Profile before the switch.
function reloadIfShownAgain(event: PageTransitionEvent) {
  if (event.persisted) window.location.reload();
}

// Runs `ask` after a wait, or as soon as there is a connection again.
function askLater(ask: () => void, wait: number) {
  const now = () => {
    clearTimeout(timer);
    window.removeEventListener('online', now);
    ask();
  };
  const timer = setTimeout(now, wait);
  window.addEventListener('online', now);
}

// Drops the Service Worker cache of API responses, which belong to whoever
// was signed in when they were fetched.
// Returns false when the cache exists but could not be cleared.
async function clearApiCache(): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return true;
  try {
    await caches.delete('api-cache');
    return true;
  } catch (e) {
    console.error('Failed to clear api-cache', e);
    return false;
  }
}

// A notice the sign-in page shows after signing out, since a notice shown
// before the reload would vanish with it. Only these names reach the address.
export const SIGN_OUT_NOTICES = ['deletion_scheduled'] as const;
export type SignOutNotice = (typeof SIGN_OUT_NOTICES)[number];

export function isSignOutNotice(value: unknown): value is SignOutNotice {
  return SIGN_OUT_NOTICES.includes(value as SignOutNotice);
}

// After signing out the app loads again from the sign-in page, as it does
// after a Profile switch: the query cache, every in-memory store (unread
// counts, live notices, chat presence, an open Studio project, a call) and the
// socket hold what the person who left was shown, and none of it may reach
// whoever signs in next on this tab.
// A session that ran out names the page it ran out on (`returnTo`, from
// signInPathFor): the sign-in page then carries it, so the person returns
// there after signing in again.
export function leaveSignedOut(notice?: unknown, returnTo?: unknown) {
  window.location.assign(
    isSignOutNotice(notice)
      ? `/accounts/login?notice=${notice}`
      : isSignInPath(returnTo)
        ? returnTo
        : '/accounts/login',
  );
}

// Only a sign-in address signInPathFor makes is followed: the page itself,
// or the page with a return address it checked.
function isSignInPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === '/accounts/login' || value.startsWith('/accounts/login?next='))
  );
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      profile: null,
      isAuthenticated: false,
      isCreatorModeActive: false,
      isSessionChecked: false,
      isCheckingSession: false,
      setCreatorMode: (active) => set({ isCreatorModeActive: active }),
      setAuthenticated: () => set({ isAuthenticated: true }),
      setProfile: (profile) => {
        if (switchedTo && profile?.id !== switchedTo) return;
        if (isLeftBehind()) return;
        set({ profile });
      },
      switchProfile: async (profileId: string) => {
        // Responses cached for the previous Profile must never reach the new
        // one, so the cache goes first and a failure stops the switch.
        if (!(await clearApiCache())) {
          throw new Error('Could not clear the API cache');
        }
        sessionTurn += 1;
        await profileApi.switchProfile(profileId);
        switchedTo = profileId;
        window.addEventListener('pageshow', reloadIfShownAgain);
        // From here the session belongs to the new Profile, and nothing of
        // the one before is shown as if it were it. The caller reloads the
        // app, which loads the new one if this refresh fails.
        set({
          profile: null,
          isCreatorModeActive: false,
          isSessionChecked: false,
        });
        try {
          const answer = await profileApi.getMyProfile();
          // One kept from before may be of the Profile before.
          if (!isCachedAnswer(answer)) {
            set({ profile: answer.data, isAuthenticated: true });
          }
        } catch {
          // The reload asks again.
        }
      },
      checkSession: async () => {
        const state = get();
        if (state.isSessionChecked || state.isCheckingSession) return;

        // Nothing was persisted as "logged in" — there is no session to validate.
        if (!state.isAuthenticated) {
          set({ isSessionChecked: true });
          // With nobody signed in, no one's notices are shown: a session that
          // ran out may have left the page before the browser was taken off.
          void forgetBrowserPush(false);
          return;
        }

        set({ isCheckingSession: true });
        const turn = sessionTurn;
        const openWithRemembered = () => {
          if (turn !== sessionTurn || !get().profile) return;
          set({ isSessionChecked: true, isCheckingSession: false });
        };
        const askAgain = (wait: number) =>
          askLater(() => {
            if (turn !== sessionTurn || !get().isAuthenticated) return;
            void ask(Math.min(wait * 2, LONGEST_ASK_AGAIN_MS));
          }, wait);
        const ask = async (wait: number): Promise<void> => {
          // With the connection back, what was sent on the one before may
          // never be answered: it is asked again at once.
          let isBack = false;
          let onBack = () => {};
          const back = new Promise<never>((_, reject) => {
            onBack = () => {
              isBack = true;
              reject(new Error('The connection changed'));
            };
          });
          window.addEventListener('online', onBack);
          try {
            const answer = await Promise.race([
              profileApi.getMyProfile(),
              back,
            ]);
            if (turn !== sessionTurn) return;
            // Kept from before by the service worker, it is not the server
            // saying whose the session is; and a tab left behind by another
            // one is told so, not changed under what is half made in it.
            const isKept = isCachedAnswer(answer);
            if (isLeftBehind() || (isKept && get().profile)) {
              openWithRemembered();
              askAgain(wait);
              return;
            }
            const { data } = answer;
            const { isSessionChecked: isOpen, profile: shown } = get();
            set({
              profile: data,
              isAuthenticated: true,
              isSessionChecked: true,
              isCheckingSession: false,
            });
            // Already open as another Profile: its screens start over.
            if (isOpen && shown?.id !== data.id) {
              await clearApiCache();
              window.location.reload();
            }
            // With nothing remembered, one kept from before is what there is.
            if (isKept) askAgain(wait);
          } catch (error) {
            if (turn !== sessionTurn) return;
            if (isBack) return ask(wait);
            if (isSessionOver(error)) {
              // Clear local auth state so guards stop treating the user as logged in.
              // No backend logout call here: the session is already invalid, and
              // The apiClient's own 401 interceptor already handles revocation
              // For requests made elsewhere in the app.
              set({
                profile: null,
                isAuthenticated: false,
                isSessionChecked: true,
                isCheckingSession: false,
              });
              void forgetBrowserPush(false);
              return;
            }
            // The server could not be asked (no connection, or it is down):
            // the person stays signed in with the Profile remembered, as the
            // server checks each request anyway. With none, the app waits.
            openWithRemembered();
            askAgain(wait);
          } finally {
            window.removeEventListener('online', onBack);
          }
        };
        // Once for all the times it is asked, however often the connection
        // comes and goes.
        const opens = setTimeout(openWithRemembered, OPEN_WITHIN_MS);
        await ask(ASK_AGAIN_MS);
        clearTimeout(opens);
      },
      logout: async (notice, returnTo) => {
        const leaving = get().profile?.userId ?? null;
        // 1. Reset local Zustand state synchronously to prevent infinite redirect loops
        forgetSessionRenewals();
        sessionTurn += 1;
        switchedTo = null;
        set({
          profile: null,
          isAuthenticated: false,
          isCreatorModeActive: false,
          isSessionChecked: true,
          isCheckingSession: false,
        });

        try {
          // 2. Take this phone or browser off push while the session still
          // allows it: the next person to sign in on it must not get this
          // one's notices.
          await Promise.all([
            forgetNativePushToken(),
            forgetBrowserPush(true, leaving),
          ]);

          try {
            // 3. Tell backend to revoke session cookies
            await authApi.logout();
          } catch (error) {
            console.error('Failed to logout from backend', error);
          }

          // 4. Clear Service Worker API cache to prevent cross-account data bleed
          await clearApiCache();
        } finally {
          // 5. Start the app again, signed out, even if a step above failed.
          leaveSignedOut(notice, returnTo);
        }
      },
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(sharedSessionStorage),
      partialize: (state) => ({
        profile: state.profile,
        isAuthenticated: state.isAuthenticated,
        isCreatorModeActive: state.isCreatorModeActive,
      }),
    },
  ),
);

if (typeof window !== 'undefined') {
  followOtherTabs(STORAGE_KEY);
  reloadKeptPageOfAnother(STORAGE_KEY, useAuthStore.getState, (state) =>
    state.isAuthenticated ? `signed in as ${state.profile?.id}` : null,
  );
  // A session that ran out: signed out, then to sign in and back to the
  // page it ran out on, which the event names.
  window.addEventListener('auth:unauthorized', (event) => {
    const returnTo = (event as CustomEvent<{ returnTo?: string } | null>).detail
      ?.returnTo;
    void useAuthStore.getState().logout(undefined, returnTo);
  });
}
