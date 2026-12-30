import type { Redis } from 'ioredis';

/**
 * One more try on the counter of `key`, and how many it holds with it. The
 * count and its expiry are one transaction, so tries sent together are all
 * counted and none is kept for ever. NX gives the expiry only to a new
 * counter, so the window starts with the first try and is never moved on.
 * It throws when Redis cannot count it: whoever asks decides what then.
 */
export async function countTry(
  redis: Pick<Redis, 'multi'>,
  key: string,
  windowSeconds: number,
): Promise<number> {
  const results = await redis
    .multi()
    .incr(key)
    .expire(key, windowSeconds, 'NX')
    .exec();
  const failed = results?.find(([error]) => error)?.[0];
  if (failed) throw failed;
  const tries = Number(results?.[0]?.[1]);
  if (!Number.isFinite(tries)) throw new Error('The try was not counted');
  return tries;
}
