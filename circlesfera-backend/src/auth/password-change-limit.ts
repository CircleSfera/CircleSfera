import { ErrorCode } from '@circlesfera/shared';
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppException } from '../common/errors/app.exception.js';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';

/** How many tries at changing its password one sign-in has in a window. */
export const PASSWORD_CHANGE_TRIES_PER_WINDOW = 5;
/** How long the window lasts, from the first try in it. */
export const PASSWORD_CHANGE_WINDOW_SECONDS = 15 * 60;

/**
 * How many times one sign-in may try to change its password, whatever the
 * address the tries come from. Each try takes its place on an atomic Redis
 * counter before its current password is checked, so tries sent together
 * cannot all be checked: past the allowance none is. Without Redis no try
 * is taken: the current password is never checked without a limit.
 */
@Injectable()
export class PasswordChangeLimit {
  private readonly logger = new Logger(PasswordChangeLimit.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Takes a place for one try of this sign-in, or refuses it (429, 503). */
  async take(signInId: string): Promise<void> {
    const key = this.key(signInId);
    const tries = await this.count(key);
    if (tries <= PASSWORD_CHANGE_TRIES_PER_WINDOW) return;

    // The wait is what is left of the window: a second when it is about to
    // end (Redis rounds under half a second to 0), the whole window when
    // Redis cannot say.
    const left = await this.redis.ttl(key).catch(() => -1);
    const retryAfterSeconds =
      left > 0 ? left : left === 0 ? 1 : PASSWORD_CHANGE_WINDOW_SECONDS;
    throw new AppException(
      ErrorCode.PASSWORD_CHANGE_LIMIT_REACHED,
      HttpStatus.TOO_MANY_REQUESTS,
      undefined,
      { retryAfterSeconds },
    );
  }

  /**
   * Forgets the tries of a sign-in whose password was just changed. A
   * failure to do so only leaves the tries to expire with their window.
   */
  async clear(signInId: string): Promise<void> {
    await this.redis.del(this.key(signInId)).catch((err: unknown) => {
      this.logger.warn(
        `Password change tries of sign-in ${signInId} not cleared: ${err instanceof Error ? err.name : 'unknown error'}`,
      );
    });
  }

  private key(signInId: string): string {
    return `password-change:tries:${signInId}`;
  }

  // One more on the counter, in one transaction with its expiry. NX gives
  // the expiry only to a new counter, so the window is never moved on.
  private async count(key: string): Promise<number> {
    let results: [Error | null, unknown][] | null;
    try {
      results = await this.redis
        .multi()
        .incr(key)
        .expire(key, PASSWORD_CHANGE_WINDOW_SECONDS, 'NX')
        .exec();
    } catch (err: unknown) {
      results = null;
      this.logger.warn(
        `Limit of password changes unavailable: ${err instanceof Error ? err.name : 'unknown error'}`,
      );
    }
    const [increment] = results ?? [];
    const value = Number(increment?.[1]);
    if (
      !results ||
      results.some(([error]) => error) ||
      !Number.isFinite(value)
    ) {
      throw new ServiceUnavailableException(
        'The password cannot be changed right now: try again in a few minutes',
      );
    }
    return value;
  }
}
