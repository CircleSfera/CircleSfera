import { Inject, Injectable } from '@nestjs/common';
import { PromotionStatus, PromotionTargetType } from '@prisma/client';
import {
  type NotPromotable,
  PROMOTABLE_POST_SELECT,
  whyNotPromotable,
} from '../../../../common/promotions/promotable-post.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { ownPromotion } from '../own-promotion.js';

@Injectable()
export class GetPromotionsQuery {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async execute(userId: string, page = 1, limit = 10) {
    await this.prisma.promotion.updateMany({
      where: {
        userId,
        status: { in: [PromotionStatus.ACTIVE, PromotionStatus.PAUSED] },
        endDate: { lt: new Date() },
      },
      data: { status: PromotionStatus.COMPLETED },
    });

    const where = {
      userId,
      status: {
        in: [
          PromotionStatus.ACTIVE,
          PromotionStatus.PAUSED,
          PromotionStatus.COMPLETED,
          PromotionStatus.PENDING,
          PromotionStatus.CANCELLED,
        ],
      },
    };

    const [data, total] = await Promise.all([
      this.prisma.promotion.findMany({
        where,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.promotion.count({ where }),
    ]);

    const enriched = await Promise.all(
      data.map(async (promo) => {
        let target: {
          caption?: string | null;
          thumbnail?: string | null;
          type?: string;
        } | null = null;
        // Why one that is running is shown to nobody, if so.
        let notShown: NotPromotable | 'PAYMENT_DISPUTED' | null = null;

        if (promo.targetType === PromotionTargetType.POST) {
          const post = await this.prisma.post.findUnique({
            where: { id: promo.targetId },
            select: {
              ...PROMOTABLE_POST_SELECT,
              caption: true,
              type: true,
              media: { take: 1, select: { url: true, type: true } },
            },
          });
          if (promo.status === PromotionStatus.ACTIVE) {
            notShown = whyNotPromotable(post);
          }
          if (post) {
            target = {
              caption: post.caption,
              thumbnail: post.media?.[0]?.url || null,
              type: post.type,
            };
          }
        } else if (promo.targetType === PromotionTargetType.STORY) {
          const story = await this.prisma.story.findUnique({
            where: { id: promo.targetId },
            select: { url: true, mediaType: true },
          });
          if (story) {
            target = {
              caption: null,
              thumbnail: story.url,
              type: 'STORY',
            };
          }
        } else if (promo.targetType === PromotionTargetType.PROFILE) {
          const profile = await this.prisma.profile.findUnique({
            where: { id: promo.targetId },
            select: { username: true, avatar: true },
          });
          if (profile) {
            target = {
              caption: profile.username,
              thumbnail: profile.avatar,
              type: 'PROFILE',
            };
          }
        }

        // Whatever its post is, or whether it is paused.
        if (
          promo.disputedAt &&
          (promo.status === PromotionStatus.ACTIVE ||
            promo.status === PromotionStatus.PAUSED)
        ) {
          notShown = 'PAYMENT_DISPUTED';
        }

        // Wire money as integer cents (budgetCents / dailyBudgetCents).
        // `peopleReached` is the different people it reached;
        // `reach` counts a person once a day, as charged.
        return {
          ...ownPromotion(promo),
          target,
          notShown,
        };
      }),
    );

    return {
      data: enriched,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }
}
