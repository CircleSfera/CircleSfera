import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renewSession } from './api';
import {
  forgetSessionRenewals,
  markSessionRenewed,
  renewalStorageKey,
} from './sessionFreshness';
import {
  keepSessionFresh,
  RETRY_AFTER_FAILURE_MS,
  RETRY_LOST_ANSWER_MS,
} from './sessionKeepAlive';

vi.mock('./api', () => ({ renewSession: vi.fn() }));

const MINUTE = 60_000;
const PATH = '/auth/refresh' as const;

let visibility: DocumentVisibilityState = 'visible';
const setVisibility = (state: DocumentVisibilityState) => {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
};

// The renewal the requests share records itself, as the real one does.
const renewsFine = () =>
  vi.mocked(renewSession).mockImplementation(async (path) => {
    markSessionRenewed(path);
  });

const refusedWith = (status?: number) =>
  Object.assign(new Error('refused'), status ? { response: { status } } : {});

describe('keepSessionFresh', () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    vi.mocked(renewSession).mockReset();
    forgetSessionRenewals();
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    forgetSessionRenewals();
    vi.useRealTimers();
  });

  it('renews the session three minutes before its access cookie runs out, and again after', async () => {
    renewsFine();
    markSessionRenewed(PATH);

    stop = keepSessionFresh(PATH, vi.fn());
    await vi.advanceTimersByTimeAsync(12 * MINUTE - 1);
    expect(renewSession).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(renewSession).toHaveBeenCalledWith(PATH, {
      onlyIf: expect.any(Function),
    });

    await vi.advanceTimersByTimeAsync(12 * MINUTE);
    expect(renewSession).toHaveBeenCalledTimes(2);
  });

  it('renews at once when nothing says how old the session is', async () => {
    renewsFine();

    stop = keepSessionFresh(PATH, vi.fn());
    await vi.advanceTimersByTimeAsync(0);

    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it('renews nothing while the tab is hidden, and at once when it comes back after the cookie may have run out', async () => {
    renewsFine();
    markSessionRenewed(PATH);
    stop = keepSessionFresh(PATH, vi.fn());

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(40 * MINUTE);
    expect(renewSession).not.toHaveBeenCalled();

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it('does not renew when the tab comes back while the cookie is still valid', async () => {
    renewsFine();
    markSessionRenewed(PATH);
    stop = keepSessionFresh(PATH, vi.fn());

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    setVisibility('visible');
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);

    expect(renewSession).not.toHaveBeenCalled();
  });

  it.each(['focus', 'online'])(
    'renews at once on %s when the renewal is due',
    async (event) => {
      renewsFine();
      // The timer did not run (a sleeping device): the renewal is overdue.
      markSessionRenewed(PATH, Date.now() - 20 * MINUTE);
      vi.mocked(renewSession).mockRejectedValueOnce(refusedWith());
      stop = keepSessionFresh(PATH, vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      expect(renewSession).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(0);

      expect(renewSession).toHaveBeenCalledTimes(2);
    },
  );

  it('waits for the renewal another tab made', async () => {
    renewsFine();
    markSessionRenewed(PATH);
    stop = keepSessionFresh(PATH, vi.fn());

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    // Another tab renewed it: the time it recorded is shared.
    window.localStorage.setItem(renewalStorageKey(PATH), String(Date.now()));
    window.dispatchEvent(
      new StorageEvent('storage', { key: renewalStorageKey(PATH) }),
    );
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    expect(renewSession).not.toHaveBeenCalled();
  });

  it('stops when another tab signs out and removes the record', async () => {
    renewsFine();
    stop = keepSessionFresh(PATH, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    // Only the shared record goes: this tab still remembers its renewal.
    await vi.advanceTimersByTimeAsync(MINUTE);
    window.localStorage.removeItem(renewalStorageKey(PATH));
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: renewalStorageKey(PATH),
        newValue: null,
      }),
    );
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    window.dispatchEvent(new Event('focus'));
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(20 * MINUTE);

    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it('renews nothing that became unwanted while it waited for its turn', async () => {
    let check: (() => boolean) | undefined;
    vi.mocked(renewSession).mockImplementation(async (_path, options) => {
      check = options?.onlyIf;
    });
    stop = keepSessionFresh(PATH, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(check?.()).toBe(true);

    setVisibility('hidden');
    expect(check?.()).toBe(false);
    setVisibility('visible');
    markSessionRenewed(PATH);
    expect(check?.()).toBe(false);
    forgetSessionRenewals();
    stop();
    expect(check?.()).toBe(false);
  });

  it('signs out once and stops when the server ends the session', async () => {
    vi.mocked(renewSession).mockRejectedValue(refusedWith(401));
    const onExpired = vi.fn();

    stop = keepSessionFresh(PATH, onExpired);
    await vi.advanceTimersByTimeAsync(0);
    expect(onExpired).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  // The server takes a replaced token again for 30 seconds.
  it.each([
    ['no answer', undefined],
    ['an answer of the proxy', 502],
  ])(
    'tries again soon after %s, as the session may have been renewed, then less often',
    async (_case, status) => {
      vi.mocked(renewSession).mockRejectedValue(refusedWith(status));
      stop = keepSessionFresh(PATH, vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(renewSession).toHaveBeenCalledTimes(
        1 + RETRY_LOST_ANSWER_MS.length,
      );

      await vi.advanceTimersByTimeAsync(RETRY_AFTER_FAILURE_MS - 10_000);
      expect(renewSession).toHaveBeenCalledTimes(3);
      // Renewed at last: the next one unanswered is tried soon again.
      renewsFine();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(renewSession).toHaveBeenCalledTimes(4);
      vi.mocked(renewSession).mockRejectedValue(refusedWith(status));
      await vi.advanceTimersByTimeAsync(12 * MINUTE - 10_000);
      expect(renewSession).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(5_000 + RETRY_LOST_ANSWER_MS[0]);
      expect(renewSession).toHaveBeenCalledTimes(6);
    },
  );

  it('tries soon again after each longer wait, and once the connection is back', async () => {
    vi.mocked(renewSession).mockRejectedValue(refusedWith());
    stop = keepSessionFresh(PATH, vi.fn());
    // At once, 5 and 15 seconds after, a minute later, and 5 seconds more.
    await vi.advanceTimersByTimeAsync(80_000);
    expect(renewSession).toHaveBeenCalledTimes(5);

    // The longer wait begins; the connection returns, and it fails again.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(renewSession).toHaveBeenCalledTimes(6);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(RETRY_LOST_ANSWER_MS[0]);
    expect(renewSession).toHaveBeenCalledTimes(8);
  });

  it('counts a renewal that hangs once, however often the person comes back', async () => {
    let fail = () => {};
    vi.mocked(renewSession).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(refusedWith());
        }),
    );
    stop = keepSessionFresh(PATH, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    for (const event of ['focus', 'online', 'focus']) {
      window.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(renewSession).toHaveBeenCalledTimes(1);

    renewsFine();
    fail();
    await vi.advanceTimersByTimeAsync(RETRY_LOST_ANSWER_MS[0]);
    expect(renewSession).toHaveBeenCalledTimes(2);
  });

  it('keeps the person signed in and tries again later when the server is asked too much', async () => {
    renewsFine();
    vi.mocked(renewSession).mockRejectedValueOnce(refusedWith(429));
    const onExpired = vi.fn();

    stop = keepSessionFresh(PATH, onExpired);
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER_FAILURE_MS - 1);
    expect(renewSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(renewSession).toHaveBeenCalledTimes(2);
    expect(onExpired).not.toHaveBeenCalled();
  });

  it('renews nothing once stopped (signed out)', async () => {
    renewsFine();
    markSessionRenewed(PATH);
    stop = keepSessionFresh(PATH, vi.fn());

    stop();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(60 * MINUTE);

    expect(renewSession).not.toHaveBeenCalled();
  });
});
