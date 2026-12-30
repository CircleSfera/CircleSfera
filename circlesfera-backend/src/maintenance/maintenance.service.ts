import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import type { Cache } from 'cache-manager';
import {
  CASE_RECORD_RETENTION_DAYS,
  COMPANY_VERIFICATION_CLOSED_RETENTION_MONTHS,
  COMPANY_VERIFICATION_DRAFT_RETENTION_DAYS,
  FAILED_EXPORT_RETENTION_DAYS,
  PLAINTEXT_IP_RETENTION_DAYS,
  READ_NOTIFICATION_RETENTION_DAYS,
  SENT_EMAIL_TASK_RETENTION_DAYS,
  SENT_POST_TASK_RETENTION_DAYS,
  SERVER_TASK_RUN_RETENTION_DAYS,
  SETTLED_PROMOTION_RETENTION_DAYS,
  STRIKE_RECORD_RETENTION_DAYS_AFTER_EXPIRY,
  UNPAID_AD_PAYMENT_RETENTION_DAYS,
  WAITLIST_RETENTION_MONTHS,
} from '../common/constants/data-retention.constants.js';
import {
  QUEUE_NAMES,
  SECOND_STEP_RESET_JOB_PREFIX,
} from '../common/constants/queue-policy.constants.js';
import {
  errorCode,
  refusedForGood,
  staffTask,
} from '../common/payments/refund-errors.js';
import {
  endedVerificationsBefore,
  markEndedVerifications,
  strayApplications,
} from '../company-verification/company-retention.js';
import { RefundPromotionUseCase } from '../creator/use-cases/promotions/commands/refund-promotion.use-case.js';
import { HelpdeskDataPort } from '../helpdesk/helpdesk-data.port.js';
import { FRAME_COVER_JOB } from '../posts/services/frame-cover.service.js';
import {
  POST_PUBLISHED_JOB,
  PostDistributionService,
} from '../posts/services/post-distribution.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { StoriesService } from '../stories/stories.service.js';
import { UploadsService } from '../uploads/uploads.service.js';

// How many promotions one run refunds at most; the rest wait for the next.
const UNSPENT_REFUNDS_PER_RUN = 50;

// How many runs (every 30 minutes, so a day) try to refund a promotion
// before one that keeps failing is left to staff.
const UNSPENT_REFUND_TRIES = 48;

// How many videos without their stream one run takes at most.
const STREAMLESS_VIDEOS_PER_RUN = 50;

// How long a video without its stream is left alone, since it was published
// or last looked at.
const STREAMLESS_VIDEO_WAIT_MS = 60 * 60 * 1000;

// What the refund says at the provider and in the ledger, by what ended the
// promotion: as the cancel or reject that left it to the job would have.
const UNSPENT_REFUND_REASON: Record<string, string> = {
  COMPLETED: 'ended-unspent',
  CANCELLED: 'user-cancel',
  REJECTED: 'admin-reject',
};

@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadsService: UploadsService,
    private readonly stories: StoriesService,
    private readonly postDistribution: PostDistributionService,
    private readonly helpdeskData: HelpdeskDataPort,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    @Inject(RefundPromotionUseCase)
    private readonly refundPromotion: RefundPromotionUseCase,
  ) {}

  // Expired stories are not deleted: each stays in its author's archive.

  // Promotions that have ended by date are marked COMPLETED, so nothing
  // more is spent, and what each did not spend of its budget is refunded
  // (the refund is always proportional). Runs every 30
  // minutes.
  @Cron(CronExpression.EVERY_30_MINUTES)
  async checkExpiredPromotions() {
    this.logger.log('Checking for expired promotions...');

    const now = new Date();
    try {
      // Completed first: a view is only charged to an ACTIVE promotion,
      // under a lock of its row, so the budget left is final before it is
      // refunded.
      const result = await this.prisma.promotion.updateMany({
        where: {
          status: { in: ['ACTIVE', 'PAUSED'] },
          endDate: { lt: now },
        },
        data: {
          status: 'COMPLETED',
        },
      });

      if (result.count > 0) {
        this.logger.log(
          `Marked ${result.count} expired promotions as COMPLETED.`,
        );
      }
    } catch (error) {
      this.logger.error('Error in checkExpiredPromotions cron job', error);
    }
    // Only promotions already completed are refunded, so this runs even
    // when marking the newly ended failed.
    await this.refundUnspentOfEnded(now);
  }

  // Refunds what each promotion ended by date did not spend, whenever it
  // ended, however long ago, through the refund promotions use when cancelled or
  // rejected (RefundPromotionUseCase: claimed first and one key per
  // promotion at the provider, so it is refunded once whoever asks;
  // refundedAt and the refund's own transaction here). One refunded
  // already, one that spent its whole budget (left at zero) and one never
  // charged are not picked. A promotion spent in full by its views is
  // completed with its budget at zero, so only the ones ended by date are
  // here.
  //
  // A cancelled or rejected one with budget left and not refunded is picked
  // too: its cancel or reject found the refund held by another try (a second
  // tap, the job) and left it to that one, which may have failed and let go
  // of it. Whatever ended it, what it did not spend is refunded.
  //
  // One whose payment the bank disputes waits until that ends, and is never
  // picked once the bank took the money back.
  //
  // One whose refund fails is tried again on the next runs; the ones tried
  // longest ago come first, so one that keeps failing never holds up the
  // others. One that cannot be refunded (the provider refuses it for good,
  // its payment cannot be found, or it failed UNSPENT_REFUND_TRIES times)
  // is not tried again: staff are told once, and refund it by hand. One whose
  // payment holds a refund made outside (by hand in the dashboard) is left
  // to staff the same way by the refund itself, on whichever path met it.
  private async refundUnspentOfEnded(now: Date) {
    let unspent: {
      id: string;
      status: string;
      refundAttempts: number | null;
    }[];
    try {
      unspent = await this.prisma.promotion.findMany({
        where: {
          OR: [
            { status: 'COMPLETED', endDate: { lt: now } },
            { status: { in: ['CANCELLED', 'REJECTED'] } },
          ],
          budgetCents: { gt: 0 },
          chargedAt: { not: null },
          refundedAt: null,
          refundSkippedAt: null,
          disputedAt: null,
        },
        select: { id: true, status: true, refundAttempts: true },
        orderBy: { updatedAt: 'asc' },
        take: UNSPENT_REFUNDS_PER_RUN,
      });
    } catch (error) {
      this.logger.error('Could not look for unspent promotion budgets', error);
      return;
    }
    // Each on its own: one that fails does not hold back the others.
    for (const { id, status, refundAttempts } of unspent) {
      const attempt = (refundAttempts ?? 0) + 1;
      try {
        const result = await this.refundPromotion.execute(
          id,
          UNSPENT_REFUND_REASON[status] ?? 'ended-unspent',
        );
        if (result.refunded) {
          this.logger.log(
            `Promotion ${id} ended with ${result.amount} ${result.currency} unspent: refunded.`,
          );
        } else if (result.reason === 'skipped_unpaid') {
          // Charged, but its payment cannot be refunded at the provider.
          await this.stopRefundingUnspent(id, status, attempt, result.reason);
        } else if (
          result.reason !== 'in_progress' &&
          // Kept with why, and staff told, by the refund itself.
          result.reason !== 'refunded_outside' &&
          result.reason !== 'refund_failed'
        ) {
          this.logger.warn(
            `Promotion ${id} ended with budget unspent, not refunded (${result.reason}).`,
          );
        }
      } catch (error) {
        if (refusedForGood(error) || attempt >= UNSPENT_REFUND_TRIES) {
          await this.stopRefundingUnspent(
            id,
            status,
            attempt,
            errorCode(error),
          );
          continue;
        }
        this.logger.error(
          `Could not refund the unspent budget of promotion ${id} (try ${attempt}); tried again on a later run`,
          error,
        );
        // Counted, and moved behind the others.
        await this.prisma.promotion
          .updateMany({
            where: { id, refundedAt: null, refundSkippedAt: null },
            data: { refundAttempts: attempt },
          })
          .catch(() => undefined);
      }
    }
  }

  // Not tried again: kept with why, and staff told once.
  private async stopRefundingUnspent(
    id: string,
    status: string,
    attempt: number,
    reason: string,
  ) {
    try {
      const { count } = await this.prisma.promotion.updateMany({
        where: { id, refundedAt: null, refundSkippedAt: null },
        data: {
          refundAttempts: attempt,
          refundSkippedAt: new Date(),
          refundSkippedReason: reason,
        },
      });
      if (count === 0) return;
      const message = `The unspent budget of promotion ${id} (${status}) could not be refunded (${reason}); ${staffTask(reason)}`;
      this.logger.error(message);
      Sentry.captureMessage(message, {
        level: 'warning',
        tags: { area: 'promotion-unspent-refund' },
        fingerprint: ['promotion-unspent-refund-skipped', id],
        extra: { promotionId: id, status, reason, attempts: attempt },
      });
    } catch (error) {
      this.logger.error(
        `Could not record that promotion ${id} is not refunded; tried again on the next run`,
        error,
      );
    }
  }

  // Cleans up search history past expiresAt (GDPR 90-day retention),
  // Or older than 90 days when expiresAt was never set.
  // Runs daily at midnight.
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async cleanupOldSearchHistory() {
    this.logger.log('Cleaning up expired search history...');

    try {
      const now = new Date();
      const ninetyDaysAgo = new Date();
      ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

      const result = await this.prisma.searchHistory.deleteMany({
        where: {
          OR: [
            { expiresAt: { not: null, lte: now } },
            { expiresAt: null, createdAt: { lt: ninetyDaysAgo } },
          ],
        },
      });

      if (result.count > 0) {
        this.logger.log(`Deleted ${result.count} old search history records.`);
      }
    } catch (error) {
      this.logger.error('Error in cleanupOldSearchHistory cron job', error);
    }
  }

  // Purge resolved/rejected reports older than 2 years.
  // Uses resolvedAt when set; otherwise updatedAt for RESOLVED/REJECTED.
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async purgeOldResolvedReports() {
    this.logger.log('Purging resolved reports older than 2 years...');

    try {
      const twoYearsAgo = new Date();
      twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);

      const result = await this.prisma.report.deleteMany({
        where: {
          status: { in: ['RESOLVED', 'REJECTED'] },
          OR: [
            { resolvedAt: { not: null, lt: twoYearsAgo } },
            { resolvedAt: null, updatedAt: { lt: twoYearsAgo } },
          ],
        } satisfies Prisma.ReportWhereInput,
      });

      if (result.count > 0) {
        this.logger.log(`Purged ${result.count} old resolved reports.`);
      }
    } catch (error) {
      this.logger.error('Error in purgeOldResolvedReports cron job', error);
    }
  }

  // Purge webhook_events older than 30 days.
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async purgeOldWebhookEvents() {
    this.logger.log('Purging webhook events older than 30 days...');

    try {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      const result = await this.prisma.webhookEvent.deleteMany({
        where: {
          createdAt: { lt: thirtyDaysAgo },
        },
      });

      if (result.count > 0) {
        this.logger.log(`Purged ${result.count} old webhook events.`);
      }
    } catch (error) {
      this.logger.error('Error in purgeOldWebhookEvents cron job', error);
    }
  }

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

  // Video stories whose painted layer is still waiting, ten minutes after
  // they were made, get their join another chance if it was lost, and those
  // whose stream was never asked for get it asked for.
  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverStoryOverlays() {
    try {
      const now = Date.now();
      const waiting = await this.prisma.story.findMany({
        where: {
          overlayUrl: { not: null },
          createdAt: { lt: new Date(now - 10 * 60 * 1000) },
          expiresAt: { gt: new Date(now) },
        },
        select: { id: true },
        take: 100,
      });
      for (const story of waiting) {
        const outcome = await this.uploadsService.recoverStoryOverlay(story.id);
        if (outcome !== 'left') {
          this.logger.log(`Join of story ${story.id} ${outcome} again`);
        }
      }
      // A video whose stream was never asked for, as when a join was written
      // but its stream could not be queued.
      const streamless = await this.prisma.story.findMany({
        where: {
          mediaType: 'video',
          overlayUrl: null,
          standardUrl: null,
          createdAt: { lt: new Date(now - 10 * 60 * 1000) },
          expiresAt: { gt: new Date(now) },
        },
        select: { id: true, url: true },
        take: 100,
      });
      for (const story of streamless) {
        if (await this.uploadsService.recoverTranscode(story.url)) {
          this.logger.log(`Stream of story ${story.id} asked for again`);
        }
      }
    } catch (error) {
      this.logger.error('Error while recovering story joins:', error);
    }
  }

  // Videos of posts, comments, messages and stories published without their
  // stream, as when it was made before they were published or its job was
  // lost or failed at its upload, get it asked for again. They are read from
  // their Media, whose few rows still PENDING or FAILED are found by an
  // index whatever the size of the tables of content. An old one never
  // delays a new upload: a run adds nothing while any video waits in the
  // queue, and what it adds goes after them.
  //
  // Each row taken is written with the time, in one statement, so that two
  // servers never take the same one and the rows not looked at for longest
  // come first. None that cannot be made comes back for ever: a video whose
  // job of this kind failed all its tries, or that is no longer stored, is
  // marked FAILED with the reason and not taken again. One of a person who is
  // banned or suspended waits, looked at now and then, until they are not.
  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverVideoStreams() {
    try {
      if (!(await this.uploadsService.isVideoQueueClear())) return;

      const now = Date.now();
      const waiting = {
        kind: 'VIDEO',
        standardUrl: null,
        OR: [
          { status: 'PENDING' },
          // Taken for failed for being old when its Media row was made, with
          // nobody having tried: a real failure always says why.
          { status: 'FAILED', failureReason: null },
        ],
        // A video published lately, whose stream may still be on its way, or
        // one looked at lately, is left for later.
        updatedAt: { lt: new Date(now - STREAMLESS_VIDEO_WAIT_MS) },
      } satisfies Prisma.MediaWhereInput;
      const oldest = await this.prisma.media.findMany({
        where: waiting,
        orderBy: { updatedAt: 'asc' },
        select: { id: true },
        take: STREAMLESS_VIDEOS_PER_RUN,
      });
      if (oldest.length === 0) return;
      const taken = await this.prisma.media.updateManyAndReturn({
        where: { id: { in: oldest.map((media) => media.id) }, ...waiting },
        data: { status: 'PENDING', failedAt: null, updatedAt: new Date(now) },
        select: { id: true, url: true },
      });

      // The storage's record names every file it keeps: a video not in it is
      // gone, or was never this storage's.
      const stored = await this.prisma.storedFile.findMany({
        where: { key: { in: taken.map((media) => media.url) } },
        select: { key: true, detachedAt: true },
      });
      const detachedAt = new Map(stored.map((f) => [f.key, f.detachedAt]));

      let asked = 0;
      for (const media of taken) {
        if (!detachedAt.has(media.url)) {
          await this.giveUpOnStream(media.id, 'The video is not stored');
          continue;
        }
        // The file of deleted content: made only if the content is restored.
        if (detachedAt.get(media.url)) continue;
        const added = await this.uploadsService.recoverTranscode(media.url);
        if (added) {
          asked++;
          continue;
        }
        // A job is kept: on its way, done a moment ago, or one of this kind
        // that failed when there was no row yet to say so.
        const failure = await this.uploadsService.transcodeFailure(media.url);
        if (failure) await this.giveUpOnStream(media.id, failure);
      }
      if (asked > 0) {
        this.logger.log(`Stream of ${asked} published videos asked for again`);
      }
    } catch (error) {
      this.logger.error('Error while recovering streams of videos:', error);
    }
  }

  // Only a row still waiting: one that got its stream meanwhile keeps it.
  private async giveUpOnStream(mediaId: string, reason: string) {
    await this.prisma.media.updateMany({
      where: { id: mediaId, status: 'PENDING' },
      data: {
        status: 'FAILED',
        failedAt: new Date(),
        failureReason: reason.slice(0, 500),
      },
    });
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

  // Erase plain-text IP addresses 90 days after they were recorded. The
  // keyed hashes stay for linked-account checks. A last IP with no
  // recording date is older than this rule and is erased too; the next
  // sign-in records it again.
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async erasePlaintextIps() {
    const cutoff = new Date(
      Date.now() - PLAINTEXT_IP_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    try {
      const signup = await this.prisma.user.updateMany({
        where: { signupIp: { not: null }, createdAt: { lt: cutoff } },
        data: { signupIp: null },
      });
      const last = await this.prisma.user.updateMany({
        where: {
          lastIp: { not: null },
          OR: [{ lastIpAt: null }, { lastIpAt: { lt: cutoff } }],
        },
        data: { lastIp: null, lastIpAt: null },
      });
      if (signup.count + last.count > 0) {
        this.logger.log(
          `Erased ${signup.count} sign-up and ${last.count} last-access plain-text IPs.`,
        );
      }
    } catch (error) {
      this.logger.error('Error in erasePlaintextIps cron job', error);
    }
  }

  // Delete warning and strike records 12 months after they expire, except
  // those that still cause a ban or suspension in force.
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeExpiredStrikeRecords() {
    const cutoff = new Date(
      Date.now() -
        STRIKE_RECORD_RETENTION_DAYS_AFTER_EXPIRY * 24 * 60 * 60 * 1000,
    );
    try {
      const causes = await this.prisma.profile.findMany({
        where: {
          OR: [
            { banStrikeId: { not: null } },
            { suspensionStrikeId: { not: null } },
          ],
        },
        select: { banStrikeId: true, suspensionStrikeId: true },
      });
      const keep = causes
        .flatMap((p) => [p.banStrikeId, p.suspensionStrikeId])
        .filter((id): id is string => !!id);
      const result = await this.prisma.profileStrike.deleteMany({
        where: {
          expiresAt: { lt: cutoff },
          ...(keep.length ? { id: { notIn: keep } } : {}),
        },
      });
      if (result.count > 0) {
        this.logger.log(`Purged ${result.count} expired strike records.`);
      }
    } catch (error) {
      this.logger.error('Error in purgeExpiredStrikeRecords cron job', error);
    }
  }

  // Retention of records with no product use after a while: read
  // notifications (90 days), closed support tickets, resolved appeals and
  // the staff audit log (2 years), advertising payments nobody paid (30
  // days), settled promotions of erased accounts (90 days), failed export
  // requests (7 days), company verification drafts (30 days after they last
  // changed), rejected or withdrawn applications (12 months after the
  // decision or withdrawal) and approved ones (12 months after they end), the
  // emails on the Waitlist (12 months), and the proof of what a deleted
  // account answered about its ads (3 years).
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeExpiredRecords() {
    const daysAgo = (days: number) =>
      new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const caseCutoff = daysAgo(CASE_RECORD_RETENTION_DAYS);
    // Calendar months, not days. A day of the month the target month lacks
    // (29 February, 31 April) rolls over into the next month, a day early:
    // it is pulled back to the target month's last day.
    const monthsAgo = (months: number) => {
      const day = new Date(Date.now());
      const dayOfMonth = day.getUTCDate();
      day.setUTCMonth(day.getUTCMonth() - months);
      if (day.getUTCDate() !== dayOfMonth) day.setUTCDate(0);
      return day;
    };
    const closedCompanyCutoff = monthsAgo(
      COMPANY_VERIFICATION_CLOSED_RETENTION_MONTHS,
    );
    const jobs: Array<[string, () => Promise<{ count: number }>]> = [
      [
        'read notifications',
        () =>
          this.prisma.notification.deleteMany({
            where: {
              read: true,
              createdAt: { lt: daysAgo(READ_NOTIFICATION_RETENTION_DAYS) },
            },
          }),
      ],
      [
        'closed support tickets',
        () => this.helpdeskData.deleteEndedBefore(caseCutoff),
      ],
      [
        'resolved appeals',
        () =>
          this.prisma.appeal.deleteMany({
            where: {
              status: { in: ['APPROVED', 'REJECTED', 'WITHDRAWN'] },
              OR: [
                { resolvedAt: { lt: caseCutoff } },
                { resolvedAt: null, updatedAt: { lt: caseCutoff } },
              ],
            },
          }),
      ],
      [
        'ended second step resets',
        () =>
          this.prisma.secondStepReset.deleteMany({
            where: { endedAt: { lt: caseCutoff } },
          }),
      ],
      [
        'staff audit log entries',
        () =>
          this.prisma.adminAuditLog.deleteMany({
            where: { createdAt: { lt: caseCutoff } },
          }),
      ],
      [
        // Closed without being paid, so there is no sale to keep the evidence
        // of. One still open is closed first, by whoever asks the provider.
        'unpaid advertising payments',
        () =>
          this.prisma.adCampaignPayment.deleteMany({
            where: {
              status: 'CANCELLED',
              createdAt: { lt: daysAgo(UNPAID_AD_PAYMENT_RETENTION_DAYS) },
            },
          }),
      ],
      [
        // Of erased accounts. One still owed is kept until it is settled.
        'settled promotions without an owner',
        async () =>
          this.prisma.promotion.deleteMany({
            where: {
              userId: null,
              OR: [
                {
                  refundedAt: { lt: daysAgo(SETTLED_PROMOTION_RETENTION_DAYS) },
                },
                {
                  id: { in: await this.takenBackWithoutOwner(caseCutoff) },
                  // Not one owed again since it was read.
                  refundedAt: null,
                  refundSkippedAt: null,
                },
              ],
            },
          }),
      ],
      [
        'proofs of answers about ads',
        () =>
          this.prisma.adConsentProof.deleteMany({
            where: { eraseAfter: { lt: new Date() } },
          }),
      ],
      [
        'failed export requests',
        () =>
          this.prisma.dataExportRequest.deleteMany({
            where: {
              status: 'FAILED',
              createdAt: { lt: daysAgo(FAILED_EXPORT_RETENTION_DAYS) },
            },
          }),
      ],
      [
        // Written down with each post; once sent it is of no more use.
        'finished tasks of posts',
        () =>
          this.prisma.outboxEvent.deleteMany({
            where: {
              status: 'PUBLISHED',
              eventName: { in: [POST_PUBLISHED_JOB, FRAME_COVER_JOB] },
              publishedAt: { lt: daysAgo(SENT_POST_TASK_RETENTION_DAYS) },
            },
          }),
      ],
      [
        'emails on the Waitlist',
        () =>
          this.prisma.waitlist.deleteMany({
            where: { createdAt: { lt: monthsAgo(WAITLIST_RETENTION_MONTHS) } },
          }),
      ],
      [
        // How a second step reset ended, by email, on its way or given up:
        // its row holds the address, and is of no more use.
        'emails of ended second step resets',
        () =>
          this.prisma.outboxEvent.deleteMany({
            where: {
              status: { in: ['PUBLISHED', 'FAILED'] },
              queueName: QUEUE_NAMES.EMAIL_PROCESSING,
              options: {
                path: ['jobId'],
                string_starts_with: SECOND_STEP_RESET_JOB_PREFIX,
              },
              updatedAt: { lt: daysAgo(SENT_EMAIL_TASK_RETENTION_DAYS) },
            },
          }),
      ],
      [
        "results of the server's tasks",
        async () => {
          const cutoff = daysAgo(SERVER_TASK_RUN_RETENTION_DAYS);
          // What is left of a task that stopped working stays, so that its
          // alert does not end with it.
          const working = await this.prisma.serverTaskRun.findMany({
            where: { outcome: 'WORKED', finishedAt: { gte: cutoff } },
            distinct: ['task'],
            select: { task: true },
          });
          return this.prisma.serverTaskRun.deleteMany({
            where: {
              task: { in: working.map(({ task }) => task) },
              finishedAt: { lt: cutoff },
            },
          });
        },
      ],
      // Its documents go with it (a cascade of their foreign key). The
      // status is checked as the row is deleted, so one sent meanwhile is
      // kept.
      [
        'company verification drafts',
        () =>
          this.prisma.companyVerification.deleteMany({
            where: {
              status: 'DRAFT',
              updatedAt: {
                lt: daysAgo(COMPANY_VERIFICATION_DRAFT_RETENTION_DAYS),
              },
            },
          }),
      ],
      [
        'rejected company verifications',
        () =>
          this.prisma.companyVerification.deleteMany({
            where: {
              status: 'REJECTED',
              decidedAt: { lt: closedCompanyCutoff },
            },
          }),
      ],
      // One withdrawn with no withdrawnAt (written by code older than the
      // column, after the migration's backfill or a rollback) goes by
      // updatedAt, which is never earlier than the withdrawal.
      [
        'withdrawn company verifications',
        () =>
          this.prisma.companyVerification.deleteMany({
            where: {
              status: 'WITHDRAWN',
              OR: [
                { withdrawnAt: { lt: closedCompanyCutoff } },
                { withdrawnAt: null, updatedAt: { lt: closedCompanyCutoff } },
              ],
            },
          }),
      ],
      [
        'ended company verifications',
        () =>
          this.prisma.companyVerification.deleteMany({
            where: endedVerificationsBefore(closedCompanyCutoff),
          }),
      ],
      [
        'company verification applications without a profile',
        () =>
          this.prisma.companyVerification.deleteMany({
            where: strayApplications,
          }),
      ],
    ];
    // Before anything is deleted: a verification that stands again is not
    // among the ended ones.
    try {
      await markEndedVerifications(this.prisma, new Date());
    } catch (error) {
      this.logger.error('Error marking ended company verifications', error);
    }
    // Each job runs on its own, so one failure does not stop the others.
    for (const [label, job] of jobs) {
      try {
        const { count } = await job();
        if (count > 0) this.logger.log(`Purged ${count} ${label}.`);
      } catch (error) {
        this.logger.error(`Error purging ${label}`, error);
      }
    }
  }

  // Of the promotions of erased accounts whose payment the bank disputed long
  // ago, those it took back whole, of which nothing is owed. One still
  // disputed, or whose end nobody told us, is not among them.
  private async takenBackWithoutOwner(before: Date): Promise<string[]> {
    const disputed = await this.prisma.promotion.findMany({
      where: {
        userId: null,
        disputedAt: { lt: before },
        refundedAt: null,
        refundSkippedAt: null,
      },
      select: { id: true },
    });
    if (disputed.length === 0) return [];
    const takenBack = await this.prisma.transaction.findMany({
      where: {
        promotionId: { in: disputed.map(({ id }) => id) },
        amount: { gt: 0 },
        status: 'REFUNDED',
      },
      select: { promotionId: true },
    });
    return takenBack.flatMap(({ promotionId }) => promotionId ?? []);
  }

  // Drop stale first-party device signals (180 days without activity).
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeStaleDeviceSignals() {
    const cutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
    try {
      const result = await this.prisma.deviceSignal.deleteMany({
        where: { lastSeenAt: { lt: cutoff } },
      });
      if (result.count > 0) {
        this.logger.log(`Purged ${result.count} stale device signals.`);
      }
    } catch (error) {
      this.logger.error('Error in purgeStaleDeviceSignals cron job', error);
    }
  }

  // Purge high-volume behavioral interaction events older than 90 days (Responsible Data Handling).
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeOldInteractionEvents() {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    try {
      const result = await this.prisma.interactionEvent.deleteMany({
        where: { createdAt: { lt: ninetyDaysAgo } },
      });
      if (result.count > 0) {
        this.logger.log(
          `Purged ${result.count} interaction events older than 90 days.`,
        );
      }
    } catch (error) {
      this.logger.error('Error in purgeOldInteractionEvents cron job', error);
    }
  }

  // Purge unique post view telemetry records older than 90 days (aggregate counters remain on Post.views).
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeOldPostViews() {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    try {
      const result = await this.prisma.postView.deleteMany({
        where: { createdAt: { lt: ninetyDaysAgo } },
      });
      if (result.count > 0) {
        this.logger.log(
          `Purged ${result.count} post view records older than 90 days.`,
        );
      }
    } catch (error) {
      this.logger.error('Error in purgeOldPostViews cron job', error);
    }
  }

  // Promotion views by person cap how often one person sees a promotion,
  // make them count once a day, and tell a person new to the promotion from
  // one seen before (people reached). Kept while the promotion runs
  // and seven days after it ends (at most 37 days, within the 90 the privacy
  // policy states for activity), then purged.
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeOldPromotionViews() {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    try {
      const result = await this.prisma.promotionView.deleteMany({
        where: {
          day: { lt: sevenDaysAgo },
          promotion: { endDate: { lt: sevenDaysAgo } },
        },
      });
      if (result.count > 0) {
        this.logger.log(
          `Purged ${result.count} promotion view records of promotions ended over 7 days ago.`,
        );
      }
    } catch (error) {
      this.logger.error('Error in purgeOldPromotionViews cron job', error);
    }
  }
}
