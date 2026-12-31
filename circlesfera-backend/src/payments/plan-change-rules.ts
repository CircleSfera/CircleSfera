import { ErrorCode } from '@circlesfera/shared';
import { SubscriptionStatus } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';

// How long a request to move a plan (to its yearly price, or to another plan)
// holds the move.
export const MOVE_CLAIM_MS = 2 * 60 * 1000;

// A row no request to change its plan holds: never claimed, or too long ago.
export function noMoveHolds(now: Date) {
  return {
    OR: [
      { moveClaimedAt: null },
      { moveClaimedAt: { lt: new Date(now.getTime() - MOVE_CLAIM_MS) } },
    ],
  };
}

// Whether a plan can move from monthly to yearly now: a running
// monthly plan, not an add-on, not cancelled nor withdrawn, whose plan has
// a yearly price on sale.
export function canSwitchToYearly(subscription: {
  status: SubscriptionStatus;
  addOn: boolean;
  billingInterval: string;
  cancelAtPeriodEnd: boolean;
  withdrawnAt: Date | null;
  nextPlanId: string | null;
  plan: {
    yearlyPriceCents: number | null;
    yearlyStripePriceId: string | null;
  };
}): boolean {
  return (
    subscription.status === SubscriptionStatus.ACTIVE &&
    !subscription.addOn &&
    subscription.billingInterval === 'month' &&
    !subscription.cancelAtPeriodEnd &&
    !subscription.withdrawnAt &&
    // One that changes at its renewal has that taken back first.
    !subscription.nextPlanId &&
    !!subscription.plan.yearlyStripePriceId &&
    (subscription.plan.yearlyPriceCents ?? 0) > 0
  );
}

// Whether the plan of the Profile in use can be changed for another one now:
// running, not an add-on, not cancelled nor withdrawn, and not already
// changing at its next renewal.
export function canChangePlan(subscription: {
  status: SubscriptionStatus;
  addOn: boolean;
  cancelAtPeriodEnd: boolean;
  withdrawnAt: Date | null;
  nextPlanId: string | null;
}): boolean {
  return (
    subscription.status === SubscriptionStatus.ACTIVE &&
    !subscription.addOn &&
    !subscription.cancelAtPeriodEnd &&
    !subscription.withdrawnAt &&
    !subscription.nextPlanId
  );
}

export function refuseChangeInProgress(): never {
  throw AppException.Conflict(
    ErrorCode.PLAN_CHANGE_IN_PROGRESS,
    'This plan is already being changed.',
  );
}
