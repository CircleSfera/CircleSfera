import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeSession, isRenewing, renewSession } from './api';
import { forgetSessionRenewals, msUntilRenewalDue } from './sessionFreshness';

const PATH = '/auth/refresh';
const refused = (status: number) => ({ response: { status } });

describe('a renewal of the session that gets no answer', () => {
  let answers: { good: () => void; bad: (error: unknown) => void }[];
  let limits: (number | undefined)[];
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
    answers = [];
    limits = [];
    vi.spyOn(axios, 'post').mockImplementation((_url, _body, config) => {
      limits.push(config?.timeout);
      return new Promise((good, bad) =>
        answers.push({ good: () => good({}), bad }),
      );
    });
  });
  afterEach(async () => {
    for (const { bad } of answers) bad('over');
    await wait(60_000);
    vi.useRealTimers();
    vi.restoreAllMocks();
    forgetSessionRenewals();
  });

  it('is asked for again in time, and both are given up on after a minute', async () => {
    void renewSession(PATH).catch(() => {});
    await wait(9_999);
    expect(answers).toHaveLength(1);
    await wait(1);
    expect(answers).toHaveLength(2);
    await wait(30_000);
    expect(answers).toHaveLength(2);
    // Each ends a minute after the first was sent.
    expect(limits).toEqual([60_000, 50_000]);
  });

  it('is good with the answer of the second one on a dead connection', async () => {
    const renewal = outcome(renewSession(PATH));
    await wait(10_000);
    answers[0].bad('network');
    await wait(0);
    expect(renewal.is).toBe('waiting');
    answers[1].good();
    await wait(0);
    expect(renewal.is).toBe('done');
    expect(msUntilRenewalDue(PATH)).toBeGreaterThan(0);
  });

  it('is good with the first answer on a slow one', async () => {
    const renewal = outcome(renewSession(PATH));
    await wait(25_000);
    answers[0].good();
    await wait(0);
    expect(renewal.is).toBe('done');
  });

  it('uses the token for nothing else until the late one has ended', async () => {
    const first = outcome(renewSession(PATH));
    await wait(10_000);
    answers[1].good();
    await wait(0);
    expect(first.is).toBe('done');
    expect(isRenewing(PATH)).toBe(false);

    const send = vi.fn().mockResolvedValue('switched');
    const change = outcome(changeSession(PATH, send));
    await wait(5_000);
    expect(send).not.toHaveBeenCalled();
    answers[0].good();
    await wait(0);
    expect(send).toHaveBeenCalledOnce();
    expect(change.is).toBe('done');
  });

  it('holds its turn among the tabs until the late one has ended', async () => {
    let turn: unknown = 'waiting';
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (_name: string, run: () => Promise<unknown>) => {
          await run();
          turn = 'over';
        },
      },
    });
    const renewal = outcome(renewSession(PATH));
    Reflect.deleteProperty(navigator, 'locks');
    await wait(10_000);
    answers[0].good();
    await wait(0);
    expect(renewal.is).toBe('done');
    expect(turn).toBe('waiting');
    answers[1].bad('network');
    await wait(0);
    expect(turn).toBe('over');
  });

  it('says at once that the session is over, and what failed when both did', async () => {
    const over = outcome(renewSession(PATH));
    await wait(10_000);
    answers[1].bad(refused(401));
    await wait(0);
    expect(over.is).toEqual(refused(401));

    const failed = outcome(renewSession(PATH));
    await wait(10_000);
    answers[2].bad(refused(504));
    await wait(0);
    expect(failed.is).toBe('waiting');
    answers[3].bad('network');
    await wait(0);
    expect(failed.is).toBe('network');
  });

  it('is not asked for again once it failed or was answered', async () => {
    const failed = outcome(renewSession(PATH));
    answers[0].bad('network');
    await wait(20_000);
    expect(failed.is).toBe('network');
    void renewSession(PATH);
    await wait(0);
    answers[1].good();
    await wait(20_000);
    expect(answers).toHaveLength(2);
  });

  it('is sent only once for staff, whose tokens are good once', async () => {
    void renewSession('/admin-auth/refresh').catch(() => {});
    await wait(59_000);
    expect(answers).toHaveLength(1);
    expect(limits).toEqual([60_000]);
  });
});
