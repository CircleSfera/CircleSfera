import {
  AD_DAILY_BUDGET_MAX_CENTS,
  AD_DAILY_BUDGET_MIN_CENTS,
  AD_SET_DAYS_MAX,
  AD_SET_START_DAYS_AHEAD_MAX,
  type AdBudgetType,
  ErrorCode,
} from '@circlesfera/shared';
import { AppException } from '../common/errors/app.exception.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export type AdSetDays = { startsOn: Date; endsOn: Date };
export type AdSetBudget = { budgetType: AdBudgetType; budgetCents: number };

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
// days, or its budget for all of them.
export function costCentsOf(adSet: AdSetDays & AdSetBudget): number {
  return adSet.budgetType === 'DAILY'
    ? adSet.budgetCents * daysOf(adSet)
    : adSet.budgetCents;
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
