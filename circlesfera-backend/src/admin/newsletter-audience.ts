import type { Prisma } from '@prisma/client';
import { ENTITLED_STATUSES } from '../common/constants/plan-features.constants.js';
import { TAKES_NEWSLETTERS } from '../email/newsletter-readers.js';

/** Who a newsletter is for. What is left out narrows nothing. */
export interface NewsletterAudience {
  locale?: 'en' | 'es' | null;
  /** With a plan, or without one. */
  withPlan?: boolean | null;
}

/**
 * Who a newsletter goes to. The count and the send build it here, so that it
 * goes to exactly who the count counted. "With a plan" is a subscription that
 * still gives what it includes: active, in trial, or a renewal being tried
 * again.
 */
export function newsletterAudienceWhere({
  locale,
  withPlan,
}: NewsletterAudience): Prisma.UserWhereInput {
  const hasPlan: Prisma.UserWhereInput = {
    platformSubscriptions: {
      some: { status: { in: [...ENTITLED_STATUSES] } },
    },
  };
  return {
    ...TAKES_NEWSLETTERS,
    ...(locale && { locale }),
    ...(withPlan === true && hasPlan),
    ...(withPlan === false && { NOT: hasPlan }),
  };
}
