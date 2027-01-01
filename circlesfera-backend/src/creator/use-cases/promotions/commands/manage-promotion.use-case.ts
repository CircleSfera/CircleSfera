import type { AdLanguage } from '@circlesfera/shared';
import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { PromotionStatus, PromotionTargetType } from '@prisma/client';
import { eurosToCents } from '../../../../common/constants/promotion.constants.js';
import { AppException } from '../../../../common/errors/app.exception.js';
import { endWithStory } from '../../../../common/promotions/promotion-end.js';
import { PAID_ONCE_ENDED } from '../../../../common/promotions/promotion-not-shown.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeCheckoutService } from '../../../../stripe/stripe-checkout.service.js';
import { refundOfEnded } from '../own-promotion.js';
import { RefundPromotionUseCase } from './refund-promotion.use-case.js';

// Prisma row + money fields (guards IDE lag after cents migration).
type PromotionRow = Awaited<
  ReturnType<PrismaService['promotion']['findFirstOrThrow']>
> & {
  budgetCents: number;
  dailyBudgetCents: number | null;
};

@Injectable()
export class ManagePromotionUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeCheckoutService)
    private readonly stripeCheckout: StripeCheckoutService,
    @Inject(RefundPromotionUseCase)
    private readonly refundPromotionUseCase: RefundPromotionUseCase,
  ) {}

  private asRow(
    promo: Awaited<ReturnType<PrismaService['promotion']['findFirstOrThrow']>>,
  ): PromotionRow {
    return promo as PromotionRow;
  }

  private async requireOwnedPromotion(userId: string, promotionId: string) {
    const promo = await this.prisma.promotion.findFirst({
      where: { id: promotionId, userId },
    });
    if (!promo) {
      throw AppException.NotFound(
        ErrorCode.PROMOTION_NOT_FOUND,
        'Promotion not found',
      );
    }
    return this.asRow(promo);
  }

  async pausePromotion(userId: string, promotionId: string) {
    const promo = await this.requireOwnedPromotion(userId, promotionId);

    if (promo.status === PromotionStatus.PAUSED) {
      return promo;
    }
    if (promo.status !== PromotionStatus.ACTIVE) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_NOT_ACTIVE,
        'Only active promotions can be paused',
      );
    }
    if (promo.endDate <= new Date()) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_ENDED,
        'Cannot pause an expired promotion',
      );
    }

    return this.move(
      userId,
      promotionId,
      PromotionStatus.ACTIVE,
      PromotionStatus.PAUSED,
    );
  }

  // From one state to another, unless it left the first one meanwhile: one
  // that ended is never brought back.
  private async move(
    userId: string,
    promotionId: string,
    from: PromotionStatus,
    to: PromotionStatus,
  ) {
    const { count } = await this.prisma.promotion.updateMany({
      where: { id: promotionId, status: from },
      data: { status: to },
    });
    const promo = await this.requireOwnedPromotion(userId, promotionId);
    if (count === 0 && promo.status !== to) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_CHANGED,
        'The promotion has changed meanwhile',
      );
    }
    return promo;
  }

  async resumePromotion(userId: string, promotionId: string) {
    const promo = await this.requireOwnedPromotion(userId, promotionId);

    if (promo.status === PromotionStatus.ACTIVE) {
      return promo;
    }
    if (promo.status !== PromotionStatus.PAUSED) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_NOT_PAUSED,
        'Only paused promotions can be resumed',
      );
    }
    if (promo.endDate <= new Date()) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_ENDED,
        'Cannot resume an expired promotion',
      );
    }
    if (promo.budgetCents <= 0) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_NO_BUDGET,
        'Cannot resume a promotion with no budget',
      );
    }

    return this.move(
      userId,
      promotionId,
      PromotionStatus.PAUSED,
      PromotionStatus.ACTIVE,
    );
  }

  async cancelPromotion(userId: string, promotionId: string) {
    const promo = await this.requireOwnedPromotion(userId, promotionId);

    if (promo.status === PromotionStatus.COMPLETED) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_ENDED,
        'Cannot cancel completed promotion',
      );
    }
    if (promo.status === PromotionStatus.CANCELLED) {
      const money = refundOfEnded(promo);
      return {
        ...promo,
        refund: {
          amountCents: 0,
          amount: 0,
          currency: promo.currency,
          status:
            money === 'DONE'
              ? 'already_refunded'
              : money === 'UNDER_WAY'
                ? 'in_progress'
                : 'none',
        },
      };
    }
    if (
      promo.status !== PromotionStatus.ACTIVE &&
      promo.status !== PromotionStatus.PAUSED &&
      promo.status !== PromotionStatus.PENDING
    ) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_CLOSED,
        `Cannot cancel promotion in status ${promo.status}`,
      );
    }

    let refundResult: {
      amountCents: number;
      amount: number;
      currency: string;
      status: 'succeeded' | 'skipped_unpaid' | 'in_progress' | 'none';
    } = { amountCents: 0, amount: 0, currency: promo.currency, status: 'none' };

    if (
      promo.status === PromotionStatus.PENDING &&
      promo.stripePaymentIntentId
    ) {
      try {
        await this.stripeCheckout.expireCheckoutSession(
          promo.stripePaymentIntentId,
        );
      } catch (_err) {
        // Ignore
      }
    }

    const wasCharged =
      promo.status === PromotionStatus.ACTIVE ||
      promo.status === PromotionStatus.PAUSED ||
      Boolean(promo.chargedAt);

    // Delegates the actual Stripe refund + Transaction ledger write to
    // RefundPromotionUseCase (also used by admin promotion rejection) so
    // there is exactly one place that decides how a promotion refund moves
    // money and records it, a Transaction row for the refund included.
    if (wasCharged && !promo.refundedAt && promo.stripePaymentIntentId) {
      try {
        const result = await this.refundPromotionUseCase.execute(
          promotionId,
          'user-cancel',
        );
        if (result.refunded) {
          const cents = Math.round(result.amount * 100);
          refundResult = {
            amountCents: cents,
            amount: result.amount,
            currency: result.currency,
            status: 'succeeded',
          };
        } else if (
          result.reason === 'skipped_unpaid' ||
          // Another try (a second tap, the end-date job) holds the refund:
          // that one refunds it, or, when it fails, the end-date job does
          // once it lets go. Under way, never "nothing to refund".
          result.reason === 'in_progress'
        ) {
          refundResult = {
            amountCents: 0,
            amount: 0,
            currency: promo.currency,
            status: result.reason,
          };
        }
        // 'not_charged' / 'no_remaining_budget' / 'already_refunded':
        // nothing to refund — refundResult stays 'none'. 'refunded_outside'
        // (its payment holds a refund made by hand): nothing refunded, left
        // to staff, so no refund is told either. 'disputed': the end-date job
        // refunds it if the bank leaves the payment with us.
      } catch (_err) {
        throw AppException.BadRequest(
          ErrorCode.PROMOTION_REFUND_FAILED,
          'Could not process refund. Promotion was not cancelled; please retry.',
        );
      }
    }

    // Not over a rejection made since it was read: its owner was told of it,
    // and may appeal it.
    await this.prisma.promotion.updateMany({
      where: { id: promotionId, status: { not: PromotionStatus.REJECTED } },
      data: {
        status: PromotionStatus.CANCELLED,
        endDate: new Date(),
        ...(refundResult.status === 'succeeded'
          ? { refundedAt: new Date() }
          : {}),
      },
    });
    const updated = await this.requireOwnedPromotion(userId, promotionId);
    // Paid while it was being cancelled: the job that refunds those gives it
    // all back, and its buyer is told so.
    if (!promo.chargedAt && updated.chargedAt) {
      await this.prisma.promotion.updateMany({
        where: { id: promotionId },
        data: { notShownReason: PAID_ONCE_ENDED },
      });
    }

    return { ...updated, refund: refundResult };
  }

  // A story is shown to nobody once it ends, so neither is its promotion: a
  // later date is the end of the story, and one already over is not reopened.
  private async endWithItsStory(end: Date, storyId: string): Promise<Date> {
    const story = await this.prisma.story.findUnique({
      where: { id: storyId },
      select: { expiresAt: true },
    });
    if (!story) {
      throw AppException.NotFound(ErrorCode.STORY_NOT_FOUND, 'Story not found');
    }
    if (story.expiresAt <= new Date()) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_ENDED,
        'The promoted story has ended',
      );
    }
    return endWithStory(end, story);
  }

  async updatePromotion(
    userId: string,
    promotionId: string,
    data: {
      countries?: string[];
      languages?: AdLanguage[];
      endDate?: string;
      dailyBudget?: number;
      dailyBudgetCents?: number;
    },
  ) {
    const promo = await this.requireOwnedPromotion(userId, promotionId);
    if (
      promo.status !== PromotionStatus.ACTIVE &&
      promo.status !== PromotionStatus.PENDING &&
      promo.status !== PromotionStatus.PAUSED
    ) {
      throw AppException.BadRequest(
        ErrorCode.PROMOTION_CLOSED,
        'Only active, paused, or pending promotions can be edited',
      );
    }

    let endDate: Date | undefined;
    if (data.endDate) {
      endDate = new Date(data.endDate);
      if (Number.isNaN(endDate.getTime()) || endDate <= new Date()) {
        throw AppException.BadRequest(
          ErrorCode.PROMOTION_END_DATE_PAST,
          'endDate must be a future date',
        );
      }
      if (promo.targetType === PromotionTargetType.STORY) {
        endDate = await this.endWithItsStory(endDate, promo.targetId);
      }
    }

    const dailyBudgetCents =
      data.dailyBudgetCents !== undefined
        ? data.dailyBudgetCents
        : data.dailyBudget !== undefined
          ? eurosToCents(data.dailyBudget)
          : undefined;

    return this.asRow(
      await this.prisma.promotion.update({
        where: { id: promotionId },
        data: {
          ...(data.countries !== undefined
            ? {
                countries: data.countries.length
                  ? data.countries.join(',')
                  : null,
              }
            : {}),
          languages: data.languages,
          ...(dailyBudgetCents !== undefined ? { dailyBudgetCents } : {}),
          ...(endDate ? { endDate } : {}),
        },
      }),
    );
  }
}
