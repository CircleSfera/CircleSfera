import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from './fake-redis.js';

// The fake answers as Redis 7 does, or a test built on it proves nothing.
describe('FakeRedis', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    vi.useFakeTimers();
    redis = new FakeRedis();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('ttl', () => {
    // Redis 7 rounds the time left to the nearest second: (ms + 500) / 1000.
    it.each([
      [200, 0],
      [499, 0],
      [500, 1],
      [1400, 1],
      [1500, 2],
      [3600_000, 3600],
    ])('answers %i ms left as %i s', async (ms, seconds) => {
      await redis.set('k', '1', 'PX', ms);

      expect(await redis.ttl('k')).toBe(seconds);
    });

    it('answers -1 for a key without expiry and -2 for no key', async () => {
      await redis.set('k', '1');

      expect(await redis.ttl('k')).toBe(-1);
      expect(await redis.ttl('none')).toBe(-2);
    });
  });

  describe('pttl', () => {
    it('answers the milliseconds left, -1 without expiry, -2 for no key', async () => {
      await redis.set('k', '1', 'PX', 1400);
      vi.advanceTimersByTime(200);
      await redis.set('forever', '1');

      expect(await redis.pttl('k')).toBe(1200);
      expect(await redis.pttl('forever')).toBe(-1);
      expect(await redis.pttl('none')).toBe(-2);
    });
  });

  describe('eval', () => {
    it('runs what the test defined for the script, with its keys and arguments', async () => {
      redis.defineScript('return 1', async (keys, args) => [keys, args]);

      expect(await redis.eval('return 1', 2, 'a', 'b', 'x', 7)).toEqual([
        ['a', 'b'],
        ['x', '7'],
      ]);
      await expect(redis.eval('return 2', 0)).rejects.toThrow(
        'script not defined',
      );
    });
  });
});
