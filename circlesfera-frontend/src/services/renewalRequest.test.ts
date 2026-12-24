import { CapacitorHttp } from '@capacitor/core';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApiError } from '../utils/apiUtils';
import { changeSession, renewSession } from './api';
import {
  forgetSessionRenewals,
  isSessionOver,
  msUntilRenewalDue,
  unansweredRenewal,
} from './sessionFreshness';

const device = vi.hoisted(() => ({ native: false, is: 'android' }));
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => device.native,
    getPlatform: () => device.is,
  },
  CapacitorHttp: { request: vi.fn() },
}));

const PATH = '/auth/refresh';
const STAFF = '/admin-auth/refresh';
const refused = (status: number) => ({ response: { status } });

describe('a renewal of the session that gets no answer', () => {
  let sent: {
    id: unknown;
    signal: AbortSignal;
    good: () => void;
    bad: (error: unknown) => void;
  }[];
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  // How a promise ended, or that it has not.
  const outcome = (work: Promise<unknown>) => {
    const seen: { is: unknown } = { is: 'waiting' };
    work.then(
      () => {
        seen.is = 'done';
      },
      (error) => {
        seen.is = error;
      },
    );
    return seen;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    forgetSessionRenewals();
    sent = [];
    // Never ends by itself, not even when it is told to.
    vi.spyOn(axios, 'post').mockImplementation(
      (_url, _body, config) =>
        new Promise((good, bad) =>
          sent.push({
            id: config?.headers?.['x-renewal-id'],
            signal: config?.signal as AbortSignal,
            good: () => good({}),
            bad,
          }),
        ),
    );
  });
  afterEach(async () => {
    // None is left on its way for the next test.
    for (const { bad } of sent) bad('over');
    await wait(60_000);
    device.native = false;
    vi.useRealTimers();
    vi.restoreAllMocks();
    forgetSessionRenewals();
  });

  it('is given up on in time, which does not say that the session is over', async () => {
    const renewal = outcome(renewSession(PATH));
    await wait(29_999);
    expect(renewal.is).toBe('waiting');
    await wait(1);
    expect(renewal.is).toMatchObject({ code: 'ETIMEDOUT' });
    expect(isSessionOver(renewal.is)).toBe(false);
    expect(sent[0].signal.aborted).toBe(true);
    expect(msUntilRenewalDue(PATH)).toBe(0);
  });

  it('is repeated with the same id until there is an answer', async () => {
    void renewSession(PATH).catch(() => {});
    await wait(30_000);
    void renewSession(PATH).catch(() => {});
    sent[1].bad('network');
    await wait(0);
    void renewSession(PATH).catch(() => {});
    sent[2].bad(refused(504));
    await wait(0);
    const renewal = outcome(renewSession(PATH));
    sent[3].good();
    await wait(0);

    expect(renewal.is).toBe('done');
    expect(sent[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(sent.map(({ id }) => id)).size).toBe(1);
    expect(unansweredRenewal(PATH)).toBeNull();

    void renewSession(PATH).catch(() => {});
    expect(sent[4].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[4].id).not.toBe(sent[0].id);
  });

  it('keeps its id with a storage that is full', async () => {
    const full = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
    void renewSession(PATH).catch(() => {});
    await wait(30_000);
    expect(unansweredRenewal(PATH)).toBe(sent[0].id);
    void renewSession(PATH).catch(() => {});
    expect(sent[1].id).toBe(sent[0].id);
    full.mockRestore();
  });

  it('is a new one after the session was over', async () => {
    const over = outcome(renewSession(PATH));
    sent[0].bad(refused(401));
    await wait(0);
    expect(over.is).toEqual(refused(401));
    expect(unansweredRenewal(PATH)).toBeNull();
  });

  // The session may have gone on in the hands of someone else: only a new id
  // lets the server find it out.
  it('does not end the session, and is a new one, when it went on without it', async () => {
    const late = outcome(renewSession(PATH));
    sent[0].bad(refused(409));
    await wait(0);
    expect(isSessionOver(late.is)).toBe(false);
    void renewSession(PATH).catch(() => {});
    expect(sent[1].id).not.toBe(sent[0].id);
  });

  it('keeps its id when something before the server refused it', async () => {
    void renewSession(PATH).catch(() => {});
    sent[0].bad(refused(403));
    await wait(0);
    expect(unansweredRenewal(PATH)).toBe(sent[0].id);
  });

  // Android may try two addresses before it waits for the answer.
  it.each([
    ['android', 10_000],
    ['ios', 30_000],
  ])('is ended by the device in the apps: %s', async (is, limit) => {
    device.native = true;
    device.is = is;
    const request = vi.mocked(CapacitorHttp.request);
    const answer = (status: number) =>
      request.mockResolvedValueOnce({ status, data: {}, headers: {}, url: '' });

    answer(200);
    await expect(renewSession(PATH)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith({
      method: 'POST',
      url: expect.stringMatching(/\/auth\/refresh$/),
      headers: {
        'Content-Type': 'application/json',
        'x-renewal-id': expect.any(String),
      },
      data: {},
      connectTimeout: limit,
      readTimeout: limit,
    });
    expect(sent).toHaveLength(0);

    answer(401);
    const over = await renewSession(PATH).catch((error) => error);
    expect(isSessionOver(over)).toBe(true);
    answer(502);
    const down = await renewSession(PATH).catch((error) => error);
    expect(isSessionOver(down)).toBe(false);
    expect(unansweredRenewal(PATH)).not.toBeNull();

    request.mockRejectedValueOnce(new Error('Unable to resolve host'));
    const offline = await renewSession(PATH).catch((error) => error);
    expect(() => handleApiError(offline)).toThrow(
      expect.objectContaining({ isNetworkError: true }),
    );
  });

  it('is done before the session changes Profile', async () => {
    void renewSession(PATH).catch(() => {});
    await wait(30_000);

    const send = vi.fn().mockResolvedValue('switched');
    const change = outcome(changeSession(PATH, send));
    await wait(0);
    expect(send).not.toHaveBeenCalled();
    expect(sent[1].id).toBe(sent[0].id);
    sent[1].good();
    await wait(0);
    expect(send).toHaveBeenCalledOnce();
    expect(change.is).toBe('done');
  });

  it('leaves the Profile as it is while there is still no answer', async () => {
    void renewSession(PATH).catch(() => {});
    await wait(30_000);

    const send = vi.fn();
    const change = outcome(changeSession(PATH, send));
    await wait(30_000);
    expect(change.is).toMatchObject({ code: 'ETIMEDOUT' });
    expect(send).not.toHaveBeenCalled();
  });

  it('is waited for longer and has no id for staff, whose tokens are good once', async () => {
    const renewal = outcome(renewSession(STAFF));
    await wait(59_999);
    expect(renewal.is).toBe('waiting');
    await wait(1);
    expect(renewal.is).toMatchObject({ code: 'ETIMEDOUT' });
    expect(sent[0].id).toBeUndefined();
    expect(unansweredRenewal(STAFF)).toBeNull();
  });
});
