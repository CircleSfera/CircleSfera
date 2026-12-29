// The price of a promotion: how many of its views one cent pays for (5 € per
// thousand views, VAT included). Money is whole cents, so the cent is charged
// on the view that completes it, never before.
export const PROMOTION_VIEWS_PER_CENT = 2;

// What the next view of a promotion costs, in cents, given how many it has
// had.
export function promotionViewCostCents(viewsBefore: number): number {
  return (viewsBefore + 1) % PROMOTION_VIEWS_PER_CENT === 0 ? 1 : 0;
}

// What a promotion may cost and last: a budget per day, in euros, for a
// number of days, from these fixed choices. The whole budget is the one times
// the other, paid in advance; no day spends more than its budget per day.
export const PROMOTION_DAILY_BUDGETS_EUROS = [5, 10, 25, 50] as const;
export const PROMOTION_DURATIONS_DAYS = [3, 7, 14, 30] as const;
// A story lasts two days at most, so it has choices of its own.
export const STORY_PROMOTION_DURATIONS_DAYS = [1, 2] as const;

// One person sees the same promotion at most this many times a day, and
// counts, and costs, once a day.
export const PROMOTION_VIEWS_PER_PERSON_PER_DAY = 3;

// Convert major currency units (e.g. EUR) to integer cents.
export function eurosToCents(euros: number): number {
  return Math.max(0, Math.round(euros * 100));
}

// Who saw which ad is kept these days at most, also while its campaign runs:
// after them the same person counts as somebody else.
export const AD_IMPRESSION_KEPT_DAYS = 90;
