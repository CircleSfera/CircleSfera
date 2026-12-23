import type { Promotion } from '@prisma/client';

// How staff and the jobs follow the refund of a promotion: not for the person
// who bought it, who is told only whether it was given back.
const INTERNAL = [
  'refundClaimedAt',
  'refundAttempts',
  'refundSkippedAt',
  'refundSkippedReason',
  'refundWaivedCents',
] as const satisfies (keyof Promotion)[];

type Internal = (typeof INTERNAL)[number];

// A promotion as the person who bought it receives it.
export function ownPromotion<T extends object>(promotion: T) {
  return Object.fromEntries(
    Object.entries(promotion).filter(
      ([field]) => !INTERNAL.includes(field as Internal),
    ),
  ) as Omit<T, Internal>;
}
