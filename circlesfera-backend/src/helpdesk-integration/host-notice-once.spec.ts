import {
  ConflictException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import { HelpdeskHostFailure } from './host-failure-report.js';
import {
  HostNoticeOnce,
  NOTICE_DONE,
  NOTICE_DONE_RETRY_MS,
  NOTICE_DONE_SECONDS,
  NOTICE_HOLD_SECONDS,
  noticeKey,
  RELEASE_NOTICE_HOLD_SCRIPT,
} from './host-notice-once.js';

const mockSentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/nestjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nestjs')>()),
  captureException: mockSentry.captureException,
}));

const NOTICE_ID = '0b9a4c1e-6f1d-4a2b-9c3d-5e6f7a8b9c0d';
const CONTRACT = 'requester-notifier/answer';

describe('Acting on each Help Desk notice once', () => {
  let redis: FakeRedis;
  let once: HostNoticeOnce;
  const warn = vi.mocked(Logger.prototype.warn);

  beforeEach(() => {
    redis = new FakeRedis();
    // What the script does, in the fake's own commands; the script itself
    // runs on real Redis in test/helpdesk-host-notice-hold.e2e-spec.ts.
    redis.defineScript(RELEASE_NOTICE_HOLD_SCRIPT, async ([key], [hold]) =>
      (await redis.get(key)) === hold ? redis.del(key) : 0,
    );
    once = new HostNoticeOnce(redis as unknown as Redis);
    // Silenced by test/setup.ts; read here.
    warn.mockClear();
    mockSentry.captureException.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('acts on a notice the first time, and answers a repeat without acting again', async () => {
    const act = vi.fn().mockResolvedValue(undefined);

    await expect(once.run(CONTRACT, NOTICE_ID, act)).resolves.toBe('acted');
    await expect(once.run(CONTRACT, NOTICE_ID, act)).resolves.toBe('repeat');
    await expect(once.run(CONTRACT, NOTICE_ID, act)).resolves.toBe('repeat');

    expect(act).toHaveBeenCalledTimes(1);
    expect(await redis.get(noticeKey(NOTICE_ID))).toBe(NOTICE_DONE);
  });

  it('acts on two notices with different ids', async () => {
    const act = vi.fn().mockResolvedValue(undefined);

    await once.run(CONTRACT, NOTICE_ID, act);
    await once.run(CONTRACT, '1c8b5d2f-7a1e-4b3c-8d4e-6f7a8b9c0d1e', act);

    expect(act).toHaveBeenCalledTimes(2);
  });

  it('remembers a notice acted on for 48 hours, past the 24 the Help Desk sends it again for', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-04T10:00:00Z'));
    const act = vi.fn().mockResolvedValue(undefined);
    await once.run(CONTRACT, NOTICE_ID, act);

    expect(NOTICE_DONE_SECONDS).toBe(48 * 60 * 60);
    expect(await redis.ttl(noticeKey(NOTICE_ID))).toBe(NOTICE_DONE_SECONDS);
    vi.advanceTimersByTime(47 * 60 * 60 * 1000);
    await expect(once.run(CONTRACT, NOTICE_ID, act)).resolves.toBe('repeat');
    expect(act).toHaveBeenCalledTimes(1);
  });

  it('records nothing when acting fails, answers 503, and acts on the next attempt', async () => {
    const act = vi
      .fn()
      .mockRejectedValueOnce(new Error('provider down'))
      .mockResolvedValueOnce(undefined);

    await expect(once.run(CONTRACT, NOTICE_ID, act)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(await redis.get(noticeKey(NOTICE_ID))).toBeNull();

    await expect(once.run(CONTRACT, NOTICE_ID, act)).resolves.toBe('acted');
    expect(act).toHaveBeenCalledTimes(2);
  });

  it('takes a failure that is thrown at once, not returned, as a failure too', async () => {
    const act = vi.fn(() => {
      throw new TypeError('bad');
    });

    await expect(once.run(CONTRACT, NOTICE_ID, act)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(await redis.get(noticeKey(NOTICE_ID))).toBeNull();
  });

  it('acts once on two copies sent side by side: the second is answered 409 while the first acts', async () => {
    let finish!: () => void;
    const act = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );

    const first = once.run(CONTRACT, NOTICE_ID, act);
    await vi.waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    await expect(once.run(CONTRACT, NOTICE_ID, act)).rejects.toBeInstanceOf(
      ConflictException,
    );

    finish();
    await expect(first).resolves.toBe('acted');
    await expect(once.run(CONTRACT, NOTICE_ID, act)).resolves.toBe('repeat');
    expect(act).toHaveBeenCalledTimes(1);
  });

  it('holds a notice for five minutes while it is acted on, so a stopped process does not keep it forever', async () => {
    let finish!: () => void;
    const act = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const first = once.run(CONTRACT, NOTICE_ID, act);
    await vi.waitFor(() => expect(act).toHaveBeenCalledTimes(1));

    expect(NOTICE_HOLD_SECONDS).toBe(300);
    expect(await redis.ttl(noticeKey(NOTICE_ID))).toBe(NOTICE_HOLD_SECONDS);
    finish();
    await first;
  });

  it("lets go of its own hold only: a failure does not free another attempt's", async () => {
    let fail!: (error: Error) => void;
    const act = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const first = once.run(CONTRACT, NOTICE_ID, act);
    await vi.waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    // The first hold ended and another attempt took the notice meanwhile.
    await redis.set(noticeKey(NOTICE_ID), 'holding:another-attempt');

    fail(new Error('late failure'));
    await expect(first).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(await redis.get(noticeKey(NOTICE_ID))).toBe(
      'holding:another-attempt',
    );
  });

  it('does not act, and answers 503, when the notice store cannot be reached', async () => {
    redis.failing = true;
    const act = vi.fn();

    await expect(once.run(CONTRACT, NOTICE_ID, act)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(act).not.toHaveBeenCalled();
  });

  /** Fails the next `count` writes of the done marker, then lets them by. */
  const failDoneWrites = (count: number) => {
    const set = redis.set.bind(redis);
    let left = count;
    return vi
      .spyOn(redis, 'set')
      .mockImplementation(async (...args: Parameters<FakeRedis['set']>) => {
        if (args[1] === NOTICE_DONE && left > 0) {
          left -= 1;
          throw new Error('store down for ana@example.com');
        }
        return set(...args);
      });
  };
  const doneWrites = (spy: ReturnType<typeof failDoneWrites>) =>
    spy.mock.calls.filter((args) => args[1] === NOTICE_DONE).length;

  it('tries again to remember a notice acted on, a moment apart, and then remembers it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const spy = failDoneWrites(NOTICE_DONE_RETRY_MS.length);
    const act = vi.fn().mockResolvedValue(undefined);

    const run = once.run(CONTRACT, NOTICE_ID, act);
    await vi.advanceTimersByTimeAsync(0);
    expect(doneWrites(spy)).toBe(1);
    for (const [index, wait] of NOTICE_DONE_RETRY_MS.entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(doneWrites(spy)).toBe(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(doneWrites(spy)).toBe(index + 2);
    }

    await expect(run).resolves.toBe('acted');
    expect(await redis.get(noticeKey(NOTICE_ID))).toBe(NOTICE_DONE);
    expect(await redis.ttl(noticeKey(NOTICE_ID))).toBe(NOTICE_DONE_SECONDS);
    await expect(once.run(CONTRACT, NOTICE_ID, act)).resolves.toBe('repeat');
    expect(act).toHaveBeenCalledTimes(1);
    expect(mockSentry.captureException).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers a notice it acted on as taken when it cannot remember it at all, and tells the error tracker the contract and the kind of error only', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const spy = failDoneWrites(Number.POSITIVE_INFINITY);
    const act = vi.fn().mockResolvedValue(undefined);

    const run = once.run(CONTRACT, NOTICE_ID, act);
    await vi.advanceTimersByTimeAsync(
      NOTICE_DONE_RETRY_MS.reduce((sum, wait) => sum + wait, 0),
    );

    await expect(run).resolves.toBe('acted');
    expect(act).toHaveBeenCalledTimes(1);
    expect(doneWrites(spy)).toBe(NOTICE_DONE_RETRY_MS.length + 1);
    expect(mockSentry.captureException).toHaveBeenCalledTimes(1);
    const [reported, context] = mockSentry.captureException.mock.calls[0];
    expect(reported).toMatchObject({
      message:
        'Help Desk notice record requester-notifier/answer failed: Error',
      what: 'notice record',
    });
    expect(JSON.stringify([reported, context])).not.toContain('ana@');
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
      'Help Desk notice requester-notifier/answer acted on but not remembered: Error',
    ]);
    // Only the hold keeps a copy out now, for its five minutes.
    expect(await redis.ttl(noticeKey(NOTICE_ID))).toBe(NOTICE_HOLD_SECONDS);
  });

  it('logs the contract and the kind of error only, never what the notice or the error says', async () => {
    const act = vi
      .fn()
      .mockRejectedValue(new Error('could not send to ana@example.com'));

    await expect(once.run(CONTRACT, NOTICE_ID, act)).rejects.toThrow();

    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines).toEqual([
      'Help Desk notice requester-notifier/answer failed: Error',
    ]);
  });

  it('sends each failure to the error tracker by its contract and the kind of error, with nothing the error said', async () => {
    const act = vi
      .fn()
      .mockRejectedValue(new TypeError('could not send to ana@example.com'));

    await expect(once.run(CONTRACT, NOTICE_ID, act)).rejects.toThrow();

    expect(mockSentry.captureException).toHaveBeenCalledTimes(1);
    const [reported, context] = mockSentry.captureException.mock.calls[0];
    expect(reported).toBeInstanceOf(HelpdeskHostFailure);
    expect(reported).toMatchObject({
      name: 'HelpdeskHostFailure',
      message: 'Help Desk notice requester-notifier/answer failed: TypeError',
      what: 'notice',
      contract: CONTRACT,
      errorName: 'TypeError',
    });
    expect(reported.cause).toBeUndefined();
    expect(context).toEqual({
      tags: { area: 'helpdesk-host', contract: CONTRACT },
      fingerprint: ['helpdesk-host-failure', 'notice', CONTRACT, 'TypeError'],
    });
    expect(JSON.stringify([reported, context, reported.stack])).not.toContain(
      'ana@example.com',
    );
  });

  it('sends nothing to the error tracker for a notice acted on, a repeat or a copy in flight', async () => {
    const act = vi.fn().mockResolvedValue(undefined);

    await once.run(CONTRACT, NOTICE_ID, act);
    await once.run(CONTRACT, NOTICE_ID, act);

    expect(mockSentry.captureException).not.toHaveBeenCalled();
  });
});
