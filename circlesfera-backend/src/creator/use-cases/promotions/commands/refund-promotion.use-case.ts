import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { NOTHING_WAS_OWED } from '../../../../common/payments/refund-errors.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import {
  RefundedOutsideError,
  StripeRefundsService,
} from '../../../../stripe/stripe-refunds.service.js';

export type RefundPromotionResult =
  | { refunded: true; amount: number; currency: string }
  | {
      refunded: false;
      reason:
        | 'already_refunded'
        // Another path (cancel, staff reject, the end-date job) is refunding
        // it at this moment: that one refunds it. Or the bank has not given
        // it back yet: the end-date job records it once it does.
        | 'in_progress'
        | 'not_charged'
        // The bank disputes its payment, or took it back: what is owed, if
        // anything, is known once that ends, and the end-date job refunds it.
        | 'disputed'
        | 'no_remaining_budget'
        | 'skipped_unpaid'
        // Its payment holds a refund made outside (by hand in the
        // dashboard): nothing refunded, left to staff (refundSkippedAt).
        | 'refunded_outside'
        // The provider holds the refund as failed or cancelled: no money
        // went back. Nothing recorded as refunded, left to staff.
        | 'refund_failed';
    };

// How long a claim to refund a promotion holds: one older was left by a try
// that stopped half-way, and is taken over (the provider is asked first for
// the refund that try made, if it made one).
export const REFUND_CLAIM_MS = 10 * 60 * 1000;

@Injectable()
export class RefundPromotionUseCase {
  private readonly logger = new Logger(RefundPromotionUseCase.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeRefundsService)
    private readonly stripeRefunds: StripeRefundsService,
  ) {}

  // Refunds what a promotion did not spend, once, whoever asks (cancel,
  // staff reject, the end-date job): the promotion is claimed first, in one
  // conditional write, so two asking at the same moment never both refund,
  // and the provider is asked for the promotion's, whatever the reason, so a
  // try that stopped half-way and is taken over gets the same refund back.
  async execute(
    promotionId: string,
    reason: string,
  ): Promise<RefundPromotionResult> {
    const promo = await this.prisma.promotion.findUnique({
      where: { id: promotionId },
    });
    if (!promo) {
      throw new NotFoundException('Promotion not found');
    }
    if (promo.refundedAt) {
      return {
        refunded: false,
        reason:
          promo.refundSkippedReason === NOTHING_WAS_OWED
            ? 'no_remaining_budget'
            : 'already_refunded',
      };
    }
    if (!promo.stripePaymentIntentId || !promo.chargedAt) {
      return { refunded: false, reason: 'not_charged' };
    }
    if (promo.disputedAt) {
      return { refunded: false, reason: 'disputed' };
    }

    // Staff give it back by hand, or did: never refunded a second time.
    if (promo.refundSkippedAt) {
      return {
        refunded: false,
        reason:
          promo.refundSkippedReason === 'refunded_outside'
            ? 'refunded_outside'
            : 'refund_failed',
      };
    }

    const amountInCents = Math.max(0, promo.budgetCents);
    if (amountInCents <= 0) {
      return { refunded: false, reason: 'no_remaining_budget' };
    }

    const claimedAt = new Date();
    const { count } = await this.prisma.promotion.updateMany({
      where: {
        id: promotionId,
        refundedAt: null,
        // Not one the bank began to dispute since it was read.
        disputedAt: null,
        OR: [
          { refundClaimedAt: null },
          {
            refundClaimedAt: {
              lt: new Date(claimedAt.getTime() - REFUND_CLAIM_MS),
            },
          },
        ],
      },
      data: { refundClaimedAt: claimedAt },
    });
    if (count === 0) {
      const now = await this.prisma.promotion.findUnique({
        where: { id: promotionId },
        select: { disputedAt: true },
      });
      return {
        refunded: false,
        reason: now?.disputedAt ? 'disputed' : 'in_progress',
      };
    }
    // Let go of the claim when nothing was refunded, so the next try can.
    const release = () =>
      this.prisma.promotion.updateMany({
        where: { id: promotionId, refundClaimedAt: claimedAt },
        data: { refundClaimedAt: null },
      });

    let refund: Awaited<
      ReturnType<StripeRefundsService['createRefundFromCheckoutSession']>
    >;
    try {
      refund = await this.stripeRefunds.createRefundFromCheckoutSession({
        checkoutSessionId: promo.stripePaymentIntentId,
        amountInCents,
        // The provider answers the same to the same key for a day, errors
        // included: each failed try that is counted gives way to a new one.
        idempotencyKey: promo.refundAttempts
          ? `promotion-refund-${promotionId}-${promo.refundAttempts}`
          : `promotion-refund-${promotionId}`,
        metadata: {
          promotionId,
          type: reason,
        },
        // A refund the provider already holds for the promotion is the one.
        oncePer: 'promotionId',
      });
    } catch (err) {
      if (err instanceof RefundedOutsideError && err.inFull) {
        // Given back whole by hand: nothing is owed, so staff are not asked.
        await this.prisma.promotion.updateMany({
          where: { id: promotionId, refundClaimedAt: claimedAt },
          data: { refundClaimedAt: null, refundedAt: new Date() },
        });
        return { refunded: false, reason: 'already_refunded' };
      }
      if (err instanceof RefundedOutsideError) {
        return this.leaveToStaff(promo, claimedAt, release);
      }
      await release().catch(() => undefined);
      throw err;
    }

    // A refund the provider failed or cancelled gave no money back (the
    // same key returns it again for a day): never recorded as made.
    if (
      refund &&
      (refund.status === 'failed' || refund.status === 'canceled')
    ) {
      return this.leaveToStaff(promo, claimedAt, release, 'refund_failed');
    }

    // Asked for, and the bank has not given it back yet: it may still fail.
    // Recorded once it is known, by the end-date job, which finds the same
    // refund at the provider.
    if (refund?.status === 'pending' || refund?.status === 'requires_action') {
      await release();
      return { refunded: false, reason: 'in_progress' };
    }

    if (refund) {
      const refundedCents = refund.amount || amountInCents;
      // The budget includes VAT: the refund gives back its share of the VAT
      // of the payment, kept negative beside the amount.
      const payment = await this.prisma.transaction.findFirst({
        where: { promotionId, type: 'PROMOTION_PAYMENT', amount: { gt: 0 } },
        select: { amount: true, vatCents: true },
      });
      const vatCents =
        payment && payment.amount > 0
          ? Math.round((refundedCents * payment.vatCents) / payment.amount)
          : 0;
      const refundedAt = new Date();
      // The promotion marked refunded and the refund's ledger row are
      // written together in one transaction, or neither: when the write fails the
      // claim stays until it is stale, and the try that takes it over gets
      // the same refund back from the provider and records it.
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.promotion.update({
            where: { id: promotionId },
            data: { refundedAt, refundConfirmedAt: refundedAt },
          });
          await tx.transaction.create({
            data: {
              type: 'PROMOTION_PAYMENT',
              amount: -refundedCents,
              vatCents: vatCents > 0 ? -vatCents : 0,
              currency: (refund.currency || promo.currency).toUpperCase(),
              status: 'REFUNDED',
              // The person who paid, as on the payment refunded; the amount
              // is negative.
              senderId: promo.userId,
              promotionId,
              description: `Promotion refund (${reason})`,
              // The Stripe refund id gives this row the same DB-layer
              // duplicate protection (via Transaction.stripePaymentIntentId's
              // unique constraint) as every other Transaction —
              // a second concurrent call reusing the same idempotencyKey gets
              // the same refund.id back from Stripe, so the second create()
              // here hits the unique constraint (caught below) instead of
              // double-counting the refund.
              stripePaymentIntentId: refund.id,
            },
          });
        });
      } catch (err: unknown) {
        const isDuplicateRefundRow =
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code: string }).code === 'P2002';
        if (!isDuplicateRefundRow) {
          throw err;
        }
        // This exact refund's Transaction row is written already, so it is
        // recorded: only the mark on the promotion, rolled back with the
        // duplicate, is left to write.
        await this.prisma.promotion.updateMany({
          where: { id: promotionId, refundedAt: null },
          data: { refundedAt, refundConfirmedAt: refundedAt },
        });
      }
      return {
        refunded: true,
        amount: (refund.amount || amountInCents) / 100,
        currency: (refund.currency || promo.currency).toUpperCase(),
      };
    }

    await release();
    return { refunded: false, reason: 'skipped_unpaid' };
  }

  // Its payment holds a refund made outside (by hand in the dashboard), or
  // the provider failed its refund: not refunded again, by any path (cancel,
  // staff reject, the end-date job), and not tried again. Kept with why, and
  // staff told once, to decide what is still owed.
  private async leaveToStaff(
    promo: { id: string; status: string },
    claimedAt: Date,
    release: () => Promise<unknown>,
    reason: 'refunded_outside' | 'refund_failed' = 'refunded_outside',
  ): Promise<RefundPromotionResult> {
    const { count } = await this.prisma.promotion.updateMany({
      where: {
        id: promo.id,
        refundClaimedAt: claimedAt,
        refundSkippedAt: null,
      },
      data: {
        refundClaimedAt: null,
        refundSkippedAt: new Date(),
        refundSkippedReason: reason,
      },
    });
    if (count === 0) {
      // Left to staff already: only the claim is let go.
      await release();
      return { refunded: false, reason };
    }
    const message = `The unspent budget of promotion ${promo.id} (${promo.status}) could not be refunded (${reason}); staff must refund it`;
    this.logger.error(message);
    Sentry.captureMessage(message, {
      level: 'warning',
      tags: { area: 'promotion-unspent-refund' },
      fingerprint: ['promotion-unspent-refund-skipped', promo.id],
      extra: { promotionId: promo.id, status: promo.status, reason },
    });
    return { refunded: false, reason };
  }
}
