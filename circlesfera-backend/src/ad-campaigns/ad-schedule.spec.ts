import { describe, expect, it } from 'vitest';
import {
  assertAdSetBudget,
  assertAdSetDays,
  costCentsOf,
  dayFrom,
  dayOf,
  daysOf,
} from './ad-schedule.js';

const run = (startsOn: string, endsOn: string) => ({
  startsOn: dayFrom(startsOn),
  endsOn: dayFrom(endsOn),
});

describe('the days of an ad set', () => {
  it.each([
    ['one day', '2026-03-10', '2026-03-10', 1],
    ['two days', '2026-03-10', '2026-03-11', 2],
    ['across the end of a month', '2026-01-30', '2026-02-02', 4],
    ['across a leap day', '2028-02-28', '2028-03-01', 3],
    ['across a February without one', '2027-02-28', '2027-03-01', 2],
    ['across the end of a year', '2026-12-31', '2027-01-01', 2],
    ['across the change to summer time', '2026-03-28', '2026-03-30', 3],
  ])('counts both ends: %s', (_case, startsOn, endsOn, days) => {
    expect(daysOf(run(startsOn, endsOn))).toBe(days);
  });

  it('is the day in universal time, whatever the moment of it', () => {
    expect(dayOf(new Date('2026-03-10T23:59:59.999Z'))).toEqual(
      dayFrom('2026-03-10'),
    );
    expect(dayOf(new Date('2026-03-11T00:00:00.000Z'))).toEqual(
      dayFrom('2026-03-11'),
    );
  });

  const now = new Date('2026-03-10T23:30:00.000Z');
  const check = (startsOn: string, endsOn: string, startIsNew = true) =>
    assertAdSetDays(run(startsOn, endsOn), { startIsNew, now });
  const refused = expect.objectContaining({
    errorCode: 'AD_SET_DATES_INVALID',
    details: { maxDaysAhead: 180, maxDays: 90 },
  });

  it('starts today at the earliest', () => {
    expect(() => check('2026-03-10', '2026-03-10')).not.toThrow();
    expect(() => check('2026-03-09', '2026-03-10')).toThrow(refused);
  });

  it('starts 180 days ahead at the latest', () => {
    expect(() => check('2026-09-06', '2026-09-06')).not.toThrow();
    expect(() => check('2026-09-07', '2026-09-07')).toThrow(refused);
  });

  it('never ends before it starts', () => {
    expect(() => check('2026-03-12', '2026-03-11')).toThrow(refused);
  });

  it('runs 90 days at most', () => {
    expect(() => check('2026-03-10', '2026-06-07')).not.toThrow();
    expect(() => check('2026-03-10', '2026-06-08')).toThrow(refused);
  });

  it('keeps a first day already written that has passed, with the other rules', () => {
    expect(() => check('2026-03-01', '2026-03-20', false)).not.toThrow();
    expect(() => check('2026-03-01', '2026-02-28', false)).toThrow(refused);
    expect(() => check('2026-03-01', '2026-06-30', false)).toThrow(refused);
  });
});

describe('the budget of an ad set', () => {
  const tenDays = run('2026-01-25', '2026-02-03');

  it('costs its budget a day times its days, or its budget for all of them', () => {
    const plan = { ...tenDays, notChargedCents: 0 };
    expect(
      costCentsOf({ ...plan, budgetType: 'DAILY', budgetCents: 250 }),
    ).toBe(2500);
    expect(
      costCentsOf({ ...plan, budgetType: 'TOTAL', budgetCents: 2500 }),
    ).toBe(2500);
  });

  it.each([
    ['DAILY', 100, 100_000],
    ['TOTAL', 1_000, 1_000_000],
  ] as const)(
    'of kind %s goes from %i to %i cents for ten days',
    (budgetType, minCents, maxCents) => {
      const check = (budgetCents: number) => () =>
        assertAdSetBudget({ ...tenDays, budgetType, budgetCents });
      const refused = expect.objectContaining({
        errorCode: 'AD_SET_BUDGET_INVALID',
        details: {
          minCents,
          maxCents,
          minEuros: minCents / 100,
          maxEuros: maxCents / 100,
        },
      });
      expect(check(minCents)).not.toThrow();
      expect(check(minCents - 1)).toThrow(refused);
      expect(check(maxCents)).not.toThrow();
      expect(check(maxCents + 1)).toThrow(refused);
    },
  );

  it('is in whole cents', () => {
    expect(() =>
      assertAdSetBudget({
        ...tenDays,
        budgetType: 'DAILY',
        budgetCents: 100.5,
      }),
    ).toThrow(expect.objectContaining({ errorCode: 'AD_SET_BUDGET_INVALID' }));
  });
});
