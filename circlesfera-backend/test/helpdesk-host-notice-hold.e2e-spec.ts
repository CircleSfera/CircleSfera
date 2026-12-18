import { randomUUID } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  HostNoticeOnce,
  NOTICE_DONE,
  NOTICE_HOLD_SECONDS,
  noticeKey,
  RELEASE_NOTICE_HOLD_SCRIPT,
} from '../src/helpdesk-integration/host-notice-once.js';

// A notice of the Help Desk is held while it is acted on, and the hold is
// let go by a Lua script. The unit tests run a fake that cannot run Lua;
// here the commands and the script run on real Redis 7, the version of
// production.
describe('Acting once on a Help Desk notice, on real Redis (e2e)', () => {
  let redis: Redis;
  let once: HostNoticeOnce;
  const ids: string[] = [];
  const newId = () => {
    const id = randomUUID();
    ids.push(id);
    return id;
  };

  beforeAll(() => {
    redis = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      maxRetriesPerRequest: 3,
    });
    once = new HostNoticeOnce(redis);
  });

  afterAll(async () => {
    if (ids.length > 0) await redis.del(...ids.map(noticeKey));
    await redis.quit();
  });

  it('acts once on copies sent side by side and one after the other', async () => {
    const id = newId();
    const act = vi.fn(
      () => new Promise<void>((resolve) => setTimeout(resolve, 50)),
    );

    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () => once.run('test', id, act)),
    );
    const again = await once.run('test', id, act);

    expect(act).toHaveBeenCalledTimes(1);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(again).toBe('repeat');
    expect(await redis.get(noticeKey(id))).toBe(NOTICE_DONE);
  });

  it('lets go of the hold when acting fails, so the next attempt acts', async () => {
    const id = newId();
    const act = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(undefined);

    await expect(once.run('test', id, act)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(await redis.exists(noticeKey(id))).toBe(0);
    await expect(once.run('test', id, act)).resolves.toBe('acted');
  });

  it('the release script deletes only the hold it is given', async () => {
    const id = newId();
    await redis.set(noticeKey(id), 'holding:other', 'EX', NOTICE_HOLD_SECONDS);

    expect(
      await redis.eval(
        RELEASE_NOTICE_HOLD_SCRIPT,
        1,
        noticeKey(id),
        'holding:mine',
      ),
    ).toBe(0);
    expect(await redis.get(noticeKey(id))).toBe('holding:other');
    expect(
      await redis.eval(
        RELEASE_NOTICE_HOLD_SCRIPT,
        1,
        noticeKey(id),
        'holding:other',
      ),
    ).toBe(1);
    expect(await redis.exists(noticeKey(id))).toBe(0);
  });
});
