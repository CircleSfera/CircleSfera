import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { NotificationType, PromotionStatus } from '@prisma/client';
import {
  PROMOTABLE_POST_SELECT,
  type PromotablePost,
} from '../../../../common/promotions/promotable-post.js';
import { promotionBuyerProfile } from '../../../../common/promotions/promotion-buyer.js';
import {
  type NotShownNotice,
  PAID_ONCE_ENDED,
  whyNotShown,
} from '../../../../common/promotions/promotion-not-shown.js';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { REFUND_CLAIM_MS } from './refund-promotion.use-case.js';

// A post is checked again each time it is edited, most often in minutes: its
// buyer is told only when that takes longer.
export const REVIEW_WORTH_TELLING_MS = 30 * 60_000;

type Running = {
  id: string;
  userId: string | null;
  status: PromotionStatus;
  targetType: string;
  targetId: string;
  disputedAt: Date | null;
  notShownReason: string | null;
  notShownSince: Date | null;
  notShownTold: string | null;
};

const RUNNING: PromotionStatus[] = [
  PromotionStatus.ACTIVE,
  PromotionStatus.PAUSED,
];

// Tells whoever pays for a promotion that it is shown to nobody, and why:
// once each time it stops and again when the reason changes, as what stops it may happen in many places (its
// post is hidden, deleted or made private, its Profile too, the bank disputes
// the payment). One its buyer ended is not running, and one they paused was
// stopped by them. One paid when it was already rejected or cancelled is told
// too, as nothing else says that its money goes back.
@Injectable()
export class TellPromotionsNotShownUseCase {
  private readonly logger = new Logger(TellPromotionsNotShownUseCase.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationsService)
    private readonly notifications: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async execute(now = new Date()): Promise<void> {
    let running: Running[];
    let posts: Map<string, PromotablePost>;
    try {
      running = await this.prisma.promotion.findMany({
        where: {
          OR: [
            {
              status: { in: RUNNING },
              chargedAt: { not: null },
              endDate: { gt: now },
              budgetCents: { gt: 0 },
            },
            {
              status: {
                in: [PromotionStatus.CANCELLED, PromotionStatus.REJECTED],
              },
              notShownReason: PAID_ONCE_ENDED,
              notShownTold: null,
              disputedAt: null,
            },
          ],
        },
        select: {
          id: true,
          userId: true,
          status: true,
          targetType: true,
          targetId: true,
          disputedAt: true,
          notShownReason: true,
          notShownSince: true,
          notShownTold: true,
        },
      });
      if (running.length === 0) return;
      const found = await this.prisma.post.findMany({
        where: { id: { in: running.map(({ targetId }) => targetId) } },
        select: PROMOTABLE_POST_SELECT,
      });
      posts = new Map(found.map((post) => [post.id, post]));
    } catch (error) {
      this.logger.error('Could not look at the running promotions', error);
      return;
    }
    // Each on its own: one that fails is looked at again on the next run.
    for (const promotion of running) {
      try {
        const reason = RUNNING.includes(promotion.status)
          ? whyNotShown(promotion, posts.get(promotion.targetId))
          : PAID_ONCE_ENDED;
        await this.follow(promotion, reason, now);
      } catch (error) {
        this.logger.error(
          `Could not tell that promotion ${promotion.id} is not shown`,
          error,
        );
      }
    }
  }

  private async follow(
    promotion: Running,
    reason: NotShownNotice | null,
    now: Date,
  ): Promise<void> {
    const { id, status, notShownReason, notShownTold } = promotion;
    if (!reason) {
      // Shown again: if it stops once more, its buyer is told once more.
      if (notShownReason || notShownTold) {
        await this.prisma.promotion.update({
          where: { id },
          data: {
            notShownReason: null,
            notShownSince: null,
            notShownTold: null,
          },
        });
      }
      return;
    }
    let since = promotion.notShownSince ?? now;
    if (notShownReason !== reason) {
      since = now;
      await this.prisma.promotion.update({
        where: { id },
        data: { notShownReason: reason, notShownSince: now },
      });
    }
    if (notShownTold === reason) return;
    if (status === PromotionStatus.PAUSED && reason !== 'PAYMENT_DISPUTED') {
      return;
    }
    if (
      reason === ErrorCode.CONTENT_UNDER_REVIEW &&
      now.getTime() - since.getTime() < REVIEW_WORTH_TELLING_MS
    ) {
      return;
    }
    await this.tell(promotion, reason, now);
  }

  private async tell(
    { id, userId, targetId, status, notShownTold }: Running,
    reason: NotShownNotice,
    now: Date,
  ): Promise<void> {
    // Taken before it is told, by one run only, and not once its buyer ended
    // it since it was read, nor while they do: its refund comes first.
    const { count } = await this.prisma.promotion.updateMany({
      where: {
        id,
        status,
        notShownTold,
        ...(reason === PAID_ONCE_ENDED
          ? {}
          : {
              refundedAt: null,
              OR: [
                { refundClaimedAt: null },
                // Left by a try that stopped half-way.
                {
                  refundClaimedAt: {
                    lt: new Date(now.getTime() - REFUND_CLAIM_MS),
                  },
                },
              ],
            }),
      },
      data: { notShownTold: reason },
    });
    // Nobody to tell once the account is erased.
    if (count === 0 || !userId) return;
    const recipientId = await promotionBuyerProfile(
      this.prisma,
      { userId, targetId },
      now,
    );
    if (!recipientId) return;
    const told = await this.notifications.create({
      recipientId,
      type: NotificationType.PAYMENT,
      notice: { key: 'promotion_not_shown', reason },
      targetType: 'promotion_not_shown',
      targetId: id,
    });
    if (told) return;
    // It could not be written: the next run tries again.
    await this.prisma.promotion.updateMany({
      where: { id, notShownTold: reason },
      data: { notShownTold },
    });
  }
}
