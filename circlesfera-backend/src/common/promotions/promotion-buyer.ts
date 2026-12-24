import type { PrismaService } from '../../prisma/prisma.service.js';

/**
 * The Profile that is told about a promotion: of those of the person who
 * bought it, the one whose post it promotes, or their first when that post is
 * gone. None once the account is erased.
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
  const first = await prisma.profile.findFirst({
    where: { userId },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  return first?.id ?? null;
}
