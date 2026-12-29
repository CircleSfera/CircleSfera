import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { NotificationType, PromotionStatus } from '@prisma/client';
import {
  PROMOTABLE_POST_SELECT,
  type PromotablePost,
} from '../../../../common/promotions/promotable-post.js';
import {
  PROMOTABLE_STORY_SELECT,
  type PromotableStory,
} from '../../../../common/promotions/promotable-story.js';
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
// once each time it stops and again when the reason changes, as what stops it
// may happen in many places (its post or story is hidden, deleted or made
// private, its Profile too, the bank disputes the payment). One its buyer ended
// is not running, and one they paused was stopped by them. One paid when it was
// already rejected or cancelled is told too, as nothing else says that its
// money goes back. One whose story ended is not: its buyer knew when it would,
// and what it did not spend is given back at its end date.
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
    } catch (error) {
      this.logger.error('Could not look at the running promotions', error);
      return;
    }
    if (running.length === 0) return;
    const promoted = (type: string) => ({
      id: {
        in: running.flatMap(({ targetType, targetId }) =>
          targetType === type ? [targetId] : [],
        ),
      },
    });
    const [posts, stories] = await Promise.all([
      this.byId<PromotablePost>(
        'posts',
        this.prisma.post.findMany({
          where: promoted('POST'),
          select: PROMOTABLE_POST_SELECT,
        }),
      ),
      this.byId<PromotableStory>(
        'stories',
        this.prisma.story.findMany({
          where: promoted('STORY'),
          select: PROMOTABLE_STORY_SELECT,
        }),
      ),
    ]);
    // Each on its own: one that fails is looked at again on the next run.
    for (const promotion of running) {
      // What could not be read is not gone: nothing is said of it this time.
      if (promotion.targetType === 'POST' && !posts) continue;
      if (promotion.targetType === 'STORY' && !stories) continue;
      try {
        const isRunning = RUNNING.includes(promotion.status);
        const post = posts?.get(promotion.targetId);
        const story = stories?.get(promotion.targetId);
        // The end of its story is no news. A payment in dispute still is.
        const hasEnded = !!story && story.expiresAt <= now;
        if (isRunning && hasEnded && !promotion.disputedAt) continue;
        const reason = isRunning
          ? whyNotShown(promotion, { post, story }, now)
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

  // What was found, or null when it could not be read: posts and stories are
  // read each on their own, so that one kind never stops the other.
  private async byId<T extends { id: string }>(
    what: string,
    reading: Promise<T[]>,
  ): Promise<Map<string, T> | null> {
    try {
      return new Map((await reading).map((one) => [one.id, one]));
    } catch (error) {
      this.logger.error(`Could not read the promoted ${what}`, error);
      return null;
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
    { id, userId, targetType, targetId, status, notShownTold }: Running,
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
    let isDone = false;
    try {
      const recipientId = await promotionBuyerProfile(
        this.prisma,
        { userId, targetId },
        now,
      );
      isDone =
        !recipientId ||
        !!(await this.notifications.create({
          recipientId,
          type: NotificationType.PAYMENT,
          notice: {
            key: 'promotion_not_shown',
            reason,
            ...(targetType === 'STORY' && { ofStory: true }),
          },
          targetType: 'promotion_not_shown',
          targetId: id,
        }));
    } finally {
      // It could not be written, or failed on the way: the next run tries
      // again.
      if (!isDone) {
        await this.prisma.promotion.updateMany({
          where: { id, notShownTold: reason },
          data: { notShownTold },
        });
      }
    }
  }
}
