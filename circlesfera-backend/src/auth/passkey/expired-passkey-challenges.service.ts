import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../common/redis/redis.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';

// Rows deleted per statement, so no delete holds the table for long.
export const EXPIRED_CHALLENGES_BATCH = 1000;
// One run of the night at a time, whichever server starts it; a run that
// dies keeps the mark no longer than this.
export const EXPIRED_CHALLENGES_RUN_MARK = 'cron:expired-passkey-challenges';
const RUN_MARK_TTL_SECONDS = 60 * 60;

/**
 * Deletes the passkey challenges whose time to be answered is over (owner's
 * decision, 14 December 2026). Nothing can answer one any more: a ceremony
 * that is answered takes its challenge itself, so what is left expired is a
 * ceremony someone started and left, or a sign-in challenge kept before
 * sign-in challenges moved to Redis. It deletes in batches until none is
 * left, so the first run clears what had piled up; it never touches a
 * challenge still running, nor anything outside passkey_challenges.
 */
@Injectable()
export class ExpiredPasskeyChallengesService {
  private readonly logger = new Logger(ExpiredPasskeyChallengesService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Cron('45 3 * * *')
  async deleteExpired(
    batch: number = EXPIRED_CHALLENGES_BATCH,
  ): Promise<number> {
    const running = await this.redis.set(
      EXPIRED_CHALLENGES_RUN_MARK,
      '1',
      'EX',
      RUN_MARK_TTL_SECONDS,
      'NX',
    );
    if (running !== 'OK') return 0;

    // Expired when the run starts: a challenge that expires meanwhile waits
    // for the next night.
    const expired = { expiresAt: { lt: new Date() } };
    let deleted = 0;
    try {
      for (;;) {
        const rows = await this.prisma.passkeyChallenge.findMany({
          where: expired,
          select: { id: true },
          take: batch,
        });
        if (rows.length === 0) break;
        const { count } = await this.prisma.passkeyChallenge.deleteMany({
          where: { ...expired, id: { in: rows.map(({ id }) => id) } },
        });
        deleted += count;
        if (rows.length < batch) break;
      }
      this.logger.log(`Deleted ${deleted} expired passkey challenges.`);
    } catch (error) {
      this.logger.error(
        `Deleting expired passkey challenges stopped after ${deleted}`,
        error,
      );
    } finally {
      await this.redis.del(EXPIRED_CHALLENGES_RUN_MARK);
    }
    return deleted;
  }
}
