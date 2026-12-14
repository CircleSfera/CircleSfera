import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../../common/testing/fake-redis.js';
import {
  EXPIRED_CHALLENGES_BATCH,
  EXPIRED_CHALLENGES_RUN_MARK,
  ExpiredPasskeyChallengesService,
  RELEASE_RUN_MARK_SCRIPT,
} from './expired-passkey-challenges.service.js';

type Row = { id: string; expiresAt: Date };
type Where = { expiresAt: { lt: Date }; id?: { in: string[] } };

describe('ExpiredPasskeyChallengesService', () => {
  // passkey_challenges, in memory. The client offers no other table: a read
  // or write of any other would throw.
  let rows: Row[];
  const matches = (row: Row, where: Where) =>
    row.expiresAt < where.expiresAt.lt &&
    (!where.id || where.id.in.includes(row.id));
  const prisma = {
    passkeyChallenge: {
      findMany: vi.fn(async ({ where, take }: { where: Where; take: number }) =>
        rows.filter((row) => matches(row, where)).slice(0, take),
      ),
      deleteMany: vi.fn(async ({ where }: { where: Where }) => {
        const before = rows.length;
        rows = rows.filter((row) => !matches(row, where));
        return { count: before - rows.length };
      }),
    },
  };
  let redis: FakeRedis;
  let service: ExpiredPasskeyChallengesService;
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const expiredRows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `old-${i}`,
      expiresAt: ago(10),
    }));

  beforeEach(() => {
    vi.clearAllMocks();
    redis = new FakeRedis();
    // What the release script does, on the fake's own commands; the script
    // itself runs against real Redis in expired-passkey-challenges.e2e-spec.
    redis.defineScript(RELEASE_RUN_MARK_SCRIPT, async ([mark], [token]) =>
      (await redis.get(mark)) === token ? redis.del(mark) : 0,
    );
    service = new ExpiredPasskeyChallengesService(
      prisma as never,
      redis as never,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('runs every day', () => {
    const options = Reflect.getMetadata(
      'SCHEDULE_CRON_OPTIONS',
      ExpiredPasskeyChallengesService.prototype.deleteExpired,
    );

    expect(options).toMatchObject({ cronTime: '45 3 * * *' });
  });

  it('deletes every expired challenge in batches, and leaves those still running', async () => {
    const running = [
      { id: 'running-1', expiresAt: ago(-1) },
      { id: 'running-2', expiresAt: ago(-5) },
    ];
    rows = [...expiredRows(5), ...running];

    await expect(service.deleteExpired(2)).resolves.toBe(5);

    expect(rows).toEqual(running);
    // Three batches of at most 2: 2, 2, then 1.
    expect(prisma.passkeyChallenge.deleteMany).toHaveBeenCalledTimes(3);
    for (const [{ where }] of prisma.passkeyChallenge.deleteMany.mock.calls) {
      expect(where.expiresAt.lt).toBeInstanceOf(Date);
      expect(where.id?.in.length).toBeLessThanOrEqual(2);
    }
  });

  it('clears a backlog larger than one batch in one run', async () => {
    rows = expiredRows(EXPIRED_CHALLENGES_BATCH * 2 + 1);

    await expect(service.deleteExpired()).resolves.toBe(
      EXPIRED_CHALLENGES_BATCH * 2 + 1,
    );
    expect(rows).toEqual([]);
  });

  it('does nothing when no challenge has expired', async () => {
    rows = [{ id: 'running', expiresAt: ago(-1) }];

    await expect(service.deleteExpired()).resolves.toBe(0);
    expect(prisma.passkeyChallenge.deleteMany).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
  });

  it('logs the count only', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    rows = expiredRows(3);

    await service.deleteExpired();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('Deleted 3 expired passkey challenges.');
  });

  it('runs once at a time across servers, and frees the mark when done', async () => {
    rows = expiredRows(2);
    await redis.set(EXPIRED_CHALLENGES_RUN_MARK, '1', 'EX', 60);

    await expect(service.deleteExpired()).resolves.toBe(0);
    expect(prisma.passkeyChallenge.findMany).not.toHaveBeenCalled();
    expect(rows).toHaveLength(2);

    await redis.del(EXPIRED_CHALLENGES_RUN_MARK);
    await expect(service.deleteExpired()).resolves.toBe(2);
    expect(await redis.exists(EXPIRED_CHALLENGES_RUN_MARK)).toBe(0);
  });

  it('leaves the mark of another run alone when its own ran out meanwhile', async () => {
    rows = expiredRows(2);
    // While this run deletes, its mark expires and another run takes it.
    prisma.passkeyChallenge.findMany.mockImplementationOnce(async () => {
      await redis.set(EXPIRED_CHALLENGES_RUN_MARK, 'another-run', 'EX', 60);
      return rows;
    });

    await expect(service.deleteExpired()).resolves.toBe(2);

    // The other run still holds it: a third waits for it.
    expect(await redis.get(EXPIRED_CHALLENGES_RUN_MARK)).toBe('another-run');
    await expect(service.deleteExpired()).resolves.toBe(0);
  });

  it('stops on a database failure, says how many it deleted, and frees the mark', async () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    rows = expiredRows(3);
    prisma.passkeyChallenge.deleteMany.mockRejectedValueOnce(
      new Error('database unavailable'),
    );

    await expect(service.deleteExpired()).resolves.toBe(0);
    expect(error).toHaveBeenCalledWith(
      'Deleting expired passkey challenges stopped after 0',
      expect.any(Error),
    );
    expect(await redis.exists(EXPIRED_CHALLENGES_RUN_MARK)).toBe(0);
  });
});
