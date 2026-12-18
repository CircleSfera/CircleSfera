import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { reportHostFailure } from './host-failure-report.js';

/**
 * How long a notice is held while it is acted on. Acting is sending an
 * email or a message, or writing a row: seconds. Should the process stop
 * midway, the hold ends by itself and a later attempt acts.
 */
export const NOTICE_HOLD_SECONDS = 5 * 60;

/**
 * How long a notice acted on is remembered. The Help Desk sends a notice
 * again for up to 24 hours after making it; twice that covers its last
 * attempt, its hold and any difference between the two clocks.
 */
export const NOTICE_DONE_SECONDS = 48 * 60 * 60;

/** What a remembered notice holds once it has been acted on. */
export const NOTICE_DONE = 'done';

/** The Redis key of a notice, by the id the Help Desk gave it. */
export const noticeKey = (noticeId: string) =>
  `helpdesk-host:notice:${noticeId}`;

/** Lets go of a hold only while it is this attempt's own. */
export const RELEASE_NOTICE_HOLD_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** What happened to a notice. */
export type NoticeOutcome = 'acted' | 'repeat';

/**
 * Acts on each notice once, by its id. The first attempt holds the id (a
 * Redis key set only if absent) while it acts, so two copies sent side by
 * side never both act: the second is answered 409 and the Help Desk sends it
 * again later. Done, the id is remembered and a repeat is answered as taken
 * without acting. When acting fails the hold is let go, nothing is
 * remembered, and the 503 makes the Help Desk send it again. Only the
 * contract and the kind of error are logged, never what the notice says.
 */
@Injectable()
export class HostNoticeOnce {
  private readonly logger = new Logger('HelpdeskHost');

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async run(
    contract: string,
    noticeId: string,
    act: () => unknown,
  ): Promise<NoticeOutcome> {
    const key = noticeKey(noticeId);
    const hold = `holding:${randomUUID()}`;
    let state: string | null;
    try {
      const taken = await this.redis.set(
        key,
        hold,
        'EX',
        NOTICE_HOLD_SECONDS,
        'NX',
      );
      state = taken === 'OK' ? hold : await this.redis.get(key);
    } catch {
      this.logger.warn(
        `Help Desk notice ${contract} not taken: notice store unavailable`,
      );
      throw new ServiceUnavailableException();
    }
    if (state === NOTICE_DONE) return 'repeat';
    // Another copy of the notice is being acted on now (or its hold ended
    // between the two commands): this one waits for the next attempt.
    if (state !== hold) throw new ConflictException();

    try {
      await act();
    } catch (error) {
      // Sent to the error tracker too: the 503 it is answered with is not.
      const kind = reportHostFailure('notice', contract, error);
      this.logger.warn(`Help Desk notice ${contract} failed: ${kind}`);
      await this.redis
        .eval(RELEASE_NOTICE_HOLD_SCRIPT, 1, key, hold)
        .catch(() => {
          // The hold then ends by itself, and a later attempt acts.
        });
      throw new ServiceUnavailableException();
    }

    try {
      await this.redis.set(key, NOTICE_DONE, 'EX', NOTICE_DONE_SECONDS);
    } catch {
      // Acted on, so it is answered as taken: the hold still keeps a copy
      // out for its few minutes.
      this.logger.warn(
        `Help Desk notice ${contract} acted on but not remembered: notice store unavailable`,
      );
    }
    return 'acted';
  }
}
