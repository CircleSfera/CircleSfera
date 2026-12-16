import { PROMOTION_COST_PER_VIEW_CENTS } from '../constants/promotion.constants.js';

// The people a promotion can reach in the countries it is aimed at: those
// active on CircleSfera in this many days.
export const PROMOTION_AUDIENCE_ACTIVE_DAYS = 30;

// A country with fewer people than this gives no number, so a choice never
// says whether a few known people were active there.
export const PROMOTION_AUDIENCE_MINIMUM = 1000;

// The low end of the range shown before buying, as a share of the people
// there are to reach: room for those who will not see a promotion because of
// their own settings (a block or a mute with its author, never counted per
// buyer so that no figure tells anyone who blocked or muted them).
export const PROMOTION_AUDIENCE_LOW_SHARE = 0.85;

// Both ends keep two significant figures: an estimate, which a change of a
// few people does not move.
const SIGNIFICANT_FIGURES = 2;

function significantStep(value: number): number {
  const digits = Math.floor(Math.log10(Math.max(value, 1))) + 1;
  return 10 ** Math.max(digits - SIGNIFICANT_FIGURES, 0);
}

/**
 * The range of people a promotion can be shown to, from the people there
 * are to reach where it is aimed: at most all of them, the high end rounded
 * up, and the low end rounded down. An estimate; what is delivered is
 * counted exactly afterwards (peopleReached), and what is not is refunded.
 */
export function promotionAudienceRange(people: number): {
  from: number;
  to: number;
} {
  const low = Math.floor(people * PROMOTION_AUDIENCE_LOW_SHARE);
  const highStep = significantStep(people);
  const lowStep = significantStep(low);
  return {
    from: Math.floor(low / lowStep) * lowStep,
    to: Math.ceil(people / highStep) * highStep,
  };
}

/**
 * The most times a promotion can be shown with its budget: a person is
 * charged once a day, one cent each. An exact figure, not an
 * estimate; what is not delivered is refunded.
 */
export function promotionMaxShows(
  dailyBudgetCents: number,
  durationDays: number,
): number {
  return (
    Math.floor(dailyBudgetCents / PROMOTION_COST_PER_VIEW_CENTS) * durationDays
  );
}
