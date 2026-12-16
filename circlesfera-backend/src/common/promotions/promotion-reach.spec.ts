import { describe, expect, it } from 'vitest';
import {
  promotionAudienceRange,
  promotionMaxShows,
} from './promotion-reach.js';

describe('promotionAudienceRange', () => {
  it('goes from 85% of the people, rounded down, to all of them, rounded up, in two significant figures', () => {
    expect(promotionAudienceRange(4990)).toEqual({ from: 4200, to: 5000 });
    expect(promotionAudienceRange(1000)).toEqual({ from: 850, to: 1000 });
    expect(promotionAudienceRange(1003)).toEqual({ from: 850, to: 1100 });
    expect(promotionAudienceRange(123_456)).toEqual({
      from: 100_000,
      to: 130_000,
    });
  });

  it('never puts the high end below the people there are, nor the low end above them', () => {
    for (const people of [1000, 1001, 1999, 2500, 9999, 10_001, 987_654]) {
      const { from, to } = promotionAudienceRange(people);
      expect(to).toBeGreaterThanOrEqual(people);
      expect(from).toBeLessThanOrEqual(people * 0.85);
    }
  });

  it('does not move for a change of a few people, so it tells no one about one person', () => {
    expect(promotionAudienceRange(4990)).toEqual(promotionAudienceRange(4987));
  });
});

describe('promotionMaxShows', () => {
  it('is the budget in cents, one show a cent, once per person a day', () => {
    // €5 a day for 7 days.
    expect(promotionMaxShows(500, 7)).toBe(3500);
    // €50 a day for 30 days.
    expect(promotionMaxShows(5000, 30)).toBe(150_000);
  });
});
