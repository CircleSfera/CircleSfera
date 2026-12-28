import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  USER_HARD_DELETED_EVENT,
  type UserHardDeletedEvent,
} from '../users/events/user-hard-deleted.event.js';

@Injectable()
export class FeedInboxService {
  private readonly logger = new Logger(FeedInboxService.name);
  private readonly INBOX_LIMIT = 1000;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redisClient: Redis,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  // Pushes a new post ID to the inbox of multiple followers.
  // Limits each inbox to a predefined capacity to save memory.
  async fanoutToFollowers(
    followerIds: string[],
    postId: string,
  ): Promise<void> {
    if (followerIds.length === 0) return;

    try {
      const pipeline = this.redisClient.pipeline();

      for (const followerId of followerIds) {
        const key = `user:${followerId}:inbox`;
        pipeline.zadd(key, Date.now(), postId);
        pipeline.zremrangebyrank(key, 0, -(this.INBOX_LIMIT + 1));
      }

      await pipeline.exec();
      this.logger.debug(
        `Successfully fanned out post ${postId} to ${followerIds.length} followers.`,
      );
    } catch (error) {
      this.logger.error(`Error fanning out post ${postId}: ${error}`);
      throw error;
    }
  }

  // Reads the inbox for a specific user with pagination.
  // Returns string[] of post IDs on success (can be [] if genuinely empty).
  // Returns null if Redis is unavailable or throws an error,
  // preventing infrastructure failure from masquerading as an empty feed.
  async getInbox(
    profileId: string,
    skip: number,
    limit: number,
  ): Promise<string[] | null> {
    const key = `user:${profileId}:inbox`;
    try {
      const end = skip + limit - 1;
      return await this.redisClient.zrevrange(key, skip, end);
    } catch (error) {
      this.logger.error(
        `Redis failure reading inbox for user ${profileId}: ${error}`,
      );
      return null;
    }
  }

  // Utility to check if a user's inbox is empty (cache miss or inactive user).
  // Uses ZCARD for Sorted Set.
  // Throws if Redis is unavailable to prevent failure from masquerading as empty.
  async isInboxEmpty(profileId: string): Promise<boolean> {
    const key = `user:${profileId}:inbox`;
    try {
      const length = await this.redisClient.zcard(key);
      return length === 0;
    } catch (error) {
      this.logger.error(
        `Redis error checking if inbox is empty for ${profileId}: ${error}`,
      );
      throw error;
    }
  }

  // Whether the inbox was made for the Profiles this one follows now. One that
  // was not lacks the earlier posts of those followed since, and one that only
  // received new posts was never made. Made is said when Redis fails: there is
  // nothing to make then.
  async isOfThoseFollowed(profileId: string): Promise<boolean> {
    try {
      const [madeFor, now] = await Promise.all([
        this.redisClient.get(`user:${profileId}:inbox:of`),
        this.followedMark(profileId),
      ]);
      return madeFor === now;
    } catch (error) {
      this.logger.error(
        `Error checking whose posts are in the inbox of ${profileId}: ${error}`,
      );
      return true;
    }
  }

  // Names the follows of this Profile: it changes with any of them, also when
  // it follows again someone it had stopped following, whose posts of the time
  // between never reached the inbox.
  private async followedMark(profileId: string): Promise<string> {
    const [row] = await this.prisma.$queryRaw<{ mark: string | null }[]>`
      SELECT md5(string_agg(id, ',' ORDER BY id)) AS mark
      FROM "follows"
      WHERE "followerId" = ${profileId} AND "status" = 'ACCEPTED'`;
    return row?.mark ?? 'none';
  }

  // Smart Fan-out strategy:
  // Standard creators (< 5000 followers) get fan-out on write (push to all followers).
  // Celebrity creators (>= 5000 followers) skip write fanout to avoid thundering herd.
  async fanoutHybrid(
    authorId: string,
    followerIds: string[],
    postId: string,
  ): Promise<{ strategy: 'WRITE' | 'READ_HYBRID'; fannedOutCount: number }> {
    const CELEBRITY_THRESHOLD = 5000;
    if (followerIds.length >= CELEBRITY_THRESHOLD) {
      this.logger.log(
        `Author ${authorId} has ${followerIds.length} followers (>= ${CELEBRITY_THRESHOLD}). Using Fan-out on Read strategy for post ${postId}.`,
      );
      return { strategy: 'READ_HYBRID', fannedOutCount: 0 };
    }

    await this.fanoutToFollowers(followerIds, postId);
    return { strategy: 'WRITE', fannedOutCount: followerIds.length };
  }

  // Invalidates Redis feed cache for a user.
  async invalidateUserFeedCache(profileId: string): Promise<void> {
    try {
      const key = `user:${profileId}:inbox`;
      await this.redisClient.del(key, `${key}:of`);
      this.logger.debug(`Invalidated feed inbox cache for user ${profileId}`);
    } catch (error) {
      this.logger.error(
        `Failed to invalidate feed cache for user ${profileId}: ${error}`,
      );
    }
  }

  // Gets the total count of posts in the user's inbox.
  // Returns number on success, or null if Redis is unavailable/fails.
  async getInboxCount(profileId: string): Promise<number | null> {
    const key = `user:${profileId}:inbox`;
    try {
      const count = await this.redisClient.zcard(key);
      return count;
    } catch (error) {
      this.logger.error(
        `Error getting inbox count for user ${profileId}: ${error}`,
      );
      return null;
    }
  }

  // Reconstructs the user's feed inbox from canonical database state.
  // Fetches the most recent posts `where` names, the ones the feed may show
  // the Profile, and repopulates the Redis Sorted Set.
  async rebuildInbox(
    profileId: string,
    where: () => Promise<Prisma.PostWhereInput>,
  ): Promise<number> {
    try {
      // 1. Purge existing derived state
      await this.invalidateUserFeedCache(profileId);

      // 2. Query the posts the feed shows this Profile, newest first. Whom it
      // follows is noted before they are read, so that someone followed
      // meanwhile has it made again.
      const madeFor = await this.followedMark(profileId);
      const recentPosts = await this.prisma.post.findMany({
        where: await where(),
        select: { id: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: this.INBOX_LIMIT,
      });

      // 3. Repopulate Redis ZSET in pipeline
      const key = `user:${profileId}:inbox`;
      const pipeline = this.redisClient.pipeline();
      for (const post of recentPosts) {
        pipeline.zadd(key, post.createdAt.getTime(), post.id);
      }
      pipeline.set(`${key}:of`, madeFor);
      await pipeline.exec();

      this.logger.debug(
        `Successfully rebuilt inbox for profile ${profileId} with ${recentPosts.length} posts.`,
      );
      return recentPosts.length;
    } catch (error) {
      this.logger.error(
        `Error rebuilding inbox for profile ${profileId}: ${error}`,
      );
      return 0;
    }
  }

  // Purges all Redis derived inbox state when a user account is hard-deleted.
  @OnEvent(USER_HARD_DELETED_EVENT)
  async handleUserHardDeleted(event: UserHardDeletedEvent): Promise<void> {
    if (!event.profileIds || event.profileIds.length === 0) return;
    for (const profileId of event.profileIds) {
      await this.invalidateUserFeedCache(profileId);
    }
    this.logger.log(
      `Purged feed inbox caches for hard-deleted user ${event.userId} (profiles: ${event.profileIds.join(', ')})`,
    );
  }
}
