import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { PushService } from '../push/push.service.js';
import {
  LINKS_TO_SHOWN_CONTENT,
  NotificationsService,
  shownInInbox,
} from './notifications.service.js';

describe('NotificationsService', () => {
  let service: NotificationsService;

  const recipientPush = { on: true };
  const mockPrismaService = {
    user: { findMany: vi.fn().mockResolvedValue([]) },
    notification: {
      findMany: vi.fn(),
      count: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    userSettings: {
      findFirst: vi.fn().mockResolvedValue({ pushNotifications: true }),
    },
    block: { findFirst: vi.fn().mockResolvedValue(null) },
    post: { findMany: vi.fn() },
    appeal: { findMany: vi.fn() },
    // Recipient account language and the sender's username; and, when the
    // push switch is asked for, the one of the Profile that receives.
    profile: {
      findUnique: vi.fn(
        async (args?: {
          select?: Record<string, unknown>;
        }): Promise<Record<string, unknown>> =>
          args?.select?.pushNotifications
            ? { pushNotifications: recipientPush.on }
            : { username: 'Alice', user: { locale: 'es' } },
      ),
    },
  };

  const mockEventEmitter = {
    emit: vi.fn(),
  };

  const mockPushService = {
    sendNotification: vi.fn().mockResolvedValue(true),
    sendPushNotification: vi.fn().mockResolvedValue(true),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: PushService, useValue: mockPushService },
      ],
    }).compile();

    service = module.get<NotificationsService>(NotificationsService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('notices in the recipient language', () => {
    it('writes the notice and its push in the language of the recipient account', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        user: { locale: 'en' },
      });
      mockPrismaService.notification.create.mockImplementationOnce(
        async ({ data }: { data: object }) => ({ id: 'n-1', ...data }),
      );

      await service.create({
        recipientId: 'p-1',
        senderId: 'p-2',
        type: 'FOLLOW' as never,
        notice: { key: 'followed' },
      });

      expect(mockPrismaService.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ content: 'started following you' }),
        }),
      );
      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'p-1',
        expect.objectContaining({ body: 'started following you' }),
        'follows',
      );
    });

    it('opens the list of notices from the push of one nobody sent', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.notification.create.mockImplementationOnce(
        async ({ data }: { data: object }) => ({
          id: 'n-3',
          ...data,
          sender: null,
        }),
      );
      await service.create({
        recipientId: 'p-1',
        type: 'PAYMENT',
        notice: { key: 'promotion_not_shown', reason: 'PAID_ONCE_ENDED' },
        targetType: 'promotion_not_shown',
        targetId: 'promo-1',
      });
      expect(mockPushService.sendNotification).toHaveBeenLastCalledWith(
        'p-1',
        expect.objectContaining({
          data: expect.objectContaining({ url: '/notifications' }),
        }),
        null,
      );
    });

    it('uses the default language when the recipient cannot be read', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.profile.findUnique.mockRejectedValueOnce(
        new Error('db down'),
      );
      mockPrismaService.notification.create.mockImplementationOnce(
        async ({ data }: { data: object }) => ({ id: 'n-2', ...data }),
      );

      await service.create({
        recipientId: 'p-1',
        type: 'FOLLOW' as never,
        notice: { key: 'followed' },
      });

      expect(mockPrismaService.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ content: 'ha empezado a seguirte' }),
        }),
      );
    });
  });

  describe('findAll', () => {
    it('should return paginated user notifications', async () => {
      mockPrismaService.notification.findMany.mockResolvedValue([
        { id: 'notif-1', recipientId: 'user-1', read: false },
      ]);
      mockPrismaService.notification.count.mockResolvedValue(1);

      const result = await service.findAll('user-1', { page: 1, limit: 10 });
      expect(result.data).toHaveLength(1);
      expect(result.meta.total).toBe(1);
      expect(mockPrismaService.post.findMany).not.toHaveBeenCalled();
    });

    it.each([
      ['comments', ['COMMENT', 'MENTION']],
      ['follows', ['FOLLOW', 'FOLLOW_REQUEST', 'FOLLOW_ACCEPTED']],
      ['likes', ['LIKE', 'COMMENT_LIKE']],
    ] as const)(
      'lists only the %s kind, and counts only it',
      async (kind, types) => {
        mockPrismaService.notification.findMany.mockResolvedValue([]);
        mockPrismaService.notification.count.mockResolvedValue(0);

        await service.findAll('user-1', { page: 2, limit: 20, kind });

        const expected = {
          ...shownInInbox('user-1'),
          type: { in: [...types] },
        };
        expect(mockPrismaService.notification.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expected, skip: 20, take: 20 }),
        );
        expect(mockPrismaService.notification.count).toHaveBeenCalledWith({
          where: expected,
        });
      },
    );

    it('leaves out of a grouped row the one before when a block stands between them', async () => {
      mockPrismaService.notification.findMany.mockResolvedValue([
        {
          id: 'row-1',
          type: 'LIKE',
          senderId: 'bea',
          previousSenderId: 'blocked',
          previousSender: { id: 'blocked', username: 'blocked' },
          othersCount: 3,
        },
        {
          id: 'row-2',
          type: 'FOLLOW',
          senderId: 'cai',
          previousSenderId: 'dan',
          previousSender: { id: 'dan', username: 'dan' },
          othersCount: 1,
        },
      ]);
      mockPrismaService.notification.count.mockResolvedValue(2);
      (mockPrismaService.block as Record<string, unknown>).findMany = vi
        .fn()
        .mockResolvedValue([{ blockerId: 'blocked', blockedId: 'user-1' }]);

      const result = await service.findAll('user-1', { page: 1, limit: 20 });

      expect(result.data[0]).toEqual(
        expect.objectContaining({
          previousSenderId: null,
          previousSender: null,
          othersCount: 3,
        }),
      );
      expect(result.data[1]).toEqual(
        expect.objectContaining({ previousSenderId: 'dan' }),
      );
    });

    it('leaves the type free for all', async () => {
      mockPrismaService.notification.findMany.mockResolvedValue([]);
      mockPrismaService.notification.count.mockResolvedValue(0);

      await service.findAll('user-1', { page: 1, limit: 20, kind: 'all' });

      expect(mockPrismaService.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: shownInInbox('user-1') }),
      );
    });

    it('says which removed posts can still be appealed from their notice', async () => {
      vi.useFakeTimers({ now: new Date('2026-10-27T12:00:00.000Z') });
      const removedAt = new Date('2026-10-01T00:00:00.000Z');
      const notice = (
        id: string,
        targetType: string | null,
        targetId = id,
      ) => ({
        id: `n-${id}`,
        type: 'MODERATION',
        targetType,
        targetId,
      });
      mockPrismaService.notification.findMany.mockResolvedValue([
        notice('open', 'post_removed'),
        notice('appealed', 'post_removed'),
        notice('appealed-before', 'post_removed'),
        notice('late', 'post_removed'),
        notice('restored', 'post_removed'),
        notice('erased', 'post_removed'),
        notice('story', 'story_removed'),
        notice('comment', 'comment_removed'),
        notice('like', null),
      ]);
      mockPrismaService.notification.count.mockResolvedValue(9);
      const removed = { moderationStatus: 'REMOVED', moderatedAt: removedAt };
      mockPrismaService.post.findMany.mockResolvedValue([
        { id: 'open', ...removed },
        { id: 'appealed', ...removed },
        { id: 'appealed-before', ...removed },
        {
          id: 'late',
          moderationStatus: 'REMOVED',
          moderatedAt: new Date('2026-04-01T00:00:00.000Z'),
        },
        { id: 'restored', moderationStatus: 'VISIBLE', moderatedAt: removedAt },
        { id: 'no-date', moderationStatus: 'REMOVED', moderatedAt: null },
      ]);
      mockPrismaService.appeal.findMany.mockResolvedValue([
        { targetId: 'appealed', createdAt: new Date('2026-10-02') },
        // An appeal of an earlier removal does not count for this one.
        { targetId: 'appealed-before', createdAt: new Date('2026-09-01') },
      ]);

      try {
        const result = await service.findAll('user-1', { page: 1, limit: 20 });
        expect(
          result.data.map((n) => [
            n.id,
            (n as { appealable?: boolean }).appealable,
          ]),
        ).toEqual([
          ['n-open', true],
          ['n-appealed', false],
          ['n-appealed-before', true],
          ['n-late', false],
          ['n-restored', false],
          ['n-erased', false],
          ['n-story', false],
          ['n-comment', false],
          ['n-like', undefined],
        ]);
        expect(mockPrismaService.post.findMany).toHaveBeenCalledWith({
          where: {
            id: {
              in: [
                'open',
                'appealed',
                'appealed-before',
                'late',
                'restored',
                'erased',
              ],
            },
          },
          select: { id: true, moderationStatus: true, moderatedAt: true },
        });
        expect(mockPrismaService.appeal.findMany).toHaveBeenCalledWith({
          where: {
            targetType: 'POST_REMOVAL',
            targetId: { in: expect.any(Array) },
          },
          select: { targetId: true, createdAt: true },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('a removed story or comment is never appealable, and no post is looked up', async () => {
      mockPrismaService.notification.findMany.mockResolvedValue([
        { id: 'n-1', targetType: 'story_removed', targetId: 's-1' },
        { id: 'n-2', targetType: 'post_removed', targetId: null },
      ]);
      mockPrismaService.notification.count.mockResolvedValue(2);

      const result = await service.findAll('user-1', { page: 1, limit: 10 });
      expect(result.data).toEqual([
        {
          id: 'n-1',
          targetType: 'story_removed',
          targetId: 's-1',
          appealable: false,
        },
        {
          id: 'n-2',
          targetType: 'post_removed',
          targetId: null,
          appealable: false,
        },
      ]);
      expect(mockPrismaService.post.findMany).not.toHaveBeenCalled();
      expect(mockPrismaService.appeal.findMany).not.toHaveBeenCalled();
    });
  });

  describe('markAsRead', () => {
    it('should return null if notification does not exist or recipient mismatch', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValue(null);

      const result = await service.markAsRead('invalid-notif', 'user-1');
      expect(result).toBeNull();
    });

    it('should mark notification as read if it belongs to user', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValue({
        id: 'notif-1',
        recipientId: 'user-1',
        read: false,
      });
      mockPrismaService.notification.update.mockResolvedValue({
        id: 'notif-1',
        read: true,
      });

      const result = await service.markAsRead('notif-1', 'user-1');
      expect(mockPrismaService.notification.update).toHaveBeenCalledWith({
        where: { id: 'notif-1' },
        data: { read: true },
      });
      expect(result).toHaveProperty('read', true);
    });
  });

  describe('markAllAsRead', () => {
    it('should update all unread notifications for recipient', async () => {
      mockPrismaService.notification.updateMany.mockResolvedValue({ count: 5 });

      await service.markAllAsRead('user-1');
      expect(mockPrismaService.notification.updateMany).toHaveBeenCalledWith({
        where: { recipientId: 'user-1', read: false },
        data: { read: true },
      });
    });
  });

  describe('getUnreadCount', () => {
    it('returns unread count for profile', async () => {
      mockPrismaService.notification.count.mockResolvedValueOnce(3);

      const result = await service.getUnreadCount('user-1');
      expect(result).toEqual({ count: 3 });
      expect(mockPrismaService.notification.count).toHaveBeenCalledWith({
        where: { ...shownInInbox('user-1'), read: false },
      });
    });

    it('leaves out notifications from a Profile blocked either way, also older ones, but not moderation notices or system ones', () => {
      expect(shownInInbox('me')).toEqual({
        recipientId: 'me',
        AND: [
          LINKS_TO_SHOWN_CONTENT,
          {
            OR: [
              { type: 'MODERATION' },
              { senderId: null },
              {
                sender: {
                  blockedBy: { none: { blockerId: 'me' } },
                  blocking: { none: { blockedId: 'me' } },
                },
              },
            ],
          },
        ],
      });
    });

    it('leaves out what links to removed or deleted content, but not the notices of the decision', () => {
      expect(LINKS_TO_SHOWN_CONTENT).toEqual({
        OR: [
          { type: 'MODERATION' },
          {
            NOT: [
              { post: { moderationStatus: 'REMOVED' } },
              { story: { moderationStatus: 'REMOVED' } },
              { post: { deletedAt: { not: null } } },
              { story: { deletedAt: { not: null } } },
            ],
          },
        ],
      });
    });
  });

  describe('create and real-time event decoupling', () => {
    it('never notifies across a block, in either direction', async () => {
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });

      const result = await service.create({
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'MENTION' as never,
        content: 'mentioned you in a post',
      });

      expect(result).toBeNull();
      expect(mockPrismaService.notification.create).not.toHaveBeenCalled();
    });

    it('should emit notification.dispatched domain event instead of calling AppGateway directly', async () => {
      const createdNotification = {
        id: 'notif-100',
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'FOLLOW',
        content: 'started following you',
        postId: null,
      };

      mockPrismaService.notification.findFirst.mockResolvedValue(null);
      mockPrismaService.notification.create.mockResolvedValue(
        createdNotification,
      );

      await service.create({
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'FOLLOW' as any,
        content: 'started following you',
      });

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'notification.dispatched',
        {
          recipientId: 'user-1',
          notification: createdNotification,
        },
      );
    });

    it('keeps a mention and a tag of the same post apart when checking for a repeat', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValue(null);
      mockPrismaService.notification.create.mockResolvedValue({ id: 'n' });

      await service.create({
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'MENTION' as any,
        content: 'wants to tag you in a post',
        postId: 'post-1',
        targetType: 'tag_pending',
        targetId: 'post-1',
      });

      expect(mockPrismaService.notification.findFirst).toHaveBeenLastCalledWith(
        {
          where: expect.objectContaining({
            type: 'MENTION',
            postId: 'post-1',
            targetType: 'tag_pending',
            targetId: 'post-1',
          }),
        },
      );
    });

    it('aggregates unread LIKE notifications from multiple senders on same post', async () => {
      const existingUnread = {
        id: 'notif-like-1',
        recipientId: 'user-1',
        senderId: 'user-old',
        type: 'LIKE',
        postId: 'post-1',
        read: false,
      };

      mockPrismaService.notification.findFirst.mockResolvedValueOnce(
        existingUnread,
      );
      mockPrismaService.notification.update.mockResolvedValueOnce({
        ...existingUnread,
        senderId: 'user-new',
        content: 'A Alice y a otras personas les ha gustado tu publicación',
      });

      const res = await service.create({
        recipientId: 'user-1',
        senderId: 'user-new',
        type: 'LIKE' as any,
        content: 'Alice liked your post',
        postId: 'post-1',
      });

      expect(res).toBeDefined();
      expect(mockPrismaService.notification.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'notif-like-1' },
          data: expect.objectContaining({
            content: 'A Alice y a otras personas les ha gustado tu publicación',
          }),
        }),
      );
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'notification.dispatched',
        expect.anything(),
      );
    });

    it('aggregates unread COMMENT_LIKE notifications from multiple senders', async () => {
      const existingUnread = {
        id: 'notif-comment-like-1',
        recipientId: 'user-1',
        senderId: 'user-old',
        type: 'COMMENT_LIKE',
        postId: 'post-1',
        read: false,
      };

      mockPrismaService.notification.findFirst.mockResolvedValueOnce(
        existingUnread,
      );
      mockPrismaService.notification.update.mockResolvedValueOnce({
        ...existingUnread,
        senderId: 'user-new',
        content: 'A Alice y a otras personas les ha gustado tu comentario',
      });

      const res = await service.create({
        recipientId: 'user-1',
        senderId: 'user-new',
        type: 'COMMENT_LIKE' as any,
        content: 'Bob liked your comment',
        postId: 'post-1',
      });

      expect(res).toBeDefined();
      expect(mockPrismaService.notification.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            content: 'A Alice y a otras personas les ha gustado tu comentario',
          }),
        }),
      );
    });

    it('returns existing unread notification without updating if same sender likes again', async () => {
      const existingUnread = {
        id: 'notif-same',
        recipientId: 'user-1',
        senderId: 'same-user',
        type: 'LIKE',
        postId: 'post-1',
        read: false,
      };

      mockPrismaService.notification.findFirst.mockResolvedValueOnce(
        existingUnread,
      );

      const res = await service.create({
        recipientId: 'user-1',
        senderId: 'same-user',
        type: 'LIKE' as any,
        content: 'Like',
        postId: 'post-1',
      });

      expect(res).toEqual(existingUnread);
      expect(mockPrismaService.notification.update).not.toHaveBeenCalled();
    });

    it('groups a like with the row it joins: the one before, and one more', async () => {
      vi.useFakeTimers({ now: new Date('2026-11-09T12:00:00.000Z') });
      mockPrismaService.notification.findFirst.mockResolvedValueOnce({
        id: 'row-1',
        recipientId: 'user-1',
        senderId: 'ana',
        previousSenderId: null,
        type: 'LIKE',
        postId: 'post-1',
        read: false,
      });
      mockPrismaService.notification.update.mockResolvedValueOnce({
        id: 'row-1',
      });

      await service.create({
        recipientId: 'user-1',
        senderId: 'bea',
        type: 'LIKE' as never,
        postId: 'post-1',
      });

      expect(mockPrismaService.notification.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            type: 'LIKE',
            postId: 'post-1',
            read: false,
            createdAt: { gte: new Date('2026-11-08T12:00:00.000Z') },
          }),
        }),
      );
      expect(mockPrismaService.notification.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            senderId: 'bea',
            previousSenderId: 'ana',
            othersCount: { increment: 1 },
          }),
        }),
      );
      expect(mockPushService.sendNotification).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('groups new followers of the last day in one row, with no second push', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValueOnce({
        id: 'row-f',
        recipientId: 'user-1',
        senderId: 'ana',
        previousSenderId: null,
        type: 'FOLLOW',
        postId: null,
        read: false,
      });
      mockPrismaService.notification.update.mockResolvedValueOnce({
        id: 'row-f',
      });

      await service.create({
        recipientId: 'user-1',
        senderId: 'bea',
        type: 'FOLLOW' as never,
        notice: { key: 'followed' },
      });

      expect(mockPrismaService.notification.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ type: 'FOLLOW', postId: null }),
        }),
      );
      expect(mockPrismaService.notification.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            senderId: 'bea',
            previousSenderId: 'ana',
            othersCount: { increment: 1 },
          }),
        }),
      );
      expect(mockPrismaService.notification.create).not.toHaveBeenCalled();
      expect(mockPushService.sendNotification).not.toHaveBeenCalled();
    });

    it('changes nothing when the one before in the row comes again', async () => {
      const row = {
        id: 'row-2',
        recipientId: 'user-1',
        senderId: 'bea',
        previousSenderId: 'ana',
        type: 'FOLLOW',
        postId: null,
        read: false,
      };
      mockPrismaService.notification.findFirst.mockResolvedValueOnce(row);

      const res = await service.create({
        recipientId: 'user-1',
        senderId: 'ana',
        type: 'FOLLOW' as never,
        notice: { key: 'followed' },
      });

      expect(res).toEqual(row);
      expect(mockPrismaService.notification.update).not.toHaveBeenCalled();
    });

    it('returns existing non-batchable notification if created within one minute', async () => {
      const existing = {
        id: 'notif-recent',
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'FOLLOW',
      };

      mockPrismaService.notification.findFirst.mockResolvedValueOnce(existing);

      const res = await service.create({
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'FOLLOW' as any,
        content: 'started following you',
      });

      expect(res).toEqual(existing);
      expect(mockPrismaService.notification.create).not.toHaveBeenCalled();
    });

    it('hands the push to the push service with its group, whose switch it honours', async () => {
      mockPrismaService.notification.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.notification.create.mockResolvedValueOnce({
        id: 'n-no-push',
        recipientId: 'user-1',
        type: 'FOLLOW',
      });

      const res = await service.create({
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'FOLLOW' as any,
        content: 'followed you',
      });

      expect(res).toBeDefined();
      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'user-1',
        expect.anything(),
        'follows',
      );
    });

    it('handles error in push notification gracefully without throwing', async () => {
      const loggerErrorSpy = vi
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => undefined);

      mockPrismaService.notification.findFirst.mockResolvedValueOnce(null);
      mockPrismaService.notification.create.mockResolvedValueOnce({
        id: 'n-push-err',
        recipientId: 'user-1',
        sender: { username: 'alice' },
        type: 'FOLLOW',
      });
      recipientPush.on = true;
      mockPushService.sendNotification.mockRejectedValueOnce(
        new Error('push provider unreachable'),
      );

      const res = await service.create({
        recipientId: 'user-1',
        senderId: 'user-2',
        type: 'FOLLOW' as any,
        content: 'followed you',
      });

      expect(res).toBeDefined();
      await new Promise((resolve) => setImmediate(resolve));
      expect(loggerErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to send push notification'),
      );
      loggerErrorSpy.mockRestore();
    });

    it('catches and logs top-level creation errors without throwing', async () => {
      mockPrismaService.notification.findFirst.mockRejectedValueOnce(
        new Error('DB failure'),
      );

      await expect(
        service.create({
          recipientId: 'user-1',
          senderId: 'user-2',
          type: 'FOLLOW' as any,
          content: 'test',
        }),
      ).resolves.toBeUndefined();
    });
  });
});
