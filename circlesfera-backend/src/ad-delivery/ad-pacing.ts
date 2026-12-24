import { AD_VIEWS_PER_CENT, type AdBudgetType } from '@circlesfera/shared';
import { costCentsOf, daysOf } from '../ad-campaigns/ad-schedule.js';

export interface AdSpend {
  budgetType: AdBudgetType;
  budgetCents: number;
  notChargedCents: number;
  startsOn: Date;
  endsOn: Date;
  spentCents: number;
  spendDay: Date | null;
  spentTodayCents: number;
}

// What an ad set has spent on the given day: a new day starts at zero.
export function adSpentOn(adSet: AdSpend, day: Date): number {
  return adSet.spendDay?.getTime() === day.getTime()
    ? adSet.spentTodayCents
    : 0;
}

// What an ad set may still spend in all.
export function adBudgetLeft(adSet: AdSpend): number {
  return Math.max(0, costCentsOf(adSet) - adSet.spentCents);
}

// What an ad set may spend on a day of its own, never more than what was left
// as the day began. A daily budget is the one of each day; a budget for all
// the days is shared among those left, so what a day does not spend goes to
// the next ones.
export function adBudgetOfDay(adSet: AdSpend, day: Date): number {
  const left = adBudgetLeft(adSet) + adSpentOn(adSet, day);
  if (adSet.budgetType === 'DAILY') return Math.min(adSet.budgetCents, left);
  const daysLeft = daysOf({ startsOn: day, endsOn: adSet.endsOn });
  return Math.min(left, Math.ceil(left / Math.max(1, daysLeft)));
}

// Whether one more view may still be charged on the day.
export function mayStillSpend(adSet: AdSpend, day: Date): boolean {
  return adSpentOn(adSet, day) < adBudgetOfDay(adSet, day);
}

// Whether it is given to anyone now: the budget of the day is let out hour by
// hour, so the first people of the day do not use all of it.
export function isOnPace(adSet: AdSpend, now: Date, day: Date): boolean {
  const byNow = Math.ceil(
    (adBudgetOfDay(adSet, day) * (now.getUTCHours() + 1)) / 24,
  );
  return adSpentOn(adSet, day) < byNow;
}

// What the next view costs, in whole cents, given how many there were: the
// cent is charged on the view that completes it, never before.
export function adViewCostCents(viewsBefore: number): number {
  return (viewsBefore + 1) % AD_VIEWS_PER_CENT === 0 ? 1 : 0;
}
