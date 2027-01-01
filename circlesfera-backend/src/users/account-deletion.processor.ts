import { InjectQueue, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import { type Job, type Queue, UnrecoverableError } from 'bullmq';
import { FIRST_PROFILE_ORDER } from '../common/utils/user-profile-shape.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import { AccountErasureService } from './account-erasure.service.js';
import { getFinancialAuditRecords } from './data-retention.constants.js';
import {
  USER_HARD_DELETED_EVENT,
  UserHardDeletedEvent,
} from './events/user-hard-deleted.event.js';

@Injectable()
export class AccountDeletionProcessor extends WorkerHost {
  private readonly logger = new Logger(AccountDeletionProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accountErasure: AccountErasureService,
    private readonly stripeSubscriptions: StripeSubscriptionsService,
    private readonly eventEmitter: EventEmitter2,
    @InjectQueue('users-processing') private readonly usersQueue: Queue,
  ) {
    super();
  }

  async process(job: Job<any, any, string>): Promise<any> {
    switch (job.name) {
      case 'clean-expired-accounts':
        return this.cleanExpiredAccounts();
      case 'hard-delete-user':
        return this.hardDeleteUser(job.data?.userId);
      default:
        throw new UnrecoverableError(
          `Unknown job name in AccountDeletionProcessor: ${job.name}`,
        );
    }
  }

  async cleanExpiredAccounts() {
    this.logger.log('Starting daily purge of expired Accounts...');
    try {
      const now = new Date();
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const expiredUsers = await this.prisma.user.findMany({
        where: {
          OR: [
            { scheduledDeletionAt: { not: null, lte: now } },
            {
              scheduledDeletionAt: null,
              deletedAt: { not: null, lt: thirtyDaysAgo },
            },
          ],
        } satisfies Prisma.UserWhereInput,
        select: { id: true },
      });

      let queuedCount = 0;
      for (const user of expiredUsers) {
        // A job kept by its id is not added again: one that failed is tried
        // again, so an erasure that once failed is not left for good.
        const existing = await this.usersQueue.getJob(`delete-${user.id}`);
        if (existing && (await existing.isFailed())) {
          await existing.retry('failed');
          queuedCount++;
          continue;
        }
        await this.usersQueue.add(
          'hard-delete-user',
          { userId: user.id },
          { jobId: `delete-${user.id}` },
        );
        queuedCount++;
      }

      this.logger.log(
        `Queued ${queuedCount} expired user accounts for hard deletion.`,
      );
      return { queuedCount };
    } catch (error) {
      this.logger.error('Failed to purge expired accounts', error);
      throw error;
    }
  }

  async hardDeleteUser(userId: string) {
    if (!userId) {
      throw new UnrecoverableError('Missing userId for hardDeleteUser');
    }
    this.logger.log(`Executing hard delete for user ${userId}`);
    try {
      // Phase 1: Atomic lifecycle check
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        include: {
          profiles: {
            orderBy: FIRST_PROFILE_ORDER,
            select: {
              id: true,
              avatar: true,
              standardUrl: true,
              thumbnailUrl: true,
              cover: true,
              coverStandardUrl: true,
              coverThumbnailUrl: true,
            },
          },
        },
      });

      if (!user) {
        this.logger.warn(
          `User ${userId} not found during hard delete. Ignored.`,
        );
        return;
      }

      // Stale job protection: If account has been restored or deletion cancelled, abort immediately
      if (user.isActive || (!user.deletedAt && !user.scheduledDeletionAt)) {
        this.logger.warn(
          `User ${userId} was restored or deletion was cancelled (isActive=${user.isActive}, deletedAt=${user.deletedAt}, scheduledDeletionAt=${user.scheduledDeletionAt}). Aborting stale hard delete job.`,
        );
        return;
      }

      // Asked for again after it came back: this job is of the first time, and
      // the daily purge queues the erasure once its new date is over.
      if (user.scheduledDeletionAt && user.scheduledDeletionAt > new Date()) {
        this.logger.warn(
          `User ${userId} is to be deleted later. Aborting stale hard delete job.`,
        );
        return;
      }

      // Phase 2: Stripe Cleanup (only after confirming user is still scheduled for deletion)
      if (user.stripeCustomerId) {
        try {
          const subs =
            await this.stripeSubscriptions.listSubscriptionsForCustomer(
              user.stripeCustomerId,
            );
          for (const sub of subs) {
            await this.stripeSubscriptions.cancelSubscription(sub.id);
            this.logger.log(
              `Canceled Stripe subscription ${sub.id} for user ${userId}`,
            );
          }
        } catch (stripeError) {
          this.logger.error(
            `Failed to cancel Stripe subscriptions for user ${userId}`,
            stripeError,
          );
        }
      }

      // Phase 2.5: Financial Record Retention Inventory
      // Records classified as FINANCIAL_AUDIT survive user hard-deletion.
      // Their userId FK is set to NULL (onDelete: SetNull) when the User row
      // is deleted, preserving the row for fiscal compliance (7-year window).
      //
      //   Transaction        — senderId SetNull (pre-existing)
      //   PlatformSubscription — userId SetNull (migration 20260916220736)
      //   AdCampaignPayment  — userId and campaignId SetNull
      //
      // Kept without its owner only while something of it may be owed:
      //   Promotion
      //
      // Cascade-deleted (OPERATIONAL, no retention obligation):
      //   AdCampaign (with its AdSet and Ad), DataExportRequest
      //
      // This log entry provides an auditable record of the retention decision.
      const financialAuditRecords = getFinancialAuditRecords();
      this.logger.log(
        `Financial retention inventory for user ${userId}: ` +
          financialAuditRecords
            .map(
              (r) =>
                `${r.label} (${r.model}) — ${r.retentionDays / 365}yr retention, disposal: ${r.disposalMethod}`,
            )
            .join(' | '),
      );

      // Phase 3: Event Emission with explicit ordering & durable payloads
      const profileIds = (user.profiles ?? []).map((p) => p.id);
      const primaryProfileId = profileIds[0];
      const profileMediaUrls = (user.profiles ?? []).flatMap((p) =>
        [
          p.avatar,
          p.standardUrl,
          p.thumbnailUrl,
          p.cover,
          p.coverStandardUrl,
          p.coverThumbnailUrl,
        ].filter((url): url is string => Boolean(url)),
      );

      const event = new UserHardDeletedEvent({
        userId,
        profileIds,
        profileId: primaryProfileId,
        mediaUrls: profileMediaUrls,
      });

      // The account's files are deleted from the record of what its Profiles
      // uploaded, queued in the transaction that deletes it (Phase 4), not
      // from the addresses its rows name, which may be someone else's files.

      this.logger.log(
        `Emitting ${USER_HARD_DELETED_EVENT} event for user ${userId} (profiles: ${profileIds.join(', ') || 'none'})...`,
      );

      // Explicit ordering: Await domain listeners before proceeding to cascade DB deletion
      // Wrapped in try/catch so that post-cascade or consumer errors never block DB deletion
      try {
        await this.eventEmitter.emitAsync(USER_HARD_DELETED_EVENT, event);
      } catch (eventError) {
        this.logger.error(
          `Error occurred in domain listener for ${USER_HARD_DELETED_EVENT} (user ${userId}):`,
          eventError,
        );
      }

      // Phase 4: Database Deletion guarded against concurrent restoration
      const deleted = await this.accountErasure.deleteScheduledUser(userId);
      if (!deleted) {
        this.logger.warn(
          `User ${userId} was not deleted from DB because account was restored concurrently.`,
        );
        return;
      }
      this.logger.log(`Successfully hard deleted user ${userId}`);
    } catch (error) {
      this.logger.error(`Failed to hard delete user ${userId}`, error);
      throw error;
    }
  }
}
