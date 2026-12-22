import { describe, expect, it } from 'vitest';
import { eurosToCents, promotionViewCostCents } from './promotion.constants.js';

describe('promotion money helpers', () => {
  it('rounds half-up style via Math.round for eurosToCents', () => {
    expect(eurosToCents(9.99)).toBe(999);
    expect(eurosToCents(19.99)).toBe(1999);
    expect(eurosToCents(0.01)).toBe(1);
    expect(eurosToCents(0.005)).toBe(1);
    expect(eurosToCents(0.004)).toBe(0);
    expect(eurosToCents(-5)).toBe(0);
  });

  it('charges 5 € for a thousand views, a cent on every second one', () => {
    const costs = Array.from({ length: 1000 }, (_, viewsBefore) =>
      promotionViewCostCents(viewsBefore),
    );
    expect(costs.slice(0, 4)).toEqual([0, 1, 0, 1]);
    expect(costs.reduce((sum, cost) => sum + cost, 0)).toBe(eurosToCents(5));
  });
});
