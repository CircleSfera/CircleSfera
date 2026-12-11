import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { READ_NOTIFICATION_RETENTION_DAYS } from '../../common/constants/data-retention.constants.js';
import { DEFAULT_LOCALE } from '../../common/constants/locale.constants.js';
import {
  getWorkerOptions,
  QUEUE_NAMES,
} from '../../common/constants/queue-policy.constants.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PushService } from '../../push/push.service.js';
import { renderDigest } from '../notice-copy.js';

@Processor(
  QUEUE_NAMES.NOTIFICATIONS_PROCESSING,
  getWorkerOptions(QUEUE_NAMES.NOTIFICATIONS_PROCESSING),
)
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PushService) private readonly pushService: PushService,
  ) {
    super();
  }

  async process(job: Job<any, any, string>): Promise<any> {
    switch (job.name) {
      case 'send-digest-push':
        return this.sendDigestPushNotifications();
      case 'cleanup-old-notifications':
        return this.cleanupOldNotifications();
      default:
        throw new UnrecoverableError(
          `Unknown job name in notifications queue: ${job.name}`,
        );
    }
  }

  // Runs every 15 minutes via BullMQ to aggregate and send a single digest
  // Push notification to users with recent unread batchable notifications.
  async sendDigestPushNotifications() {
    this.logger.log('Starting digest push notification job...');

    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);

    // Find unread notifications created or updated in the last 15 minutes
    // Specific to batchable types (LIKE, COMMENT), excluding un-operational accounts
    const recentUnreadNotifications = await this.prisma.notification.findMany({
      where: {
        read: false,
        createdAt: { gte: fifteenMinutesAgo },
        type: { in: ['LIKE', 'COMMENT_LIKE'] },
        recipient: {
          user: {
            isActive: true,
            isRootBanned: false,
          },
          isAccountBanned: false,
          OR: [
            { suspendedUntil: null },
            { suspendedUntil: { lte: new Date() } },
          ],
        },
      },
      select: {
        recipientId: true,
        senderId: true,
        type: true,
        id: true,
      },
    });

    // As the inbox does, nothing from a Profile blocked either way counts,
    // also when the block came after the notification.
    const blocks = recentUnreadNotifications.length
      ? await this.prisma.block.findMany({
          where: {
            OR: [
              {
                blockerId: {
                  in: [
                    ...new Set(
                      recentUnreadNotifications.map((n) => n.recipientId),
                    ),
                  ],
                },
              },
              {
                blockedId: {
                  in: [
                    ...new Set(
                      recentUnreadNotifications.map((n) => n.recipientId),
                    ),
                  ],
                },
              },
            ],
          },
          select: { blockerId: true, blockedId: true },
        })
      : [];
    const blockedPairs = new Set(
      blocks.flatMap((b) => [
        `${b.blockerId}:${b.blockedId}`,
        `${b.blockedId}:${b.blockerId}`,
      ]),
    );
    const shown = recentUnreadNotifications.filter(
      (n) => !n.senderId || !blockedPairs.has(`${n.recipientId}:${n.senderId}`),
    );

    if (shown.length === 0) {
      return;
    }

    // Group by recipientId
    const notificationsByUser = shown.reduce(
      (acc, notif) => {
        if (!acc[notif.recipientId]) {
          acc[notif.recipientId] = [];
        }
        acc[notif.recipientId].push(notif);
        return acc;
      },
      {} as Record<string, typeof shown>,
    );

    // Send a single digest push per user, in the account's language.
    const recipientIds = Object.keys(notificationsByUser);
    const recipients = await this.prisma.profile.findMany({
      where: { id: { in: recipientIds } },
      select: { id: true, user: { select: { locale: true } } },
    });
    const localeOf = new Map(recipients.map((p) => [p.id, p.user.locale]));
    for (const recipientId of recipientIds) {
      const count = notificationsByUser[recipientId].length;
      if (count > 0) {
        const digest = renderDigest(
          localeOf.get(recipientId) ?? DEFAULT_LOCALE,
          count,
        );

        await this.pushService
          .sendNotification(
            recipientId,
            {
              title: digest.title,
              body: digest.body,
              data: {
                type: 'DIGEST',
                url: '/notifications',
              },
              // The digest gathers likes.
            },
            'likes',
          )
          .catch((err) =>
            this.logger.error(
              `Failed to send digest push to ${recipientId}`,
              err,
            ),
          );
      }
    }

    this.logger.log(
      `Digest push job completed for ${recipientIds.length} users.`,
    );
  }

  // Runs every day at midnight via BullMQ to clean up old notifications
  // And free up database space.
  async cleanupOldNotifications() {
    this.logger.log('Starting old notifications cleanup job...');

    const day = 24 * 60 * 60 * 1000;
    const readCutoff = new Date(
      Date.now() - READ_NOTIFICATION_RETENTION_DAYS * day,
    );
    const ninetyDaysAgo = new Date(Date.now() - 90 * day);

    try {
      // 1. Delete read notifications past the period the Privacy Policy
      // states (section 6), the same one the maintenance purge uses.
      const readDeleted = await this.prisma.notification.deleteMany({
        where: {
          read: true,
          createdAt: { lt: readCutoff },
        },
      });

      // 2. Delete ALL notifications older than 90 days (even if unread)
      const allDeleted = await this.prisma.notification.deleteMany({
        where: {
          createdAt: { lt: ninetyDaysAgo },
        },
      });

      if (readDeleted.count > 0 || allDeleted.count > 0) {
        this.logger.log(
          `Cleaned up ${readDeleted.count} read notifications (>${READ_NOTIFICATION_RETENTION_DAYS}d) and ${allDeleted.count} old notifications (>90d).`,
        );
      }
      return { readCount: readDeleted.count, oldCount: allDeleted.count };
    } catch (error) {
      this.logger.error('Failed to clean up old notifications', error);
      throw error;
    }
  }
}
