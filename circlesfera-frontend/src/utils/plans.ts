/**
 * What a platform plan adds, read from the level the plan gives a profile.
 * The server enforces each of these; the app uses them to show the right
 * thing instead of a refusal.
 */
export function hasElitePlan(verificationLevel: string | null | undefined) {
  return verificationLevel === 'ELITE' || verificationLevel === 'BUSINESS';
}

export type ProfileAccountKind = 'PERSONAL' | 'CREATOR' | 'BUSINESS';

// What the pricing pages read of a plan to know what it is and for whom: the
// fields the plan catalog sets, never the plan's name.
type PlanKind = {
  forAccountType?: ProfileAccountKind | null;
  addOn?: boolean;
  badge?: string;
};

/**
 * The plan on sale a profile's level stands for when no subscription says
 * which: a level given by staff. The verified badge alone stands for none:
 * it is given without what Plus adds to it, and taking it for Plus would
 * leave the profile unable to buy it.
 */
export function planOfLevel<T extends PlanKind>(
  level: string | null | undefined,
  plans: T[] | undefined,
): T | undefined {
  if (!hasElitePlan(level)) return undefined;
  return plans?.find((plan) => !isAddOnPlan(plan) && plan.badge === level);
}

/**
 * Whether a profile of that type can buy the plan: a plan for one type of
 * profile (Creator for creators, Business for businesses) only for it, the
 * others for any. The server refuses the others at checkout; the pricing
 * page says so beforehand.
 */
export function planFitsProfile(
  plan: PlanKind,
  accountType: ProfileAccountKind | null | undefined,
): boolean {
  return !plan.forAccountType || plan.forAccountType === accountType;
}

/**
 * An add-on is held beside a plan or on its own. Edits Studio Pro was sold
 * as one, and who holds it keeps it; Creator and Business include it.
 */
export function isAddOnPlan(plan: PlanKind | null | undefined): boolean {
  return plan?.addOn === true;
}

export type HeldPlan = {
  planName: string;
  cancelAtPeriodEnd?: boolean;
  // The plan that comes at the next renewal, when it changes then.
  nextPlanName?: string;
};

// The plan held, as the billing status gives it, for what changing it needs.
export type HeldSubscription = {
  planId: string;
  planName: string;
  billingInterval?: string;
  currency?: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd?: boolean;
  // Whether the server would change it for another plan now.
  changeable?: boolean;
  nextPlan?: { id: string; name: string; priceCents: number | null } | null;
};

/**
 * The plans on sale the one held can be changed for: the others for this type
 * of profile, sold the way the one held is paid (by the month or the year).
 */
export function plansToChangeTo<
  T extends PlanKind & {
    id: string;
    priceCents?: number;
    yearlyPriceCents?: number | null;
  },
>(
  held:
    | Pick<HeldSubscription, 'planId' | 'billingInterval' | 'changeable'>
    | null
    | undefined,
  plans: T[] | undefined,
  accountType: ProfileAccountKind | null | undefined,
): T[] {
  if (!held?.changeable) return [];
  return (plans ?? []).filter(
    (plan) =>
      plan.id !== held.planId &&
      !isAddOnPlan(plan) &&
      planFitsProfile(plan, accountType) &&
      ((held.billingInterval === 'year'
        ? plan.yearlyPriceCents
        : plan.priceCents) ?? 0) > 0,
  );
}

/**
 * The plan the Profile in use has, from its billing status: also one whose
 * renewal failed, which is paid or cancelled, never replaced by another.
 */
export function heldPlan(
  billing:
    | {
        subscription?: {
          planName?: string;
          cancelAtPeriodEnd?: boolean;
          nextPlan?: { name: string } | null;
        } | null;
      }
    | null
    | undefined,
): HeldPlan | undefined {
  const { planName, cancelAtPeriodEnd, nextPlan } = billing?.subscription ?? {};
  return planName
    ? { planName, cancelAtPeriodEnd, nextPlanName: nextPlan?.name }
    : undefined;
}

type StudioProBilling = {
  studioPro?: {
    includedInPlan?: boolean;
    subscription?: { status?: string } | null;
  };
} | null;

/**
 * Where the Profile in use stands with Edits Studio Pro, from its billing
 * status: holding the add-on, having it with its plan, or neither.
 */
export function studioProState(
  billing: StudioProBilling | undefined,
): 'held' | 'included' | 'none' {
  const status = billing?.studioPro?.subscription?.status;
  // A renewal that failed is still the add-on, being tried again or left
  // unpaid: paid, not bought again.
  if (
    status === 'ACTIVE' ||
    status === 'TRIALING' ||
    status === 'PAST_DUE' ||
    status === 'UNPAID'
  )
    return 'held';
  if (billing?.studioPro?.includedInPlan) return 'included';
  return 'none';
}
