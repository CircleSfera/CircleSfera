import { SubscriptionStatus } from '@prisma/client';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import {
  type SubscriptionWithItems,
  subscriptionInterval,
} from '../stripe/subscription-period.js';
import { comingPlan } from './plan-change.js';

// The provider's states of a subscription that has ended for good.
export const ENDED_AT_PROVIDER = ['canceled', 'incomplete_expired'];

// A subscription as the provider describes it, in a notice or read again.
export type StripeSubscriptionState = {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  metadata?: Record<string, string> | null;
  // When it started (the purchase), in seconds.
  start_date?: number;
  // When it ended for good, in seconds.
  ended_at?: number | null;
} & SubscriptionWithItems;

// When a subscription started at the provider, to keep on its row.
export function providerStart(
  subscription: { start_date?: number } | null | undefined,
): { providerStartedAt?: Date } {
  return typeof subscription?.start_date === 'number'
    ? { providerStartedAt: new Date(subscription.start_date * 1000) }
    : {};
}

// How often a subscription is charged and what each period costs, to keep
// on its row; what the provider does not name, the row keeps.
export function providerInterval(
  subscription: SubscriptionWithItems & {
    metadata?: Record<string, string> | null;
  },
): {
  billingInterval?: 'month' | 'year';
  periodPriceCents?: number;
  nextPlanId: string | null;
  nextPriceCents: number | null;
} {
  // The provider already holds the lower price of a plan that comes at the
  // next renewal: until then the period costs what was paid for it.
  const coming = comingPlan(subscription);
  const interval = subscriptionInterval(subscription);
  const amount = subscription.items?.data?.[0]?.price?.unit_amount;
  return {
    ...(interval && { billingInterval: interval }),
    ...(typeof amount === 'number' && !coming && { periodPriceCents: amount }),
    nextPlanId: coming?.planId ?? null,
    nextPriceCents: (coming && amount) ?? null,
  };
}

// The mark a move to the yearly price leaves on the subscription at the
// provider: only a subscription with it moved from monthly, and only then
// does its year start a new 14 days to withdraw.
export const YEARLY_MOVE_METADATA_KEY = 'moved_to_yearly';

// Map Stripe status to our SubscriptionStatus enum.
export function mapStripeStatus(stripeStatus: string): SubscriptionStatus {
  const status = stripeStatus.toLowerCase();
  switch (status) {
    case 'active':
      return SubscriptionStatus.ACTIVE;
    case 'trialing':
      return SubscriptionStatus.TRIALING;
    // A renewal that failed, which the provider is still trying: the plan
    // keeps what it gives meanwhile (ENTITLED_STATUSES).
    case 'past_due':
      return SubscriptionStatus.PAST_DUE;
    // The provider has stopped trying: the invoice stays open, and nothing
    // is given until it is paid.
    case 'unpaid':
      return SubscriptionStatus.UNPAID;
    case 'incomplete':
      return SubscriptionStatus.INCOMPLETE;
    case 'incomplete_expired':
      return SubscriptionStatus.EXPIRED;
    case 'canceled':
      return SubscriptionStatus.CANCELLED;
    default:
      // A state not known here (paused, or a new one) gives nothing.
      return SubscriptionStatus.UNPAID;
  }
}

// Ends a subscription at the provider now. One the provider already holds
// as ended counts as done; any other refusal is thrown.
export async function endAtProvider(
  subscriptions: StripeSubscriptionsService,
  stripeSubscriptionId: string,
): Promise<StripeSubscriptionState> {
  try {
    return (await subscriptions.endSubscriptionNow(
      stripeSubscriptionId,
    )) as unknown as StripeSubscriptionState;
  } catch (err) {
    if ((err as { type?: string })?.type !== 'StripeInvalidRequestError') {
      throw err;
    }
    const current = (await subscriptions.getSubscription(
      stripeSubscriptionId,
    )) as unknown as StripeSubscriptionState;
    if (!ENDED_AT_PROVIDER.includes(current?.status)) throw err;
    return current;
  }
}
