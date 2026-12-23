import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdminAction, NotificationType, PromotionStatus } from '@prisma/client';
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
  new BadRequestException('This promotion is over: there is nothing to reject');

// Staff reject a promotion, paid or not. They never approve one: it is shown
// as soon as it is paid, and never before.
@Injectable()
export class ReviewPromotionUseCase {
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

  async execute(adminId: string, promotionId: string, note: string) {
    const promo = await this.prisma.promotion.findUnique({
      where: { id: promotionId },
    });

    if (!promo) {
      throw new NotFoundException('Promotion not found');
    }

    if (!OPEN.includes(promo.status)) throw over();
    const paid =
      promo.status !== PromotionStatus.PENDING || promo.chargedAt !== null;

    // The notice says money came back only when it did, and that it is on
    // its way only when another try holds it.
    let refunded = false;
    let refundUnderWay = false;
    if (paid) {
      try {
        const result = await this.refundPromotion.execute(
          promotionId,
          'admin-reject',
        );
        // Refunded before counts too: a first try that gave the money back
        // may have failed to keep the decision.
        refunded = result.refunded || result.reason === 'already_refunded';
        // Held by another try (the owner's cancel, the end-date job): that
        // one refunds it, or, when it fails, the end-date job does once it
        // lets go. It is not refunded yet, and that try may still find
        // nothing to refund, so the notice says only that it is under way.
        // One left to staff ('refunded_outside') is told no refund at all.
        refundUnderWay = !result.refunded && result.reason === 'in_progress';
      } catch (err) {
        throw new BadRequestException(
          `Could not refund promotion before reject: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // Never a decision without its record: one that fails takes the other
    // with it, and staff decide again.
    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.promotion.updateMany({
        // Not one its owner cancelled, or that ended, since it was read.
        where: { id: promotionId, status: { in: OPEN } },
        data: {
          status: PromotionStatus.REJECTED,
          // The reason stays with the promotion, for the appeal.
          rejectionReason: note,
          reviewedAt: new Date(),
        },
      });
      if (count === 0) throw over();
      const decided = await tx.promotion.findUniqueOrThrow({
        where: { id: promotionId },
      });
      await this.logAdminAction.execute(
        adminId,
        AdminAction.PROMOTION_REJECTED,
        'promotion',
        promotionId,
        `Status changed to REJECTED: ${note}`,
        undefined,
        tx,
      );
      return decided;
    });

    // Its payment page is closed. One paid at this very moment is refunded by
    // the job that refunds what a promotion did not spend.
    if (!paid && promo.stripePaymentIntentId) {
      await this.stripeService
        .expireCheckoutSession(promo.stripePaymentIntentId)
        .catch(() => undefined);
    }

    const recipientProfile = await this.prisma.profile.findFirst({
      where: { userId: promo.userId },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (recipientProfile) {
      await this.notificationsService.create({
        recipientId: recipientProfile.id,
        type: NotificationType.MODERATION,
        notice: {
          key: 'promotion_rejected',
          note,
          refunded,
          ...(refundUnderWay ? { refundUnderWay } : {}),
        },
        // About the promotion, not the post: a rejection is appealed as
        // the promotion's, never as a post removed.
        targetType: 'promotion_rejected',
        targetId: promotionId,
      });
    }

    return updated;
  }
}
