import { Inject, Injectable } from '@nestjs/common';
import { Prisma, PromotionStatus } from '@prisma/client';
import { containsIgnoringCase } from '../../../../common/utils/like-filter.util.js';
import {
  FIRST_PROFILE_ORDER,
  withPrimaryProfile,
} from '../../../../common/utils/user-profile-shape.util.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';

@Injectable()
export class GetPromotionsQuery {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async execute(
    page = 1,
    limit = 10,
    status?: PromotionStatus,
    search?: string,
  ) {
    const skip = (page - 1) * limit;

    const where: Prisma.PromotionWhereInput = {};
    if (status) where.status = status as PromotionStatus;
    if (search) {
      where.user = {
        OR: [
          { email: containsIgnoringCase(search) },
          { profiles: { some: { username: containsIgnoringCase(search) } } },
        ],
      };
    }

    const [promotions, total] = await Promise.all([
      this.prisma.promotion.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            include: { profiles: { orderBy: FIRST_PROFILE_ORDER } },
          },
        },
      }),
      this.prisma.promotion.count({ where }),
    ]);

    const enrichedPromotions = await Promise.all(
      promotions.map(async (promo) => {
        let target: any = null;
        if (promo.targetType === 'POST') {
          target = await this.prisma.post.findUnique({
            where: { id: promo.targetId },
            include: { media: true },
          });
        } else if (promo.targetType === 'STORY') {
          const story = await this.prisma.story.findUnique({
            where: { id: promo.targetId },
          });
          // What it shows is listed as that of a post: one picture or video.
          target = story && {
            ...story,
            media: [
              {
                type: story.mediaType,
                url: story.url,
                standardUrl: story.standardUrl,
                thumbnailUrl: story.thumbnailUrl,
              },
            ],
          };
        }
        return {
          ...promo,
          user: promo.user && withPrimaryProfile(promo.user),
          target,
        };
      }),
    );

    return {
      data: enrichedPromotions,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}
