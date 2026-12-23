import type { Prisma } from '@prisma/client';

// What a payment that makes the budget of a paid campaign larger does to one
// of its ad sets, once it is paid: from which budget to which one, in integer
// cents before VAT, as the ad set keeps it (for a day or for all of them).
export type AdBudgetRaise = {
  adSetId: string;
  fromCents: number;
  toCents: number;
  // What of the larger budget is not charged: a daily one is paid only for
  // the days that are left.
  notChargedCents: number;
};

const isCents = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

const isRaise = (value: unknown): value is AdBudgetRaise => {
  const raise = value as Partial<AdBudgetRaise> | null;
  return (
    typeof raise?.adSetId === 'string' &&
    isCents(raise.fromCents) &&
    isCents(raise.toCents) &&
    isCents(raise.notChargedCents)
  );
};

// As a payment keeps them. None for one that pays a whole campaign. What
// cannot be read is never taken for that: it would start the campaign again.
export function budgetRaisesOf(payment: {
  budgetRaises?: Prisma.JsonValue;
}): AdBudgetRaise[] {
  const kept = payment.budgetRaises ?? null;
  if (kept === null) return [];
  if (!Array.isArray(kept) || kept.length === 0 || !kept.every(isRaise)) {
    throw new Error('The budgets an ad payment raises cannot be read');
  }
  return kept as unknown as AdBudgetRaise[];
}
