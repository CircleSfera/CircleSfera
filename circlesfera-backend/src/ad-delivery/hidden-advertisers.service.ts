import {
  HIDDEN_ADVERTISERS_MAX,
  type HiddenAdvertiser,
} from '@circlesfera/shared';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

// The Profiles that have not blocked any of the person's.
const seenBy = (userId: string) =>
  ({
    blocking: { none: { blocked: { userId } } },
  }) satisfies Prisma.ProfileWhereInput;

// The advertisers a person does not want to see: neither the ads nor the
// promoted posts of theirs, on any Profile of the person. What they post is
// not affected: that is what muting and blocking are for.
@Injectable()
export class HiddenAdvertisersService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // The last one hidden first. Not one that has blocked the person since:
  // they are shown nothing of it, its name included.
  async list(userId: string): Promise<HiddenAdvertiser[]> {
    const hidden = await this.prisma.hiddenAdvertiser.findMany({
      where: { userId, profile: seenBy(userId) },
      orderBy: { createdAt: 'desc' },
      select: {
        createdAt: true,
        profile: { select: { id: true, username: true, avatar: true } },
      },
    });
    return hidden.map(({ createdAt, profile }) => ({
      profileId: profile.id,
      username: profile.username,
      avatar: profile.avatar,
      hiddenAt: createdAt.toISOString(),
    }));
  }

  async hide(userId: string, profileId: string): Promise<{ success: true }> {
    const advertiser = await this.prisma.profile.findFirst({
      where: { id: profileId, ...seenBy(userId) },
      select: { userId: true },
    });
    if (!advertiser) throw new NotFoundException('Advertiser not found');
    if (advertiser.userId === userId) {
      throw new BadRequestException('Your own ads are never shown to you');
    }
    // Not counting this one: asked for again, it is hidden already.
    const others = await this.prisma.hiddenAdvertiser.count({
      where: { userId, profileId: { not: profileId } },
    });
    if (others >= HIDDEN_ADVERTISERS_MAX) {
      throw new BadRequestException(
        'You have hidden as many advertisers as you can',
      );
    }
    // Hidden twice, or from two places at once, it is hidden once.
    await this.prisma.hiddenAdvertiser.createMany({
      data: [{ userId, profileId }],
      skipDuplicates: true,
    });
    return { success: true };
  }

  async show(userId: string, profileId: string): Promise<{ success: true }> {
    await this.prisma.hiddenAdvertiser.deleteMany({
      where: { userId, profileId },
    });
    return { success: true };
  }
}
