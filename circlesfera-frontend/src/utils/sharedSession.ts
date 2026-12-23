import { create } from 'zustand';
import type { StateStorage } from 'zustand/middleware';

/**
 * The tabs of a browser share one session, and what is remembered of it. When
 * it becomes someone else's in one tab (the Profile was switched, the person
 * signed out), the others still show the one before, while what is done in
 * them is done as the new one. This tells a tab that it was left behind, and
 * keeps it from writing its old Profile over the new one.
 */

interface Remembered {
  isAuthenticated?: boolean;
  profile?: { id?: string; username?: string } | null;
}

/** Signed in, with the Profile still on its way. */
const SOMEONE = 'someone';

const whose = ({ isAuthenticated, profile }: Remembered): string | null =>
  isAuthenticated ? (profile?.id ?? SOMEONE) : null;

function read(text: string | null): Remembered {
  try {
    return JSON.parse(text ?? '').state ?? {};
  } catch {
    return {};
  }
}

/** Whose session this tab holds, as it last read or wrote it. */
let mine: string | null = null;

/** Whose the session is now, when it is no longer this tab's. */
export const useTabLeftBehind = create<{
  now: { username: string | null } | null;
}>(() => ({ now: null }));

function look(remembered: Remembered) {
  const theirs = whose(remembered);
  if (mine === null || mine === SOMEONE || theirs === SOMEONE) return;
  useTabLeftBehind.setState({
    now:
      theirs === mine
        ? null
        : { username: remembered.profile?.username ?? null },
  });
}

/** The browser's storage for the session, shared with the other tabs. */
export function sharedSessionStorage(): StateStorage {
  const local = window.localStorage;
  return {
    getItem: (key) => {
      const text = local.getItem(key);
      mine = whose(read(text));
      return text;
    },
    setItem: (key, text) => {
      const writes = whose(read(text));
      const remembered = read(local.getItem(key));
      // Nothing new about whose it is, while another tab says otherwise.
      if (mine !== null && writes === mine && whose(remembered) !== mine) {
        look(remembered);
        return;
      }
      local.setItem(key, text);
      mine = writes;
      useTabLeftBehind.setState({ now: null });
    },
    removeItem: (key) => local.removeItem(key),
  };
}

/** Follows what the other tabs write. Returns the function that stops it. */
export function followOtherTabs(storageKey: string): () => void {
  const onStorage = (event: StorageEvent) => {
    // With no key, everything was cleared.
    if (event.key !== null && event.key !== storageKey) return;
    look(read(window.localStorage.getItem(storageKey)));
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
