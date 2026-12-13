import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import {
  canonicalAddress,
  GUEST_ADMISSION_DEADLINE_MS,
  GUEST_TICKETS_PER_ADDRESS_PER_HOUR,
  GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR,
  HelpdeskGuestLimit,
} from './helpdesk-guest-limit.js';

const HOUR_MS = 60 * 60 * 1000;

// How many requests without an account the Help Desk takes: a few an hour
// per address, however it is written, and a ceiling per organization. The
// counters are atomic in Redis, and without Redis no request is taken.
describe('HelpdeskGuestLimit', () => {
  let redis: FakeRedis;
  let organization: string;
  let limit: HelpdeskGuestLimit;

  const outcome = (email: string) =>
    limit.admit(email).then(
      () => 'taken',
      (error: { status?: number }) => error.status,
    );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
    redis = new FakeRedis();
    organization = 'org-a';
    limit = new HelpdeskGuestLimit(redis as never, {
      current: () => organization,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes an address the one way it reaches the same inbox', () => {
    expect(canonicalAddress('  Victim+1@Gmail.com ')).toBe('victim@gmail.com');
    expect(canonicalAddress('v.ic.tim@gmail.com')).toBe('victim@gmail.com');
    expect(canonicalAddress('V.ictim+news@googlemail.com')).toBe(
      'victim@gmail.com',
    );
    // Dots are dropped only where the provider ignores them; a tag anywhere.
    expect(canonicalAddress('ana.lopez+x@example.com')).toBe(
      'ana.lopez@example.com',
    );
    expect(canonicalAddress('ana@example.com')).toBe('ana@example.com');
  });

  it('takes a few an hour from one inbox, however its address is written', async () => {
    const spellings = [
      'victim+1@gmail.com',
      'v.ictim@gmail.com',
      'VICTIM@googlemail.com',
      'victim+2@gmail.com',
    ];
    const outcomes = [];
    for (const email of spellings) outcomes.push(await outcome(email));

    expect(GUEST_TICKETS_PER_ADDRESS_PER_HOUR).toBe(3);
    expect(outcomes).toEqual(['taken', 'taken', 'taken', 429]);
    // Another inbox is not held back by this one.
    expect(await outcome('someone@gmail.com')).toBe('taken');
  });

  it('takes no more than the limit when many arrive at the same moment', async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 10 }, () => outcome('victim@gmail.com')),
    );

    expect(outcomes.filter((one) => one === 'taken')).toHaveLength(3);
    expect(outcomes.filter((one) => one === 429)).toHaveLength(7);
  });

  it('counts an hour from the first request, and later ones do not move it', async () => {
    await outcome('victim@gmail.com');
    vi.advanceTimersByTime(50 * 60 * 1000);
    await outcome('victim@gmail.com');
    await outcome('victim@gmail.com');
    expect(await outcome('victim@gmail.com')).toBe(429);

    // An hour after the first one the window is over.
    vi.advanceTimersByTime(11 * 60 * 1000);
    expect(await outcome('victim@gmail.com')).toBe('taken');
  });

  it('keeps neither the address nor a key for longer than the hour', async () => {
    await outcome('victim+1@gmail.com');

    const keys = redis.keys();
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).not.toContain('victim');
      expect(key).not.toContain('gmail');
    }
    vi.advanceTimersByTime(HOUR_MS + 1000);
    expect(redis.keys()).toEqual([]);
  });

  it('takes no more than a ceiling an hour for the organization, and the next organization has its own', async () => {
    expect(GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR).toBe(60);
    for (let i = 0; i < GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR; i++) {
      expect(await outcome(`person${i}@example.com`)).toBe('taken');
    }
    expect(await outcome('one-more@example.com')).toBe(429);

    organization = 'org-b';
    expect(await outcome('one-more@example.com')).toBe('taken');
  });

  it('does not let one address over its limit use up the ceiling of everyone', async () => {
    for (let i = 0; i < 100; i++) await outcome('victim@gmail.com');

    const orgKey = redis.keys().find((key) => key.endsWith(':org'));
    expect(await redis.get(orgKey as string)).toBe(
      String(GUEST_TICKETS_PER_ADDRESS_PER_HOUR),
    );
  });

  it('takes nothing while Redis cannot be reached: the form is never unlimited', async () => {
    redis.failing = true;

    expect(await outcome('victim@gmail.com')).toBe(503);
  });

  // Redis that does not answer: each transaction waits until the test lets
  // it finish.
  const hangingRedis = () => {
    const pending: Array<() => void> = [];
    const keys: string[] = [];
    const client = {
      multi: () => {
        const chain = {
          incr: (key: string) => {
            keys.push(key);
            return chain;
          },
          expire: () => chain,
          exec: () =>
            new Promise<[Error | null, unknown][]>((resolve) => {
              pending.push(() =>
                resolve([
                  [null, 1],
                  [null, 1],
                ]),
              );
            }),
        };
        return chain;
      },
    };
    return { client, pending, keys };
  };

  it('answers 503 when Redis does not answer within the deadline, and goes no further when it answers late', async () => {
    const slow = hangingRedis();
    limit = new HelpdeskGuestLimit(slow.client as never, {
      current: () => organization,
    });

    const result = outcome('victim@gmail.com');
    await vi.advanceTimersByTimeAsync(GUEST_ADMISSION_DEADLINE_MS);

    expect(await result).toBe(503);
    expect(slow.keys).toHaveLength(1);

    // The address counter answers after the deadline: the organization's is
    // never asked, and nothing waits on it any more.
    for (const finish of slow.pending) finish();
    await vi.advanceTimersByTimeAsync(10);
    expect(slow.keys).toHaveLength(1);
  });

  it('takes a request whose counters answer before the deadline', async () => {
    expect(GUEST_ADMISSION_DEADLINE_MS).toBe(2000);
    const slow = hangingRedis();
    limit = new HelpdeskGuestLimit(slow.client as never, {
      current: () => organization,
    });

    const result = outcome('victim@gmail.com');
    await vi.advanceTimersByTimeAsync(500);
    slow.pending.shift()?.();
    await vi.advanceTimersByTimeAsync(500);
    slow.pending.shift()?.();

    expect(await result).toBe('taken');
  });
});
