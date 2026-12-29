import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PromotionStatus, PromotionTargetType } from '@prisma/client';
import { PROMOTABLE_POST_SELECT } from '../../../../common/promotions/promotable-post.js';
import { PROMOTABLE_STORY_SELECT } from '../../../../common/promotions/promotable-story.js';
import {
  type Promoted,
  whyNotShown,
} from '../../../../common/promotions/promotion-not-shown.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { ownPromotion, refundOfEnded } from '../own-promotion.js';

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
          PromotionStatus.REJECTED,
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
          // The thumbnail is the video itself, which has no cover: it cannot
          // be drawn as a picture.
          isVideo?: boolean;
          type?: string;
          // When a story ends: until then it may be promoted again.
          expiresAt?: Date;
        } | null = null;
        let promoted: Promoted = {};

        if (promo.targetType === PromotionTargetType.POST) {
          const post = await this.prisma.post.findUnique({
            where: { id: promo.targetId },
            select: {
              ...PROMOTABLE_POST_SELECT,
              caption: true,
              type: true,
              media: {
                take: 1,
                select: { url: true, thumbnailUrl: true, type: true },
              },
            },
          });
          promoted = { post };
          if (post) {
            const media = post.media[0];
            target = {
              caption: post.caption,
              thumbnail: media?.thumbnailUrl || media?.url || null,
              isVideo: media?.type === 'video' && !media.thumbnailUrl,
              type: post.type,
            };
          }
        } else if (promo.targetType === PromotionTargetType.STORY) {
          const story = await this.prisma.story.findUnique({
            where: { id: promo.targetId },
            select: {
              ...PROMOTABLE_STORY_SELECT,
              url: true,
              thumbnailUrl: true,
              mediaType: true,
            },
          });
          promoted = { story };
          if (story) {
            target = {
              caption: null,
              thumbnail: story.thumbnailUrl || story.url,
              isVideo: story.mediaType === 'video' && !story.thumbnailUrl,
              type: 'STORY',
              expiresAt: story.expiresAt,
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

        // Why one that is running is shown to nobody, if so. One that is
        // paused says so only of its payment.
        const reason = whyNotShown(promo, promoted);
        const notShown =
          promo.status === PromotionStatus.ACTIVE ||
          (promo.status === PromotionStatus.PAUSED &&
            reason === 'PAYMENT_DISPUTED')
            ? reason
            : null;

        // Wire money as integer cents (budgetCents / dailyBudgetCents).
        // `peopleReached` is the different people it reached;
        // `reach` counts a person once a day, as charged.
        return {
          ...ownPromotion(promo),
          target,
          notShown,
          moneyBack:
            promo.status === PromotionStatus.REJECTED
              ? refundOfEnded(promo)
              : null,
        };
      }),
    );

    return {
      data: enriched,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // How one of the person's own promotions stands, for whoever comes back
  // from paying for it: staff may have rejected it meanwhile.
  async state(
    userId: string,
    id: string,
  ): Promise<{ status: PromotionStatus }> {
    const promotion = await this.prisma.promotion.findFirst({
      where: { id, userId },
      select: { status: true },
    });
    if (!promotion) throw new NotFoundException('Promotion not found');
    return promotion;
  }
}
