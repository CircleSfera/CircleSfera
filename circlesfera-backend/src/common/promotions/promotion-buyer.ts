import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';

/**
 * The Profile that is told about a promotion: of those of the person who
 * bought it, the one whose post or story it promotes, or, when that is gone or
 * that Profile is banned or suspended and cannot be opened, their first that
 * can open its promotions. None once the account is erased.
 */
export async function promotionBuyerProfile(
  prisma: Pick<PrismaService, 'post' | 'story' | 'profile'>,
  { userId, targetId }: { userId: string; targetId: string },
  now = new Date(),
): Promise<string | null> {
  // Nobody reads the notices of a Profile that cannot be opened.
  const open = {
    isAccountBanned: false,
    OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: now } }],
  } satisfies Prisma.ProfileWhereInput;
  const promoted = {
    where: { id: targetId, profile: { userId, ...open } },
    select: { profileId: true },
  } as const;
  const target =
    (await prisma.post.findFirst(promoted)) ??
    (await prisma.story.findFirst(promoted));
  if (target) return target.profileId;
  const first = (where: Prisma.ProfileWhereInput) =>
    prisma.profile.findFirst({
      where: { userId, ...where },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
  const profile =
    (await first({ ...open, accountType: { not: 'PERSONAL' } })) ??
    (await first(open)) ??
    (await first({}));
  return profile?.id ?? null;
}
