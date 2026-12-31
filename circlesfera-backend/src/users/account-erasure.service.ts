import { type UserSessionTerminateEvent } from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { type Prisma } from '@prisma/client';
import { type Queue } from 'bullmq';
import { type Cache } from 'cache-manager';
import { deleteRefreshTokens } from '../auth/refresh-token-deletion.js';
import { stopResetsAsLeaving } from '../auth/two-factor/second-step-reset-rules.js';
import {
  type AdminNotice,
  announceAdminNotices,
  ensureGroupAdmin,
} from '../chat/services/group-admin-succession.service.js';
import { keepAdConsentProof } from '../common/ads/ad-consent-proof.js';
import { endAdCampaignsOf } from '../common/ads/ad-refund.js';
import { endPromotionsOf } from '../common/payments/ended-promotions.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { endCompanyVerificationsOf } from '../company-verification/company-retention.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { UploadsService } from '../uploads/uploads.service.js';

// Files of an erased account deleted by one job.
const ERASE_FILES_PER_JOB = 500;

// Ends an account: asked for, taken back while there is time, and erased.
@Injectable()
export class AccountErasureService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @InjectQueue('users-processing') private readonly usersQueue: Queue,
    @Inject(OutboxService) private readonly outboxService: OutboxService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(UploadsService) private readonly uploads: UploadsService,
  ) {}

  // Schedule user account for deletion after 30 days (GDPR grace window).
  // Atomically persists the soft-delete state and enqueues the hard-delete job
  // via OutboxService inside a single Prisma transaction, eliminating the
  // dual-write gap that could cause a missed deletion if the process crashes
  // between the DB write and the BullMQ enqueue.
  //
  // Recovery: the cleanExpiredAccounts cron re-queues any orphaned deletions
  // (scheduledDeletionAt <= now) as a fallback, ensuring no deletion is lost.
  //
  // Param userId: The user ID
  // Returns The scheduled hard-deletion date
  async scheduleDeletion(userId: string) {
    const scheduledDeletionAt = new Date();
    scheduledDeletionAt.setDate(scheduledDeletionAt.getDate() + 30);
    await this.markForErasure(userId, scheduledDeletionAt, {
      delay: 30 * 24 * 60 * 60 * 1000,
      jobId: `delete-${userId}`,
      reason: 'Account scheduled for deletion',
    });
    return scheduledDeletionAt;
  }

  // Erases an account now, through the same erasure as a scheduled one: its
  // files, its Stripe subscriptions, its domain events and the admins of the
  // groups it ran are all handled by the hard-delete job. For staff, who must
  // never delete the row directly. Its own job id, so that a deletion the
  // person already scheduled (delete-<id>, delayed) does not hold it back.
  async eraseNow(userId: string) {
    const now = new Date();
    await this.markForErasure(userId, now, {
      delay: 0,
      jobId: `delete-now-${userId}`,
      reason: 'Account deleted by staff',
    });
    return now;
  }

  // Marks the account deleted, signs it out everywhere and queues its
  // hard-delete, all in one transaction with the outbox, so a crash between
  // the write and the queue cannot lose the erasure.
  private async markForErasure(
    userId: string,
    scheduledDeletionAt: Date,
    job: { delay: number; jobId: string; reason: string },
  ) {
    await this.prisma.$transaction(async (tx) => {
      // Before the account is written, which is the order in which confirming
      // one writes them.
      await stopResetsAsLeaving(tx, userId);
      await tx.user.update({
        where: { id: userId },
        data: {
          isActive: false,
          deletedAt: new Date(),
          scheduledDeletionAt,
        } satisfies Prisma.UserUpdateInput,
      });

      await deleteRefreshTokens(this.prisma, { userId }, tx);

      // Enqueue hard-delete job atomically with the DB state change.
      // The OutboxService sweeper guarantees delivery even after a crash.
      await this.outboxService.enqueue(tx, {
        queueName: 'users-processing',
        eventName: 'hard-delete-user',
        payload: { userId },
        options: {
          delay: job.delay,
          jobId: job.jobId,
          removeOnComplete: true,
          removeOnFail: false,
        },
      });
    });

    const deleteEvent: UserSessionTerminateEvent['payload'] = {
      userId,
      reason: job.reason,
    };
    this.eventEmitter.emit('user.session.terminate', deleteEvent);
    // Its Profiles no longer show an active account.
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });

    // Trigger immediate outbox publish for sub-second delivery after commit.
    this.outboxService.triggerImmediatePublish();
  }

  // Cancel a pending scheduled deletion within the grace window.
  // Param userId: The user ID
  async cancelScheduledDeletion(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error('User not found');
    if (!user.scheduledDeletionAt) {
      throw new Error('No scheduled deletion to cancel');
    }
    if (user.scheduledDeletionAt <= new Date()) {
      throw new Error('Deletion grace window has expired');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        isActive: true,
        deletedAt: null,
        scheduledDeletionAt: null,
      } satisfies Prisma.UserUpdateInput,
    });
    // Its Profiles show the account active again.
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });

    try {
      const job = await this.usersQueue.getJob(`delete-${userId}`);
      if (job) await job.remove();
    } catch {
      // Job may already have been consumed; cron purge still respects scheduledDeletionAt.
    }

    return {
      success: true,
      message: 'Account restoration scheduled deletion cancelled',
    };
  }

  // Atomically deletes a user scheduled for deletion, guarding against concurrent restoration.
  // Returns true if the account was deleted, false if the account was restored or cancelled concurrently.
  async deleteScheduledUser(userId: string): Promise<boolean> {
    // The groups that get a new admin are told once the erasure commits.
    const notices: AdminNotice[] = [];
    const erased = await this.prisma.$transaction(async (tx) => {
      // Every file its Profiles uploaded, read before the cascade leaves
      // their records without an owner. Files of other people that
      // its rows name are not among them.
      const files = await tx.storedFile.findMany({
        where: { profile: { userId } },
        select: { key: true },
      });
      // The groups its Profiles administer: each keeps an admin.
      const administered = await tx.participant.findMany({
        where: {
          isAdmin: true,
          profile: { userId },
          conversation: { isGroup: true },
        },
        select: { conversationId: true },
      });
      const due = {
        id: userId,
        isActive: false,
        OR: [
          { scheduledDeletionAt: { not: null } },
          { deletedAt: { not: null } },
        ],
      } satisfies Prisma.UserWhereInput;
      // Changes nothing, and holds the account: it cannot be restored from
      // here on, so what follows is never done to one that stays.
      const held = await tx.user.updateMany({
        where: due,
        data: { isActive: false },
      });
      if (held.count === 0) return false;
      // Its payments outlive its campaigns: what those did not spend is
      // worked out while it still can be, and given back later.
      await endAdCampaignsOf(tx, userId);
      await endPromotionsOf(tx, userId);
      await keepAdConsentProof(tx, this.crypto, userId);
      await endCompanyVerificationsOf(tx, userId);
      await tx.user.deleteMany({ where: due });
      for (const { conversationId } of administered) {
        const notice = await ensureGroupAdmin(tx, conversationId);
        if (notice) notices.push(notice);
      }
      // Queued with the deletion itself: both happen, or neither. In batches,
      // so that one failure retries a few hundred files, not all of them.
      const keys = files.map((file) => file.key);
      for (let i = 0; i < keys.length; i += ERASE_FILES_PER_JOB) {
        await this.uploads.scheduleMediaDeletion(
          keys.slice(i, i + ERASE_FILES_PER_JOB),
          { tx },
        );
      }
      return true;
    });
    if (erased) {
      await announceAdminNotices(this.prisma, this.eventEmitter, notices);
    }
    return erased;
  }
}
