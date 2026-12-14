import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  claimCeilingMark,
  releaseCeilingMark,
} from '../src/helpdesk/helpdesk-guest-limit.js';

// The mark that the team was told of the ceiling of requests without an
// account is claimed and given back by two Lua scripts. The unit tests run
// a fake that cannot run Lua; here the scripts run on real Redis 7, the
// version of production.
describe('The mark of the ceiling alert, on real Redis (e2e)', () => {
  let redis: Redis;
  const counter = `e2e:helpdesk:guest:${randomUUID()}:org`;
  const mark = `${counter}:ceiling-told`;

  const expiresAt = async (key: string) =>
    Number(await redis.call('PEXPIRETIME', key));

  beforeAll(() => {
    redis = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      maxRetriesPerRequest: 3,
    });
  });

  afterEach(async () => {
    await redis.del(counter, mark);
  });

  afterAll(async () => {
    await redis.quit();
  });

  it('is claimed once, and ends at the same millisecond as the counter', async () => {
    await redis.set(counter, '61', 'PX', 1400);

    expect(await claimCeilingMark(redis, counter, mark, 'first')).toBe(true);
    expect(await claimCeilingMark(redis, counter, mark, 'second')).toBe(false);

    expect(await redis.get(mark)).toBe('first');
    expect(await expiresAt(mark)).toBe(await expiresAt(counter));
  });

  it('with 200 ms of the hour left, is gone with the counter', async () => {
    await redis.set(counter, '61', 'PX', 200);

    expect(await claimCeilingMark(redis, counter, mark, 'first')).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(await redis.exists(counter, mark)).toBe(0);
  });

  it('is not made for a counter that has expired, or never had an expiry', async () => {
    expect(await claimCeilingMark(redis, counter, mark, 'first')).toBe(false);
    expect(await redis.exists(mark)).toBe(0);

    await redis.set(counter, '61');
    expect(await claimCeilingMark(redis, counter, mark, 'first')).toBe(false);
    expect(await redis.exists(mark)).toBe(0);
  });

  it('is given back only by the claim that holds it', async () => {
    await redis.set(counter, '61', 'PX', 60_000);
    await claimCeilingMark(redis, counter, mark, 'first');

    await releaseCeilingMark(redis, mark, 'another');
    expect(await redis.get(mark)).toBe('first');

    await releaseCeilingMark(redis, mark, 'first');
    expect(await redis.exists(mark)).toBe(0);
  });
});
