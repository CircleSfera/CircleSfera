import { Test, type TestingModule } from '@nestjs/testing';
import { UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PushService } from '../../push/push.service.js';
import { NotificationsProcessor } from './notifications.processor.js';

describe('NotificationsProcessor', () => {
  let processor: NotificationsProcessor;

  const mockPrismaService = {
    notification: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    profile: { findMany: vi.fn().mockResolvedValue([]) },
    block: { findMany: vi.fn().mockResolvedValue([]) },
  };

  const mockPushService = {
    sendNotification: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: PushService, useValue: mockPushService },
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  it('should be defined', () => {
    expect(processor).toBeDefined();
  });

  describe('process', () => {
    it('routes send-digest-push job', async () => {
      const spy = vi
        .spyOn(processor, 'sendDigestPushNotifications')
        .mockResolvedValueOnce(undefined);

      await processor.process({ name: 'send-digest-push' } as any);
      expect(spy).toHaveBeenCalled();
    });

    it('routes cleanup-old-notifications job', async () => {
      const spy = vi
        .spyOn(processor, 'cleanupOldNotifications')
        .mockResolvedValueOnce({ readCount: 1, oldCount: 2 } as any);

      const res = await processor.process({
        name: 'cleanup-old-notifications',
      } as any);
      expect(spy).toHaveBeenCalled();
      expect(res).toEqual({ readCount: 1, oldCount: 2 });
    });

    it('throws UnrecoverableError on unknown job name', async () => {
      await expect(
        processor.process({ name: 'unknown-job' } as any),
      ).rejects.toThrow(UnrecoverableError);
    });
  });

  describe('sendDigestPushNotifications', () => {
    it('returns early when there are no recent unread notifications', async () => {
      mockPrismaService.notification.findMany.mockResolvedValueOnce([]);

      await processor.sendDigestPushNotifications();
      expect(mockPushService.sendNotification).not.toHaveBeenCalled();
    });

    it('groups notifications by recipient and sends each digest in the account language', async () => {
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { id: 'user-multi', user: { locale: 'en' } },
      ]);
      mockPrismaService.notification.findMany.mockResolvedValueOnce([
        { id: 'n1', recipientId: 'user-single', type: 'LIKE' },
        { id: 'n2', recipientId: 'user-multi', type: 'LIKE' },
        { id: 'n3', recipientId: 'user-multi', type: 'COMMENT_LIKE' },
      ]);
      mockPushService.sendNotification
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('Push failure'));

      await processor.sendDigestPushNotifications();

      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'user-single',
        // No language on record: the default (Spanish).
        expect.objectContaining({
          title: 'Nueva actividad',
          body: 'Tienes 1 interacción nueva en tus publicaciones.',
        }),
        // The digest gathers likes: their switch decides.
        'likes',
      );
      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'user-multi',
        expect.objectContaining({
          title: 'New activity',
          body: 'You have 2 new interactions on your posts.',
        }),
        'likes',
      );
    });
  });

  describe('a digest across a block', () => {
    it('leaves out likes from a Profile blocked either way, also blocked after the like', async () => {
      mockPrismaService.notification.findMany.mockResolvedValueOnce([
        { id: 'n1', recipientId: 'me', senderId: 'blocked', type: 'LIKE' },
        { id: 'n2', recipientId: 'me', senderId: 'blocker', type: 'LIKE' },
        { id: 'n3', recipientId: 'me', senderId: 'friend', type: 'LIKE' },
        { id: 'n4', recipientId: 'me', senderId: null, type: 'LIKE' },
      ]);
      mockPrismaService.block.findMany.mockResolvedValueOnce([
        { blockerId: 'me', blockedId: 'blocked' },
        { blockerId: 'blocker', blockedId: 'me' },
      ]);
      mockPushService.sendNotification.mockResolvedValueOnce(undefined);

      await processor.sendDigestPushNotifications();

      expect(mockPrismaService.block.findMany).toHaveBeenCalledWith({
        where: {
          OR: [{ blockerId: { in: ['me'] } }, { blockedId: { in: ['me'] } }],
        },
        select: { blockerId: true, blockedId: true },
      });
      expect(mockPushService.sendNotification).toHaveBeenCalledWith(
        'me',
        expect.objectContaining({
          body: 'Tienes 2 interacciones nuevas en tus publicaciones.',
        }),
        'likes',
      );
    });

    it('sends nothing when every like comes from a blocked Profile', async () => {
      mockPrismaService.notification.findMany.mockResolvedValueOnce([
        { id: 'n1', recipientId: 'me', senderId: 'blocked', type: 'LIKE' },
      ]);
      mockPrismaService.block.findMany.mockResolvedValueOnce([
        { blockerId: 'me', blockedId: 'blocked' },
      ]);

      await processor.sendDigestPushNotifications();

      expect(mockPushService.sendNotification).not.toHaveBeenCalled();
    });
  });

  describe('cleanupOldNotifications', () => {
    it('deletes read and old notifications and returns counts', async () => {
      mockPrismaService.notification.deleteMany
        .mockResolvedValueOnce({ count: 5 })
        .mockResolvedValueOnce({ count: 2 });

      const res = await processor.cleanupOldNotifications();
      expect(res).toEqual({ readCount: 5, oldCount: 2 });
      expect(mockPrismaService.notification.deleteMany).toHaveBeenCalledTimes(
        2,
      );
    });

    it('keeps a read notification for the 90 days the Privacy Policy states', async () => {
      const now = new Date('2026-12-08T00:00:00Z').getTime();
      vi.spyOn(Date, 'now').mockReturnValue(now);
      mockPrismaService.notification.deleteMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 });

      await processor.cleanupOldNotifications();

      const [read] = mockPrismaService.notification.deleteMany.mock.calls[0];
      expect(read.where).toEqual({
        read: true,
        createdAt: { lt: new Date(now - 90 * 24 * 60 * 60 * 1000) },
      });
      vi.mocked(Date.now).mockRestore();
    });

    it('rethrows when database deletion fails', async () => {
      mockPrismaService.notification.deleteMany.mockRejectedValueOnce(
        new Error('DB connection lost'),
      );

      await expect(processor.cleanupOldNotifications()).rejects.toThrow(
        'DB connection lost',
      );
    });
  });
});
