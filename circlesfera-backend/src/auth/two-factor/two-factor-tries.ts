import { ErrorCode } from '@circlesfera/shared';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppException } from '../../common/errors/app.exception.js';
import { withTimeout } from '../../common/media/ffmpeg-runner.js';
import { REDIS_CLIENT } from '../../common/redis/redis.module.js';
import { countTry } from '../count-try.js';

/** How many wrong codes of the second step one sign-in may give in a window. */
export const WRONG_CODES_PER_WINDOW = 10;
/** How long the window lasts, from the first of them. */
export const WRONG_CODES_WINDOW_SECONDS = 15 * 60;
/** How long Redis is waited for: one that does not answer is as one down. */
export const TRIES_ANSWER_LIMIT_MS = 1000;

/**
 * The codes one sign-in gives for its second step, of the app or of recovery,
 * to sign in and in the settings, whatever address they come from. Each takes
 * its place on an atomic Redis counter before it is checked, so codes sent
 * together cannot all be checked, and a right one clears it: what is left on
 * it are the wrong ones. Past the allowance none is checked until the window
 * ends, and the answer says so.
 *
 * It is reached only with the right password or an open session, so nobody
 * else can use up the codes of a person. Without Redis codes are checked all
 * the same: refusing them would close every account that has a second step,
 * and the limit per address, which does not need Redis, is still there.
 */
@Injectable()
export class TwoFactorTries {
  private readonly logger = new Logger(TwoFactorTries.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /**
   * Runs `check`, which takes a code of the sign-in or throws, if the sign-in
   * may still give one (429 if not).
   */
  async run<T>(signInId: string, check: () => Promise<T>): Promise<T> {
    const key = `two-factor:tries:${signInId}`;
    let tries = 0;
    try {
      tries = await withTimeout(TRIES_ANSWER_LIMIT_MS, 'no answer', () =>
        countTry(this.redis, key, WRONG_CODES_WINDOW_SECONDS),
      );
    } catch (error: unknown) {
      this.warn('not counted', signInId, error);
    }
    if (tries > WRONG_CODES_PER_WINDOW) {
      throw new AppException(
        ErrorCode.TWO_FACTOR_TRIES_SPENT,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const taken = await check();

    // Left there, they only wait for their window to end.
    await withTimeout(TRIES_ANSWER_LIMIT_MS, 'no answer', () =>
      this.redis.del(key),
    ).catch((error: unknown) => this.warn('not cleared', signInId, error));
    return taken;
  }

  private warn(what: string, signInId: string, error: unknown) {
    this.logger.warn(
      `Second step codes of sign-in ${signInId} ${what}: ${error instanceof Error ? error.name : 'unknown error'}`,
    );
  }
}
