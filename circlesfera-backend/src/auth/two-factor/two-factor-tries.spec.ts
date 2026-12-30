import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../../common/testing/fake-redis.js';
import {
  TRIES_ANSWER_LIMIT_MS,
  TwoFactorTries,
  WRONG_CODES_PER_WINDOW,
  WRONG_CODES_WINDOW_SECONDS,
} from './two-factor-tries.js';

// The codes of the second step one sign-in may give: an atomic counter in
// Redis, which a right code clears.
describe('TwoFactorTries', () => {
  let redis: FakeRedis;
  let tries: TwoFactorTries;
  let warned: ReturnType<typeof vi.spyOn>;
  const check = vi.fn();
  const refused = new Error('not that code');
  const spent = { status: 429, errorCode: 'TWO_FACTOR_TRIES_SPENT' };

  const wrong = (signInId = 'sign-in-a') => {
    check.mockRejectedValueOnce(refused);
    return tries.run(signInId, check).catch((error: unknown) => error);
  };
  const right = (signInId = 'sign-in-a') => {
    check.mockResolvedValueOnce('taken');
    return tries.run(signInId, check);
  };
  const spend = async (times: number) => {
    for (let i = 0; i < times; i++) expect(await wrong()).toBe(refused);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    check.mockReset();
    redis = new FakeRedis();
    tries = new TwoFactorTries(redis as never);
    warned = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('checks no code after the wrong ones allowed, and says there were too many', async () => {
    await spend(WRONG_CODES_PER_WINDOW);
    check.mockClear();

    await expect(right()).rejects.toMatchObject(spent);
    expect(check).not.toHaveBeenCalled();
  });

  it('checks them again when the window that began with the first wrong one ends', async () => {
    await spend(WRONG_CODES_PER_WINDOW);
    vi.advanceTimersByTime(WRONG_CODES_WINDOW_SECONDS * 1000 - 1);
    // Refused ones do not make it last longer.
    await expect(right()).rejects.toMatchObject(spent);

    vi.advanceTimersByTime(1);
    check.mockReset();
    await expect(right()).resolves.toBe('taken');
  });

  it('counts each sign-in apart, and starts again after a right one', async () => {
    await spend(WRONG_CODES_PER_WINDOW - 1);
    await expect(right('sign-in-b')).resolves.toBe('taken');
    await expect(right()).resolves.toBe('taken');

    expect(redis.keys()).toEqual([]);
    await spend(WRONG_CODES_PER_WINDOW);
  });

  it('checks no more than those allowed of the ones sent together', async () => {
    check.mockRejectedValue(refused);

    const answers = await Promise.all(
      Array.from({ length: WRONG_CODES_PER_WINDOW + 5 }, () =>
        tries.run('sign-in-a', check).catch((error: unknown) => error),
      ),
    );

    expect(check).toHaveBeenCalledTimes(WRONG_CODES_PER_WINDOW);
    expect(
      answers.filter(
        (answer) =>
          (answer as { errorCode?: string }).errorCode === spent.errorCode,
      ),
    ).toHaveLength(5);
  });

  it('checks codes all the same while Redis is down, and logs no message of it', async () => {
    redis.failing = true;

    await expect(right()).resolves.toBe('taken');
    expect(await wrong()).toBe(refused);

    expect(warned.mock.calls).toEqual([
      ['Second step codes of sign-in sign-in-a not counted: Error'],
      ['Second step codes of sign-in sign-in-a not cleared: Error'],
      ['Second step codes of sign-in sign-in-a not counted: Error'],
    ]);
  });

  it.each([
    ['an error in the transaction', [[new Error('READONLY'), null]]],
    ['an aborted transaction', null],
  ])('checks codes all the same with %s', async (_, answer) => {
    vi.spyOn(redis, 'multi').mockReturnValue({
      incr: () => ({ expire: () => ({ exec: async () => answer }) }),
    } as never);
    vi.spyOn(redis, 'del').mockRejectedValue('down');

    await expect(right()).resolves.toBe('taken');
    expect(warned).toHaveBeenLastCalledWith(
      'Second step codes of sign-in sign-in-a not cleared: unknown error',
    );
  });

  it('checks the code once, and gives its answer, while Redis does not answer', async () => {
    const never = new Promise<never>(() => undefined);
    vi.spyOn(redis, 'multi').mockReturnValue({
      incr: () => ({ expire: () => ({ exec: () => never }) }),
    } as never);
    vi.spyOn(redis, 'del').mockReturnValue(never);

    const answer = right();
    await vi.advanceTimersByTimeAsync(TRIES_ANSWER_LIMIT_MS);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(TRIES_ANSWER_LIMIT_MS);

    await expect(answer).resolves.toBe('taken');
    expect(check).toHaveBeenCalledTimes(1);
  });
});
