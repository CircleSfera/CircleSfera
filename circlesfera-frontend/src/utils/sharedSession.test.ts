import { beforeEach, describe, expect, it } from 'vitest';
import {
  followOtherTabs,
  sharedSessionStorage,
  useTabLeftBehind,
} from './sharedSession';

const KEY = 'session';
const session = (id: string | null, username = id) =>
  JSON.stringify({
    state: {
      isAuthenticated: id !== null,
      profile: id && id !== 'waiting' ? { id, username } : null,
    },
  });
/** What another tab does: writes, and the browser tells this one. */
const otherTab = (text: string) => {
  localStorage.setItem(KEY, text);
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
};
const now = () => useTabLeftBehind.getState().now;

describe('a session shared by several tabs', () => {
  let storage: ReturnType<typeof sharedSessionStorage>;

  beforeEach(() => {
    localStorage.setItem(KEY, session('p1'));
    useTabLeftBehind.setState({ now: null });
    storage = sharedSessionStorage();
    storage.getItem(KEY);
    return followOtherTabs(KEY);
  });

  it('is left behind when another tab switches, and no more once it switches back', () => {
    // On the way to the other Profile, its name is not known yet.
    otherTab(session('waiting'));
    expect(now()).toEqual({ signedIn: true, username: null, before: 'p1' });
    otherTab(session('p2', 'dos'));
    expect(now()).toEqual({ signedIn: true, username: 'dos', before: 'p1' });
    otherTab(session('p1'));
    expect(now()).toBeNull();
  });

  it('is left behind when another tab signs out, or everything is cleared', () => {
    const signedOut = { signedIn: false, username: null, before: 'p1' };
    otherTab(session(null));
    expect(now()).toEqual(signedOut);

    otherTab(session('p1'));
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(now()).toEqual(signedOut);
  });

  it('does not write its Profile over the one of another tab, told of it or not', () => {
    localStorage.setItem(KEY, session('p2', 'dos'));
    storage.setItem(KEY, session('p1', 'renamed'));
    expect(localStorage.getItem(KEY)).toBe(session('p2', 'dos'));
    expect(now()).toMatchObject({ username: 'dos' });
  });

  it('writes what is new of its own Profile, and a session that changes in it', () => {
    storage.setItem(KEY, session('p1', 'renamed'));
    expect(localStorage.getItem(KEY)).toBe(session('p1', 'renamed'));
    for (const next of ['waiting', 'p2', null, 'p3']) {
      storage.setItem(KEY, session(next));
      expect(localStorage.getItem(KEY)).toBe(session(next));
    }
    expect(now()).toBeNull();
  });

  it('stays left behind whatever it learns, as its screens are of the one before', () => {
    otherTab(session('p4'));
    storage.setItem(KEY, session('p4', 'learnt'));
    expect(localStorage.getItem(KEY)).toBe(session('p4'));
    expect(now()).toMatchObject({ username: 'p4', before: 'p1' });

    // Signing out is of all the tabs.
    storage.setItem(KEY, session(null));
    expect(localStorage.getItem(KEY)).toBe(session(null));
    expect(now()).not.toBeNull();
  });

  it('pays no attention to other things remembered, nor with nobody signed in', () => {
    localStorage.setItem(KEY, session('p2'));
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    expect(now()).toBeNull();

    localStorage.setItem(KEY, session(null));
    storage.getItem(KEY);
    otherTab(session('p2'));
    expect(now()).toBeNull();
  });
});
