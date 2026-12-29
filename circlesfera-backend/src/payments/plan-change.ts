import type { SubscriptionWithItems } from '../stripe/subscription-period.js';

// The marks a change from one plan to another leaves on the subscription at
// the provider. The row follows them, so it ends right whichever notice comes
// first, or if the request that asked for the change never saw its answer.

// The higher-priced plan it moved to. Left with the request, before the
// charge is paid: it counts only once the price is that plan's.
export const MOVED_TO_PLAN_KEY = 'moved_to_plan';
// The lower-priced plan it moves to at the next renewal, from when (seconds),
// and the price it had, to go back to it. The provider holds the lower price
// from the request, so the renewal charges it; the plan given stays the one
// paid until then.
export const NEXT_PLAN_KEY = 'next_plan';
export const NEXT_PLAN_FROM_KEY = 'next_plan_from';
export const PRICE_BEFORE_NEXT_PLAN_KEY = 'price_before_next_plan';

// Takes the marks of a change at the renewal off: the provider removes a mark
// set to nothing.
export const NO_NEXT_PLAN = {
  [NEXT_PLAN_KEY]: '',
  [NEXT_PLAN_FROM_KEY]: '',
  [PRICE_BEFORE_NEXT_PLAN_KEY]: '',
} as const;

// Closer than this to the renewal a plan is not changed for a lower-priced
// one, nor that change taken back: the period could end half-way.
export const RENEWAL_MARGIN_MS = 10 * 60 * 1000;

type Marked = SubscriptionWithItems & {
  metadata?: Record<string, string> | null;
};

/** The product of the price a subscription has at the provider. */
export function subscriptionProduct(
  subscription: SubscriptionWithItems,
): string | null {
  const product = subscription.items?.data?.[0]?.price?.product;
  return (typeof product === 'string' ? product : product?.id) ?? null;
}

/**
 * The change to a lower-priced plan still to come: the plan it moves to and
 * the price it had. Null without one, and once the period it waits for has
 * begun.
 */
export function comingPlan(
  subscription: Marked,
): { planId: string; priceBefore: string | null } | null {
  const planId = subscription.metadata?.[NEXT_PLAN_KEY];
  const from = Number(subscription.metadata?.[NEXT_PLAN_FROM_KEY]);
  const start = subscription.items?.data?.[0]?.current_period_start;
  if (!planId || !from || typeof start !== 'number' || start >= from) {
    return null;
  }
  return {
    planId,
    priceBefore: subscription.metadata?.[PRICE_BEFORE_NEXT_PLAN_KEY] || null,
  };
}

/**
 * What a payer sees before changing plan, and what they accept: a
 * higher-priced plan starts now for `amountDueCents`; a lower-priced one
 * starts at `startsAt`, with nothing to pay until then.
 */
export type PlanChangePreview = {
  planId: string;
  planName: string;
  direction: 'up' | 'down';
  billingInterval: string;
  // What the plan costs each period.
  priceCents: number;
  currency: string;
  amountDueCents: number;
  startsAt: Date;
};
