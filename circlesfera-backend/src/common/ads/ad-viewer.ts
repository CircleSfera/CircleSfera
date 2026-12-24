import { ADS_MIN_AGE } from '@circlesfera/shared';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { adAgeFrom } from '../utils/ad-age.util.js';

export const AD_VIEWER_SELECT = {
  dateOfBirth: true,
  botLabeledAt: true,
} as const;

// Whether an account may be shown what is paid for, and its views charged:
// of a person old enough, and not one staff labelled as automated, whose views
// are nobody's.
export function isAdViewer(
  user:
    | { dateOfBirth: Date | null; botLabeledAt?: Date | null }
    | null
    | undefined,
): boolean {
  return (
    !!user &&
    !user.botLabeledAt &&
    adAgeFrom(user.dateOfBirth, ADS_MIN_AGE).ofAge
  );
}

export async function mayBeShownAds(
  prisma: Pick<PrismaService, 'user'>,
  userId: string,
): Promise<boolean> {
  return isAdViewer(
    await prisma.user.findUnique({
      where: { id: userId },
      select: AD_VIEWER_SELECT,
    }),
  );
}
