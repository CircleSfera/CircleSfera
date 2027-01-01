import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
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
  endedVerificationsBefore,
  markEndedVerifications,
  strayApplications,
} from '../company-verification/company-retention.js';
import { HelpdeskDataPort } from '../helpdesk/helpdesk-data.port.js';
import { FRAME_COVER_JOB } from '../posts/services/frame-cover.service.js';
import { POST_PUBLISHED_JOB } from '../posts/services/post-distribution.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

// Records deleted once the time they are kept for has passed. Expired stories
// are not among them: each stays in its author's archive.
@Injectable()
export class RecordRetentionService {
  private readonly logger = new Logger(RecordRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly helpdeskData: HelpdeskDataPort,
  ) {}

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
