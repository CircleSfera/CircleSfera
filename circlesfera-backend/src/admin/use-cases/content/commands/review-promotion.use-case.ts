import { ErrorCode, type PromotionRejectionRule } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AdminAction, NotificationType, PromotionStatus } from '@prisma/client';
import { AppException } from '../../../../common/errors/app.exception.js';
import { promotionBuyerProfile } from '../../../../common/promotions/promotion-buyer.js';
import { RefundPromotionUseCase } from '../../../../creator/use-cases/promotions/commands/refund-promotion.use-case.js';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

// The ones staff can still reject: not paid yet, shown or paused.
const OPEN: PromotionStatus[] = [
  PromotionStatus.PENDING,
  PromotionStatus.ACTIVE,
  PromotionStatus.PAUSED,
];

const over = () =>
  AppException.BadRequest(
    ErrorCode.PROMOTION_CLOSED,
    'This promotion is over: there is nothing to reject',
  );

// Staff reject a promotion, paid or not. They never approve one: it is shown
// as soon as it is paid, and never before.
@Injectable()
export class ReviewPromotionUseCase {
  private readonly logger = new Logger(ReviewPromotionUseCase.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(LogAdminActionUseCase)
    private readonly logAdminAction: LogAdminActionUseCase,
    @Inject(RefundPromotionUseCase)
    private readonly refundPromotion: RefundPromotionUseCase,
    @Inject(StripeService) private readonly stripeService: StripeService,
  ) {}

  async execute(
    adminId: string,
    promotionId: string,
    { rule, reason }: { rule: PromotionRejectionRule; reason: string },
  ) {
    const promo = await this.prisma.promotion.findUnique({
      where: { id: promotionId },
      select: { status: true },
    });
    if (!promo) {
      throw AppException.NotFound(
        ErrorCode.PROMOTION_NOT_FOUND,
        'Promotion not found',
      );
    }
    if (!OPEN.includes(promo.status)) throw over();

    // Before its refund, whose notice ends a promotion that is running: the
    // decision would be lost. Never without its record: one that fails takes
    // the other with it, and staff decide again.
    const rejected = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.promotion.updateMany({
        // Not one its owner cancelled, or that ended, since it was read.
        where: { id: promotionId, status: { in: OPEN } },
        data: {
          status: PromotionStatus.REJECTED,
          // They stay with the promotion, for the appeal.
          rejectionRule: rule,
          rejectionReason: reason,
          reviewedAt: new Date(),
        },
      });
      if (count === 0) throw over();
      await this.logAdminAction.execute(
        adminId,
        AdminAction.PROMOTION_REJECTED,
        'promotion',
        promotionId,
        `Status changed to REJECTED (${rule}): ${reason}`,
        undefined,
        tx,
      );
      return tx.promotion.findUniqueOrThrow({ where: { id: promotionId } });
    });

    const refund = rejected.chargedAt
      ? await this.refund(promotionId)
      : { refunded: false };
    if (!rejected.chargedAt && rejected.stripePaymentIntentId) {
      // Its payment page is closed. One paid at this very moment is refunded
      // by the job that refunds what a promotion did not spend.
      await this.stripeService
        .expireCheckoutSession(rejected.stripePaymentIntentId)
        .catch(() => undefined);
    }

    if (rule === 'BUYER_UNDER_18' && rejected.userId) {
      await this.closeOpenPayments(rejected.userId);
    }

    // Nobody to tell once the account is erased.
    const recipientId =
      rejected.userId &&
      (await promotionBuyerProfile(this.prisma, {
        userId: rejected.userId,
        targetId: rejected.targetId,
      }));
    if (recipientId) {
      await this.notificationsService.create({
        recipientId,
        type: NotificationType.MODERATION,
        notice: {
          key: 'promotion_rejected',
          rule,
          reason,
          ...(rejected.targetType === 'STORY' && { ofStory: true }),
          ...refund,
        },
        // About the promotion, not the post: a rejection is appealed as
        // the promotion's, never as a post removed.
        targetType: 'promotion_rejected',
        targetId: promotionId,
      });
    }

    return rejected;
  }

  // Whoever is under 18 pays for nothing else: the payment pages they have
  // open are closed, as no new one opens. One that cannot be closed ends by
  // itself within a day, and holds neither the rejection nor the others back.
  private async closeOpenPayments(userId: string): Promise<void> {
    try {
      const [unpaid, campaigns, user] = await Promise.all([
        this.prisma.promotion.findMany({
          where: {
            userId,
            status: PromotionStatus.PENDING,
            chargedAt: null,
            stripePaymentIntentId: { not: null },
          },
          select: { stripePaymentIntentId: true },
        }),
        // Paid under the company's own customer, not the person's.
        this.prisma.adCampaignPayment.findMany({
          where: {
            userId,
            status: 'PENDING',
            checkoutSessionId: { not: null },
          },
          select: { checkoutSessionId: true },
        }),
        this.prisma.user.findUnique({
          where: { id: userId },
          select: { stripeCustomerId: true },
        }),
      ]);
      const pages = new Set([
        ...unpaid.flatMap(({ stripePaymentIntentId: page }) => page ?? []),
        ...campaigns.flatMap(({ checkoutSessionId: page }) => page ?? []),
      ]);
      if (user?.stripeCustomerId) {
        const open = await this.stripeService.listOpenCheckoutSessions(
          user.stripeCustomerId,
        );
        for (const { id } of open) pages.add(id);
      }
      const closed = await Promise.allSettled(
        [...pages].map((page) =>
          this.stripeService.expireCheckoutSession(page),
        ),
      );
      const left = closed.filter(({ status }) => status === 'rejected').length;
      if (left > 0) {
        this.logger.warn(`${left} open payment pages could not be closed`);
      }
    } catch (error) {
      this.logger.warn('The open payment pages could not be read', error);
    }
  }

  // What is told of the money: that it came back only when it did, and that it
  // is on its way when another try holds it or this one failed, as the job
  // that refunds what a promotion did not spend tries again. One left to staff
  // is told no refund at all.
  private async refund(
    promotionId: string,
  ): Promise<{ refunded: boolean; refundUnderWay?: true }> {
    try {
      const result = await this.refundPromotion.execute(
        promotionId,
        'admin-reject',
      );
      if (result.refunded || result.reason === 'already_refunded') {
        return { refunded: true };
      }
      return result.reason === 'in_progress'
        ? { refunded: false, refundUnderWay: true }
        : { refunded: false };
    } catch (error) {
      this.logger.warn(
        `The rejected promotion ${promotionId} could not be refunded yet`,
        error,
      );
      return { refunded: false, refundUnderWay: true };
    }
  }
}
