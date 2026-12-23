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
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

const unpaid = () =>
  new BadRequestException(
    'The payment of this promotion is disputed or was refunded',
  );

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
  ) {}

  async execute(
    adminId: string,
    promotionId: string,
    status: PromotionStatus,
    note?: string,
  ) {
    const promo = await this.prisma.promotion.findUnique({
      where: { id: promotionId },
    });

    if (!promo) {
      throw new NotFoundException('Promotion not found');
    }

    // Nobody pays for it: the bank disputes its payment, or it was given back.
    if (
      status === PromotionStatus.ACTIVE &&
      (promo.disputedAt || promo.refundedAt)
    ) {
      throw unpaid();
    }

    // The notice says money came back only when it did, and that it is on
    // its way only when another try holds it.
    let refunded = false;
    let refundUnderWay = false;
    if (
      status === PromotionStatus.REJECTED &&
      (promo.status === PromotionStatus.ACTIVE ||
        promo.status === PromotionStatus.PAUSED ||
        Boolean(promo.chargedAt))
    ) {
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
      const approved = status === PromotionStatus.ACTIVE;
      const { count } = await tx.promotion.updateMany({
        where: {
          id: promotionId,
          ...(approved && { disputedAt: null, refundedAt: null }),
        },
        data: {
          status: status as PromotionStatus,
          // The reason stays with the promotion, for the appeal.
          rejectionReason:
            status === PromotionStatus.REJECTED ? (note ?? null) : null,
          reviewedAt: new Date(),
        },
      });
      if (count === 0) throw unpaid();
      const decided = await tx.promotion.findUniqueOrThrow({
        where: { id: promotionId },
      });
      await this.logAdminAction.execute(
        adminId,
        status === PromotionStatus.ACTIVE
          ? AdminAction.PROMOTION_APPROVED
          : AdminAction.PROMOTION_REJECTED,
        'promotion',
        promotionId,
        `Status changed to ${status}${note ? `: ${note}` : ''}`,
        undefined,
        tx,
      );
      return decided;
    });

    const recipientProfile = await this.prisma.profile.findFirst({
      where: { userId: promo.userId },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (recipientProfile) {
      await this.notificationsService.create({
        recipientId: recipientProfile.id,
        type: NotificationType.MODERATION,
        notice:
          status === PromotionStatus.ACTIVE
            ? { key: 'promotion_approved' }
            : {
                key: 'promotion_rejected',
                note,
                refunded,
                ...(refundUnderWay ? { refundUnderWay } : {}),
              },
        // About the promotion, not the post: a rejection is appealed as
        // the promotion's, never as a post removed.
        targetType:
          status === PromotionStatus.ACTIVE
            ? 'promotion_approved'
            : 'promotion_rejected',
        targetId: promotionId,
      });
    }

    return updated;
  }
}
