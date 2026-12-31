import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Cache } from 'cache-manager';
import { PostDistributionService } from '../posts/services/post-distribution.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { StoriesService } from '../stories/stories.service.js';

// What happens by itself when its time comes: a scheduled post is published, a
// suspension ends.
@Injectable()
export class DueChangesService {
  private readonly logger = new Logger(DueChangesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stories: StoriesService,
    private readonly postDistribution: PostDistributionService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  // Lift temporary suspensions whose suspendedUntil has passed.
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async liftExpiredSuspensions() {
    this.logger.log('Lifting expired temporary suspensions...');

    try {
      const now = new Date();
      const expiredProfiles = await this.prisma.profile.findMany({
        where: {
          suspendedUntil: { not: null, lte: now },
          user: {
            isActive: false,
            scheduledDeletionAt: null,
            isRootBanned: false,
          },
        },
        select: { id: true, userId: true },
      });

      if (expiredProfiles.length === 0) {
        return;
      }

      const profileIds = expiredProfiles.map((p) => p.id);
      const userIds = [...new Set(expiredProfiles.map((p) => p.userId))];

      await this.prisma.$transaction([
        this.prisma.profile.updateMany({
          where: { id: { in: profileIds } },
          data: { suspendedUntil: null },
        }),
        this.prisma.user.updateMany({
          where: { id: { in: userIds } },
          data: { isActive: true },
        }),
      ]);

      // Their Profiles show the accounts active again.
      for (const userId of userIds) {
        await forgetCachedProfilesOf(this.prisma, this.cache, { userId });
      }

      this.logger.log(
        `Lifted ${userIds.length} expired suspensions (${profileIds.length} profiles).`,
      );
    } catch (error) {
      this.logger.error('Error in liftExpiredSuspensions cron job', error);
    }
  }

  // Worker to publish scheduled posts whose scheduledAt <= now.
  // Runs every minute.
  @Cron(CronExpression.EVERY_MINUTE)
  async publishScheduledPosts() {
    try {
      const now = new Date();
      const scheduledPosts = await this.prisma.post.findMany({
        where: {
          scheduledStatus: 'SCHEDULED',
          scheduledAt: { lte: now },
          // One its author deleted goes out only if they restore it.
          deletedAt: null,
        },
        select: { id: true },
      });

      const scheduledStories = await this.prisma.story.findMany({
        where: {
          scheduledStatus: 'SCHEDULED',
          scheduledAt: { lte: now },
          // One its author deleted goes out only if they restore it.
          deletedAt: null,
        },
        select: { id: true, lastsHours: true },
      });

      if (scheduledPosts.length === 0 && scheduledStories.length === 0) return;

      this.logger.log(
        `Publishing ${scheduledPosts.length} scheduled posts and ${scheduledStories.length} scheduled stories...`,
      );

      for (const p of scheduledPosts) {
        // Taken as published first, so two servers never send it out twice.
        // Feeds, mentions and moderation go with it, as on sharing at once.
        await this.prisma
          .$transaction(async (tx) => {
            const published = await tx.post.updateMany({
              where: {
                id: p.id,
                scheduledStatus: 'SCHEDULED',
                deletedAt: null,
              },
              data: { scheduledStatus: 'PUBLISHED', createdAt: now },
            });
            if (published.count === 0) return;
            // Whether the automatic check answered as it was written is not
            // known by now: it is asked until it does.
            await this.postDistribution.recordPublished(tx, p.id, {
              moderationUnchecked: true,
              wasScheduled: true,
            });
          })
          .catch((e) => this.logger.warn(`Could not publish post ${p.id}`, e));
      }
      if (scheduledPosts.length > 0) this.postDistribution.sendRecorded();

      for (const s of scheduledStories) {
        // Taken as published first, so two servers never announce it twice.
        const published = await this.prisma.story.updateMany({
          where: { id: s.id, scheduledStatus: 'SCHEDULED', deletedAt: null },
          data: {
            scheduledStatus: 'PUBLISHED',
            createdAt: now,
            // The length it was scheduled with counts from now.
            expiresAt: new Date(now.getTime() + s.lastsHours * 60 * 60 * 1000),
          },
        });
        if (published.count === 0) continue;
        await this.stories
          .announcePublished(s.id)
          .catch((e) =>
            this.logger.warn(`Could not announce story ${s.id}`, e),
          );
      }
    } catch (error) {
      this.logger.error(
        'Error during scheduled posts publishing worker:',
        error,
      );
    }
  }
}
