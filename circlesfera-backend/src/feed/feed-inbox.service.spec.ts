import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { UserHardDeletedEvent } from '../users/events/user-hard-deleted.event.js';
import { FeedInboxService } from './feed-inbox.service.js';

describe('FeedInboxService', () => {
  let service: FeedInboxService;

  const mockPrismaService = {
    follow: {
      findMany: vi.fn(),
    },
    post: {
      findMany: vi.fn(),
    },
    $queryRaw: vi.fn().mockResolvedValue([{ mark: 'those-followed' }]),
  };

  const mockPipeline = {
    zadd: vi.fn().mockReturnThis(),
    zremrangebyrank: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    exec: vi.fn().mockResolvedValue([]),
  };

  const mockRedisClient = {
    pipeline: vi.fn(() => mockPipeline),
    zrevrange: vi.fn(),
    zcard: vi.fn(),
    get: vi.fn(),
    llen: vi.fn(),
    del: vi.fn().mockResolvedValue(1),
    disconnect: vi.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FeedInboxService,
        { provide: REDIS_CLIENT, useValue: mockRedisClient },
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<FeedInboxService>(FeedInboxService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('fanoutToFollowers', () => {
    it('should return early if followerIds is empty', async () => {
      await expect(
        service.fanoutToFollowers([], 'post-1'),
      ).resolves.not.toThrow();
    });

    it('fans out to followers via pipeline and logs completion', async () => {
      await service.fanoutToFollowers(['user-1', 'user-2'], 'post-1');
      expect(mockRedisClient.pipeline).toHaveBeenCalled();
      expect(mockPipeline.zadd).toHaveBeenCalledTimes(2);
      expect(mockPipeline.exec).toHaveBeenCalled();
    });

    it('rethrows error when pipeline.exec fails', async () => {
      mockPipeline.exec.mockRejectedValueOnce(new Error('pipeline error'));
      await expect(
        service.fanoutToFollowers(['user-1'], 'post-1'),
      ).rejects.toThrow('pipeline error');
    });
  });

  describe('getInbox (REDIS-002 Failure Distinction)', () => {
    it('should return null when Redis throws an error instead of masquerading as empty', async () => {
      mockRedisClient.zrevrange.mockRejectedValueOnce(
        new Error('Redis connection lost'),
      );

      const inbox = await service.getInbox('user-1', 0, 10);
      expect(inbox).toBeNull();
    });

    it('should return post IDs from Redis sorted set when connected', async () => {
      mockRedisClient.zrevrange.mockResolvedValueOnce(['post-1', 'post-2']);

      const inbox = await service.getInbox('user-1', 0, 10);
      expect(inbox).toEqual(['post-1', 'post-2']);
      expect(mockRedisClient.zrevrange).toHaveBeenCalledWith(
        'user:user-1:inbox',
        0,
        9,
      );
    });

    it('should return empty array when inbox is genuinely empty', async () => {
      mockRedisClient.zrevrange.mockResolvedValueOnce([]);

      const inbox = await service.getInbox('user-1', 0, 10);
      expect(inbox).toEqual([]);
    });
  });

  describe('isInboxEmpty (REDIS-001 ZCARD & REDIS-002 Observable Failure)', () => {
    it('should call zcard (not llen) on the sorted set and return true when 0 (REDIS-001)', async () => {
      mockRedisClient.zcard.mockResolvedValueOnce(0);

      const empty = await service.isInboxEmpty('user-1');

      expect(empty).toBe(true);
      expect(mockRedisClient.zcard).toHaveBeenCalledWith('user:user-1:inbox');
      expect(mockRedisClient.llen).not.toHaveBeenCalled();
    });

    it('should call zcard and return false when inbox has items', async () => {
      mockRedisClient.zcard.mockResolvedValueOnce(5);

      const empty = await service.isInboxEmpty('user-1');

      expect(empty).toBe(false);
      expect(mockRedisClient.zcard).toHaveBeenCalledWith('user:user-1:inbox');
    });

    it('should rethrow error when zcard fails (REDIS-002)', async () => {
      mockRedisClient.zcard.mockRejectedValueOnce(
        new Error('CLUSTERDOWN Hash slot not served'),
      );

      await expect(service.isInboxEmpty('user-1')).rejects.toThrow(
        'CLUSTERDOWN Hash slot not served',
      );
    });
  });

  describe('getInboxCount (REDIS-002)', () => {
    it('should return null when zcard throws error', async () => {
      mockRedisClient.zcard.mockRejectedValueOnce(new Error('Timeout'));

      const count = await service.getInboxCount('user-1');
      expect(count).toBeNull();
    });

    it('should return count on success', async () => {
      mockRedisClient.zcard.mockResolvedValueOnce(42);

      const count = await service.getInboxCount('user-1');
      expect(count).toBe(42);
    });
  });

  describe('fanoutHybrid', () => {
    it('should use READ_HYBRID strategy for celebrity creators with >= 5000 followers', async () => {
      const followers = Array.from({ length: 5000 }, (_, i) => `follower-${i}`);
      const result = await service.fanoutHybrid(
        'star-user',
        followers,
        'post-celebrity-1',
      );
      expect(result.strategy).toBe('READ_HYBRID');
      expect(result.fannedOutCount).toBe(0);
    });

    it('should use WRITE strategy for standard creators with < 5000 followers', async () => {
      const followers = ['user-1', 'user-2'];
      const result = await service.fanoutHybrid(
        'normal-user',
        followers,
        'post-1',
      );
      expect(result.strategy).toBe('WRITE');
    });
  });

  describe('invalidateUserFeedCache (Deletion Semantics)', () => {
    it('should delete user inbox key from Redis', async () => {
      await service.invalidateUserFeedCache('profile-123');

      expect(mockRedisClient.del).toHaveBeenCalledWith(
        'user:profile-123:inbox',
        'user:profile-123:inbox:of',
      );
    });

    it('catches and logs error when del fails', async () => {
      mockRedisClient.del.mockRejectedValueOnce(new Error('del failed'));
      await expect(
        service.invalidateUserFeedCache('user-1'),
      ).resolves.not.toThrow();
    });
  });

  describe('rebuildInbox (Rebuild Semantics)', () => {
    const canonical = { profileId: { in: ['creator-A', 'creator-B'] } };
    const where = async () => canonical;

    it('returns 0 when there is nothing to show', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);

      const count = await service.rebuildInbox('viewer-empty', where);
      expect(count).toBe(0);
    });

    it('catches error and returns 0 when rebuild throws', async () => {
      mockPrismaService.post.findMany.mockRejectedValueOnce(
        new Error('DB crash'),
      );

      const count = await service.rebuildInbox('viewer-err', where);
      expect(count).toBe(0);
    });

    it('should query canonical DB posts from followed profiles and populate Redis ZSET', async () => {
      const now = new Date();
      const earlier = new Date(now.getTime() - 60000);
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        { id: 'post-1', createdAt: now },
        { id: 'post-2', createdAt: earlier },
      ]);

      const count = await service.rebuildInbox('viewer-1', where);

      expect(count).toBe(2);
      // 1. Invalidates existing inbox
      expect(mockRedisClient.del).toHaveBeenCalledWith(
        'user:viewer-1:inbox',
        'user:viewer-1:inbox:of',
      );

      // 2. Queries the posts it was asked for
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith({
        where: canonical,
        select: { id: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 1000,
      });

      // 3. Pipelined zadd
      expect(mockPipeline.zadd).toHaveBeenCalledWith(
        'user:viewer-1:inbox',
        now.getTime(),
        'post-1',
      );
      expect(mockPipeline.zadd).toHaveBeenCalledWith(
        'user:viewer-1:inbox',
        earlier.getTime(),
        'post-2',
      );
      expect(mockPipeline.exec).toHaveBeenCalledOnce();
      // 4. Notes whose posts it was made of
      expect(mockPipeline.set).toHaveBeenCalledWith(
        'user:viewer-1:inbox:of',
        'those-followed',
      );
    });

    it('notes whom the Profile follows before reading their posts', async () => {
      const steps: string[] = [];
      mockPrismaService.$queryRaw.mockImplementationOnce(async () => {
        steps.push('follows');
        return [{ mark: null }];
      });
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);

      await service.rebuildInbox('viewer-1', async () => {
        steps.push('posts');
        return canonical;
      });

      expect(steps).toEqual(['follows', 'posts']);
      // One that follows nobody has its inbox made too, empty.
      expect(mockPipeline.set).toHaveBeenCalledWith(
        'user:viewer-1:inbox:of',
        'none',
      );
    });
  });

  describe('isOfThoseFollowed', () => {
    it.each([
      ['those-followed', true],
      ['those-followed-before', false],
      [null, false],
    ])(
      'compares what it was made of (%s) with whom it follows now',
      async (madeFor, expected) => {
        mockRedisClient.get.mockResolvedValueOnce(madeFor);
        expect(await service.isOfThoseFollowed('viewer-1')).toBe(expected);
        expect(mockRedisClient.get).toHaveBeenCalledWith(
          'user:viewer-1:inbox:of',
        );
      },
    );

    it('has nothing made again while Redis fails', async () => {
      mockRedisClient.get.mockRejectedValueOnce(new Error('down'));
      expect(await service.isOfThoseFollowed('viewer-1')).toBe(true);
    });
  });

  describe('handleUserHardDeleted (Hard Deletion Event)', () => {
    it('should purge inboxes for all profiles of the hard-deleted user', async () => {
      const event = new UserHardDeletedEvent({
        userId: 'user-to-delete',
        profileIds: ['profile-main', 'profile-secondary'],
        mediaUrls: [],
      });

      await service.handleUserHardDeleted(event);

      expect(mockRedisClient.del).toHaveBeenCalledWith(
        'user:profile-main:inbox',
        'user:profile-main:inbox:of',
      );
      expect(mockRedisClient.del).toHaveBeenCalledWith(
        'user:profile-secondary:inbox',
        'user:profile-secondary:inbox:of',
      );
    });

    it('should safely handle events with no profileIds', async () => {
      const event = new UserHardDeletedEvent({
        userId: 'user-to-delete',
        profileIds: [],
        mediaUrls: [],
      });

      await service.handleUserHardDeleted(event);
      expect(mockRedisClient.del).not.toHaveBeenCalled();
    });
  });
});
