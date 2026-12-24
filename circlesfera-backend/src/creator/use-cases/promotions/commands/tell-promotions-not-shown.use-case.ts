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
  type NotShownReason,
  whyNotShown,
} from '../../../../common/promotions/promotion-not-shown.js';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';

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
  notShownSince: Date | null;
  notShownToldAt: Date | null;
};

// Tells whoever pays for a promotion that it is shown to nobody, and why:
// once each time it stops, as what stops it may happen in many places (its
// post is hidden, deleted or made private, its Profile too, the bank disputes
// the payment). One its buyer ended is not running, and one they paused was
// stopped by them.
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
          status: { in: [PromotionStatus.ACTIVE, PromotionStatus.PAUSED] },
          chargedAt: { not: null },
          endDate: { gt: now },
          budgetCents: { gt: 0 },
        },
        select: {
          id: true,
          userId: true,
          status: true,
          targetType: true,
          targetId: true,
          disputedAt: true,
          notShownSince: true,
          notShownToldAt: true,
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
        const reason = whyNotShown(promotion, posts.get(promotion.targetId));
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
    reason: NotShownReason | null,
    now: Date,
  ): Promise<void> {
    const { id, status, notShownSince, notShownToldAt } = promotion;
    if (!reason) {
      // Shown again: if it stops once more, its buyer is told once more.
      if (notShownSince || notShownToldAt) {
        await this.prisma.promotion.update({
          where: { id },
          data: { notShownSince: null, notShownToldAt: null },
        });
      }
      return;
    }
    const since = notShownSince ?? now;
    if (!notShownSince) {
      await this.prisma.promotion.update({
        where: { id },
        data: { notShownSince: now },
      });
    }
    if (notShownToldAt) return;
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
    { id, userId, targetId, status }: Running,
    reason: NotShownReason,
    now: Date,
  ): Promise<void> {
    // Taken before it is told, by one run only, and not once its buyer ended
    // it since it was read.
    const { count } = await this.prisma.promotion.updateMany({
      where: { id, status, notShownToldAt: null },
      data: { notShownToldAt: now },
    });
    // Nobody to tell once the account is erased.
    if (count === 0 || !userId) return;
    const recipientId = await promotionBuyerProfile(this.prisma, {
      userId,
      targetId,
    });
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
      where: { id, notShownToldAt: now },
      data: { notShownToldAt: null },
    });
  }
}
