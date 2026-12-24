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
import { PrismaService } from '../prisma/prisma.service.js';

// The advertisers a person does not want to see: neither the ads nor the
// promoted posts of theirs, on any Profile of the person. What they post is
// not affected: that is what muting and blocking are for.
@Injectable()
export class HiddenAdvertisersService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // The last one hidden first.
  async list(userId: string): Promise<HiddenAdvertiser[]> {
    const hidden = await this.prisma.hiddenAdvertiser.findMany({
      where: { userId },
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
    const advertiser = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { userId: true },
    });
    if (!advertiser) throw new NotFoundException('Advertiser not found');
    if (advertiser.userId === userId) {
      throw new BadRequestException('Your own ads are never shown to you');
    }
    if (
      (await this.prisma.hiddenAdvertiser.count({ where: { userId } })) >=
      HIDDEN_ADVERTISERS_MAX
    ) {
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
