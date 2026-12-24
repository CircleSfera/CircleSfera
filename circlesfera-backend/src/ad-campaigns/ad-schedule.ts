import {
  AD_CAMPAIGN_COST_MAX_CENTS,
  AD_DAILY_BUDGET_MAX_CENTS,
  AD_DAILY_BUDGET_MIN_CENTS,
  AD_SET_DAYS_MAX,
  AD_SET_START_DAYS_AHEAD_MAX,
  type AdBudgetType,
  ErrorCode,
} from '@circlesfera/shared';
import type { AdBudgetRaise } from '../common/ads/ad-budget-raise.js';
import { AppException } from '../common/errors/app.exception.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export type AdSetDays = { startsOn: Date; endsOn: Date };
export type AdSetBudget = { budgetType: AdBudgetType; budgetCents: number };
export type AdSetCost = AdSetDays & AdSetBudget & { notChargedCents: number };

// A day given as YYYY-MM-DD, as the moment it starts in universal time.
export function dayFrom(text: string): Date {
  return new Date(`${text}T00:00:00.000Z`);
}

// The day in universal time a moment falls on, as the moment that day starts.
export function dayOf(at: Date): Date {
  return new Date(Math.floor(at.getTime() / DAY_MS) * DAY_MS);
}

// The days an ad set runs, its first and its last included.
export function daysOf({ startsOn, endsOn }: AdSetDays): number {
  return Math.round((endsOn.getTime() - startsOn.getTime()) / DAY_MS) + 1;
}

// What an ad set costs in all, before VAT: its budget for each day times its
// days, less those a larger budget came too late for, or its budget for all of
// them.
export function costCentsOf(adSet: AdSetCost): number {
  return adSet.budgetType === 'DAILY'
    ? adSet.budgetCents * daysOf(adSet) - adSet.notChargedCents
    : adSet.budgetCents;
}

// Makes the budget of a paid ad set larger, and what that costs. A daily one
// is charged for the days left, today included.
export function raiseOf(
  adSet: AdSetCost & { id: string },
  toCents: number,
  now: Date,
): AdBudgetRaise & { costCents: number } {
  const more = toCents - adSet.budgetCents;
  const from = Math.max(adSet.startsOn.getTime(), dayOf(now).getTime());
  const daysLeft = daysOf({ startsOn: new Date(from), endsOn: adSet.endsOn });
  const notChargedCents =
    adSet.budgetType === 'DAILY' ? more * (daysOf(adSet) - daysLeft) : 0;
  const raised = { ...adSet, budgetCents: toCents, notChargedCents };
  return {
    adSetId: adSet.id,
    fromCents: adSet.budgetCents,
    toCents,
    notChargedCents,
    costCents:
      costCentsOf(raised) - costCentsOf({ ...adSet, notChargedCents: 0 }),
  };
}

// The first day is checked only while it is being written: a draft whose
// first day has passed can still get another last day.
export function assertAdSetDays(
  days: AdSetDays,
  { startIsNew, now }: { startIsNew: boolean; now: Date },
): void {
  const today = dayOf(now).getTime();
  const start = days.startsOn.getTime();
  const badStart =
    startIsNew &&
    (start < today || start > today + AD_SET_START_DAYS_AHEAD_MAX * DAY_MS);
  const length = daysOf(days);
  if (badStart || length < 1 || length > AD_SET_DAYS_MAX) {
    throw AppException.BadRequest(
      ErrorCode.AD_SET_DATES_INVALID,
      'The ad set starts today or later and ends on the same day or after',
      {
        maxDaysAhead: AD_SET_START_DAYS_AHEAD_MAX,
        maxDays: AD_SET_DAYS_MAX,
      },
    );
  }
}

// The most all the ad sets of a campaign cost together.
export function assertCampaignCost(costCents: number): void {
  if (costCents > AD_CAMPAIGN_COST_MAX_CENTS) {
    throw AppException.BadRequest(
      ErrorCode.AD_CAMPAIGN_COST_OVER_LIMIT,
      'The campaign would cost more than it may',
      {
        maxCents: AD_CAMPAIGN_COST_MAX_CENTS,
        maxEuros: AD_CAMPAIGN_COST_MAX_CENTS / 100,
      },
    );
  }
}

// The least and the most a day hold on average: a budget for all the days is
// measured against as many times each.
export function assertAdSetBudget(adSet: AdSetDays & AdSetBudget): void {
  const days = adSet.budgetType === 'DAILY' ? 1 : daysOf(adSet);
  const minCents = AD_DAILY_BUDGET_MIN_CENTS * days;
  const maxCents = AD_DAILY_BUDGET_MAX_CENTS * days;
  if (
    !Number.isInteger(adSet.budgetCents) ||
    adSet.budgetCents < minCents ||
    adSet.budgetCents > maxCents
  ) {
    throw AppException.BadRequest(
      ErrorCode.AD_SET_BUDGET_INVALID,
      'The budget is outside what a day may spend',
      {
        minCents,
        maxCents,
        minEuros: minCents / 100,
        maxEuros: maxCents / 100,
      },
    );
  }
}
