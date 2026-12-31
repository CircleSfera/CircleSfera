import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as Sentry from '@sentry/nestjs';
import {
  errorCode,
  refusedForGood,
  staffTask,
} from '../common/payments/refund-errors.js';
import { RefundPromotionUseCase } from '../creator/use-cases/promotions/commands/refund-promotion.use-case.js';
import { PrismaService } from '../prisma/prisma.service.js';

// How many promotions one run refunds at most; the rest wait for the next.
const UNSPENT_REFUNDS_PER_RUN = 50;

// How many runs (every 30 minutes, so a day) try to refund a promotion
// before one that keeps failing is left to staff.
const UNSPENT_REFUND_TRIES = 48;

// What the refund says at the provider and in the ledger, by what ended the
// promotion: as the cancel or reject that left it to the job would have.
const UNSPENT_REFUND_REASON: Record<string, string> = {
  COMPLETED: 'ended-unspent',
  CANCELLED: 'user-cancel',
  REJECTED: 'admin-reject',
};

// Promotions that reach their end: marked as completed, and what they did not
// spend refunded.
@Injectable()
export class EndedPromotionsService {
  private readonly logger = new Logger(EndedPromotionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(RefundPromotionUseCase)
    private readonly refundPromotion: RefundPromotionUseCase,
  ) {}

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
}
