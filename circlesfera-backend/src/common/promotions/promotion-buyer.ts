import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';

/**
 * The Profile that is told about a promotion: of those of the person who
 * bought it, the one whose post it promotes, or when that post is gone their
 * first that can open its promotions, or their first of all. None once the
 * account is erased.
 */
export async function promotionBuyerProfile(
  prisma: Pick<PrismaService, 'post' | 'profile'>,
  { userId, targetId }: { userId: string; targetId: string },
): Promise<string | null> {
  const post = await prisma.post.findFirst({
    where: { id: targetId, profile: { userId } },
    select: { profileId: true },
  });
  if (post) return post.profileId;
  const first = (where: Prisma.ProfileWhereInput) =>
    prisma.profile.findFirst({
      where: { userId, ...where },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
  const profile =
    (await first({ accountType: { not: 'PERSONAL' } })) ?? (await first({}));
  return profile?.id ?? null;
}
