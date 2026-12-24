import type { Promotion } from '@prisma/client';
import { NOTHING_WAS_OWED } from '../../../common/payments/refund-errors.js';

// How staff and the jobs follow the refund of a promotion: not for the person
// who bought it, who is told only whether it was given back.
const INTERNAL = [
  'refundClaimedAt',
  'refundAttempts',
  'refundSkippedAt',
  'refundSkippedReason',
  'refundWaivedCents',
  'notShownSince',
  'notShownToldAt',
] as const satisfies (keyof Promotion)[];

type Internal = (typeof INTERNAL)[number];

// A promotion as the person who bought it receives it. Settled by staff with
// nothing to give back, it has no day of a refund, nor a dispute whose end
// anything waits for.
export function ownPromotion<
  T extends object & Partial<Pick<Promotion, 'refundSkippedReason'>>,
>(promotion: T) {
  const hidden: string[] =
    promotion.refundSkippedReason === NOTHING_WAS_OWED
      ? ['refundedAt', 'disputedAt']
      : [];
  return Object.fromEntries(
    Object.entries(promotion)
      .filter(([field]) => !INTERNAL.includes(field as Internal))
      .map(([field, value]) => [field, hidden.includes(field) ? null : value]),
  ) as Omit<T, Internal>;
}
