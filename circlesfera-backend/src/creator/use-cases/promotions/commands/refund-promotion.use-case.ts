import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';

export type RefundPromotionResult =
  | { refunded: true; amount: number; currency: string }
  | {
      refunded: false;
      reason:
        | 'already_refunded'
        // Another path (cancel, staff reject, the end-date job) is refunding
        // it at this moment: that one refunds it.
        | 'in_progress'
        | 'not_charged'
        | 'no_remaining_budget'
        | 'skipped_unpaid';
    };

// How long a claim to refund a promotion holds: one older was left by a try
// that stopped half-way, and is taken over (the provider's key, the same
// for every try, answers with the refund that try made, if it made one).
const REFUND_CLAIM_MS = 10 * 60 * 1000;

@Injectable()
export class RefundPromotionUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripeService: StripeService,
  ) {}

  // Refunds what a promotion did not spend, once, whoever asks (cancel,
  // staff reject, the end-date job): the promotion is claimed first, in one
  // conditional write, so two asking at the same moment never both refund,
  // and the provider's key is the promotion's, whatever the reason, so a try
  // that stopped half-way and is taken over gets the same refund back.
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
      return { refunded: false, reason: 'already_refunded' };
    }
    if (!promo.stripePaymentIntentId || !promo.chargedAt) {
      return { refunded: false, reason: 'not_charged' };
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
      return { refunded: false, reason: 'in_progress' };
    }
    // Let go of the claim when nothing was refunded, so the next try can.
    const release = () =>
      this.prisma.promotion.updateMany({
        where: { id: promotionId, refundClaimedAt: claimedAt },
        data: { refundClaimedAt: null },
      });

    let refund: Awaited<
      ReturnType<StripeService['createRefundFromCheckoutSession']>
    >;
    try {
      refund = await this.stripeService.createRefundFromCheckoutSession({
        checkoutSessionId: promo.stripePaymentIntentId,
        amountInCents,
        idempotencyKey: `promotion-refund-${promotionId}`,
        metadata: {
          promotionId,
          type: reason,
        },
        // A refund the provider already holds for the promotion is the one.
        oncePer: 'promotionId',
      });
    } catch (err) {
      await release().catch(() => undefined);
      throw err;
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
      // written together (ADR-0021), or neither: when the write fails the
      // claim stays until it is stale, and the try that takes it over gets
      // the same refund back from the provider and records it.
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.promotion.update({
            where: { id: promotionId },
            data: { refundedAt },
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
          data: { refundedAt },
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
}
