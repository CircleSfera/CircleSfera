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
  'notShownReason',
  'notShownSince',
  'notShownTold',
] as const satisfies (keyof Promotion)[];

/**
 * What the person who bought a promotion that ended is told of the money it
 * did not spend: given back, or on its way. Null when nothing was owed, and
 * when nobody can promise it yet: the bank disputes the payment, or the
 * refund was left to staff.
 */
export function refundOfEnded(
  promotion: Pick<
    Promotion,
    | 'budgetCents'
    | 'chargedAt'
    | 'disputedAt'
    | 'refundedAt'
    | 'refundSkippedAt'
    | 'refundSkippedReason'
  >,
): 'DONE' | 'UNDER_WAY' | null {
  if (promotion.refundedAt) {
    return promotion.refundSkippedReason === NOTHING_WAS_OWED ? null : 'DONE';
  }
  return promotion.chargedAt &&
    promotion.budgetCents > 0 &&
    !promotion.refundSkippedAt &&
    !promotion.disputedAt
    ? 'UNDER_WAY'
    : null;
}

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
