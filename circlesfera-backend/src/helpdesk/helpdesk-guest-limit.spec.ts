import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import {
  CLAIM_CEILING_MARK_SCRIPT,
  canonicalAddress,
  GUEST_ADMISSION_DEADLINE_MS,
  GUEST_TICKETS_PER_ADDRESS_PER_HOUR,
  GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR,
  HelpdeskGuestLimit,
  RELEASE_CEILING_MARK_SCRIPT,
} from './helpdesk-guest-limit.js';

const HOUR_MS = 60 * 60 * 1000;
const MARK = 'helpdesk:guest:org-a:org:ceiling-told';

// What the two Lua scripts do, in the fake's own commands. The scripts
// themselves run against real Redis in helpdesk-guest-ceiling.e2e-spec.
function defineCeilingScripts(redis: FakeRedis): void {
  redis.defineScript(
    CLAIM_CEILING_MARK_SCRIPT,
    async ([counter, mark], [token]) => {
      const left = await redis.pttl(counter);
      if (left <= 0) return 0;
      return (await redis.set(mark, token, 'NX', 'PX', left)) === 'OK' ? 1 : 0;
    },
  );
  redis.defineScript(RELEASE_CEILING_MARK_SCRIPT, async ([mark], [token]) =>
    (await redis.get(mark)) === token ? redis.del(mark) : 0,
  );
}

// How many requests without an account the Help Desk takes: a few an hour
// per address, however it is written, and a ceiling per organization. The
// counters are atomic in Redis, and without Redis no request is taken.
describe('HelpdeskGuestLimit', () => {
  let redis: FakeRedis;
  let organization: string;
  let limit: HelpdeskGuestLimit;
  const teamChannel = { guestCeilingReached: vi.fn() };

  const outcome = (email: string) =>
    limit.admit(email).then(
      () => 'taken',
      (error: { status?: number }) => error.status,
    );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
    redis = new FakeRedis();
    defineCeilingScripts(redis);
    organization = 'org-a';
    teamChannel.guestCeilingReached.mockReset().mockResolvedValue(true);
    limit = new HelpdeskGuestLimit(
      redis as never,
      { current: () => organization },
      teamChannel as never,
    );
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
    await expect(limit.admit('victim@gmail.com')).rejects.toMatchObject({
      errorCode: 'TICKETS_LIMIT_REACHED',
    });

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

  describe('telling the team the ceiling was reached', () => {
    // Lets what runs beside a refusal finish.
    const settle = () => vi.advanceTimersByTimeAsync(0);
    const fill = async () => {
      for (let i = 0; i < GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR; i++) {
        expect(await outcome(`person${i}@example.com`)).toBe('taken');
      }
    };

    it('tells the team once, at the first refusal, with the ceiling and nothing of the request', async () => {
      await fill();
      await settle();
      expect(teamChannel.guestCeilingReached).not.toHaveBeenCalled();

      expect(await outcome('Victim+61@Gmail.com')).toBe(429);
      await settle();

      expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(1);
      expect(teamChannel.guestCeilingReached).toHaveBeenCalledWith({
        perHour: GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR,
      });
      const told = JSON.stringify(teamChannel.guestCeilingReached.mock.calls);
      expect(told.toLowerCase()).not.toContain('victim');
      expect(told).not.toContain('gmail');
    });

    it('tells nobody again for later refusals in the same hour, even arriving together', async () => {
      await fill();
      const outcomes = await Promise.all(
        Array.from({ length: 10 }, (_, i) => outcome(`late${i}@example.com`)),
      );
      await settle();
      vi.advanceTimersByTime(30 * 60 * 1000);
      expect(await outcome('later@example.com')).toBe(429);
      await settle();

      expect(outcomes).toEqual(Array(10).fill(429));
      expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(1);
    });

    it('tells the team again when the ceiling is reached in the next hour', async () => {
      await fill();
      await outcome('one-more@example.com');
      await settle();

      // The hour of the counter, and the mark with it, are over.
      vi.advanceTimersByTime(HOUR_MS + 1000);
      await fill();
      expect(await outcome('one-more@example.com')).toBe(429);
      await settle();

      expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(2);
      expect(redis.keys().filter((k) => k.endsWith(':ceiling-told'))).toEqual([
        'helpdesk:guest:org-a:org:ceiling-told',
      ]);
    });

    it('still answers 429 when telling the team fails', async () => {
      teamChannel.guestCeilingReached.mockRejectedValue(
        new Error('slack down'),
      );
      await fill();

      expect(await outcome('one-more@example.com')).toBe(429);
      await settle();
      expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(1);
    });

    it('answers 429 without waiting for the team to be told', async () => {
      teamChannel.guestCeilingReached.mockReturnValue(new Promise(() => {}));
      await fill();

      expect(await outcome('one-more@example.com')).toBe(429);
    });

    // The mark ends with the counter's hour, to the millisecond: one that
    // outlives it hides the next hour's first alert, one that ends before
    // it lets a second alert out in the same hour.
    it('with 200 ms of the hour left, marks only those 200 ms: the next hour alerts again', async () => {
      await fill();
      vi.advanceTimersByTime(HOUR_MS - 200);
      expect(await outcome('one-more@example.com')).toBe(429);
      await settle();
      expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(1);
      expect(await redis.pttl(MARK)).toBe(200);

      vi.advanceTimersByTime(300);
      await fill();
      expect(await outcome('one-more@example.com')).toBe(429);
      await settle();
      expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(2);
    });

    it('with 1400 ms of the hour left, keeps the mark all 1400 ms: no second alert that hour', async () => {
      await fill();
      vi.advanceTimersByTime(HOUR_MS - 1400);
      expect(await outcome('one-more@example.com')).toBe(429);
      await settle();
      expect(await redis.pttl(MARK)).toBe(1400);

      vi.advanceTimersByTime(1100);
      expect(await outcome('later@example.com')).toBe(429);
      await settle();
      expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['is not delivered', () => Promise.resolve(false)],
      ['fails', () => Promise.reject(new Error('slack down'))],
    ])(
      'gives the mark back when the alert %s, so a later refusal of the hour tries again',
      async (_, deliver) => {
        teamChannel.guestCeilingReached.mockImplementationOnce(deliver);
        await fill();

        expect(await outcome('one-more@example.com')).toBe(429);
        await settle();
        expect(await redis.get(MARK)).toBeNull();

        expect(await outcome('later@example.com')).toBe(429);
        await settle();
        expect(teamChannel.guestCeilingReached).toHaveBeenCalledTimes(2);
        expect(await redis.get(MARK)).not.toBeNull();
      },
    );

    it('gives back only its own mark, never one claimed after it', async () => {
      teamChannel.guestCeilingReached.mockImplementationOnce(async () => {
        // Meanwhile the mark is gone and another refusal claimed it.
        await redis.set(MARK, 'another-claim', 'PX', 60_000);
        return false;
      });
      await fill();

      expect(await outcome('one-more@example.com')).toBe(429);
      await settle();
      expect(await redis.get(MARK)).toBe('another-claim');
    });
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
  // `counts` are what the counters answer, in order (1 when not given).
  const hangingRedis = (counts: number[] = []) => {
    const pending: Array<() => void> = [];
    const keys: string[] = [];
    const client = {
      // What the alert to the team would use: nothing of it may run after
      // the deadline.
      eval: vi.fn().mockResolvedValue(1),
      ttl: vi.fn().mockResolvedValue(3600),
      set: vi.fn().mockResolvedValue('OK'),
      multi: () => {
        const chain = {
          incr: (key: string) => {
            keys.push(key);
            return chain;
          },
          expire: () => chain,
          exec: () =>
            new Promise<[Error | null, unknown][]>((resolve) => {
              const count = counts.shift() ?? 1;
              pending.push(() =>
                resolve([
                  [null, count],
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
    limit = new HelpdeskGuestLimit(
      slow.client as never,
      { current: () => organization },
      teamChannel as never,
    );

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

  it('starts no alert from an organization count over the ceiling that arrives after the 503', async () => {
    const slow = hangingRedis([1, GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR + 1]);
    limit = new HelpdeskGuestLimit(
      slow.client as never,
      { current: () => organization },
      teamChannel as never,
    );

    const result = outcome('victim@gmail.com');
    await vi.advanceTimersByTimeAsync(500);
    // The address counter answers in time; the organization's does not.
    slow.pending.shift()?.();
    await vi.advanceTimersByTimeAsync(GUEST_ADMISSION_DEADLINE_MS);
    expect(await result).toBe(503);

    slow.pending.shift()?.();
    await vi.advanceTimersByTimeAsync(10);
    expect(slow.client.eval).not.toHaveBeenCalled();
    expect(slow.client.ttl).not.toHaveBeenCalled();
    expect(slow.client.set).not.toHaveBeenCalled();
    expect(teamChannel.guestCeilingReached).not.toHaveBeenCalled();
  });

  it('takes a request whose counters answer before the deadline', async () => {
    expect(GUEST_ADMISSION_DEADLINE_MS).toBe(2000);
    const slow = hangingRedis();
    limit = new HelpdeskGuestLimit(
      slow.client as never,
      { current: () => organization },
      teamChannel as never,
    );

    const result = outcome('victim@gmail.com');
    await vi.advanceTimersByTimeAsync(500);
    slow.pending.shift()?.();
    await vi.advanceTimersByTimeAsync(500);
    slow.pending.shift()?.();

    expect(await result).toBe('taken');
  });
});
