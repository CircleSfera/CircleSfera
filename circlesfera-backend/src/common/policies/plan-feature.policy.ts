import type { PrismaService } from '../../prisma/prisma.service.js';
import {
  ENTITLED_STATUSES,
  type PlanFeatureKey,
} from '../constants/plan-features.constants.js';

/**
 * Whether a Profile has a feature of the plans: a plan or add-on of this
 * Profile that includes it and still gives it (ENTITLED_STATUSES: a renewal
 * being tried again included). A plan of another Profile of the same person
 * does not count, and a session without a Profile has none.
 */
export async function hasPlanFeature(
  prisma: PrismaService,
  profileId: string | null | undefined,
  feature: PlanFeatureKey,
): Promise<boolean> {
  if (!profileId) return false;
  const count = await prisma.platformSubscription.count({
    where: {
      profileId,
      status: { in: [...ENTITLED_STATUSES] },
      plan: { features: { has: feature } },
    },
  });
  return count > 0;
}
