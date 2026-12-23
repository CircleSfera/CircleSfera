import { describe, expect, it } from 'vitest';
import { inTurn } from './promotion-turn.js';

const promotions = Array.from({ length: 5 }, (_, i) => ({ id: `promo-${i}` }));
const DAY = '2026-10-17';

describe('inTurn', () => {
  it('keeps the order when the same page is read again', () => {
    const first = inTurn(promotions, 'person', DAY, 'post-1');
    expect(inTurn([...promotions].reverse(), 'person', DAY, 'post-1')).toEqual(
      first,
    );
    expect(first).toHaveLength(promotions.length);
  });

  it('gives every promotion a fair share of the first places', () => {
    const firsts = new Map<string, number>();
    for (let at = 0; at < 1000; at += 1) {
      const [{ id }] = inTurn(promotions, `person-${at}`, DAY, 'post-1');
      firsts.set(id, (firsts.get(id) ?? 0) + 1);
    }
    for (const { id } of promotions) {
      // 200 each on average.
      expect(firsts.get(id)).toBeGreaterThan(140);
      expect(firsts.get(id)).toBeLessThan(260);
    }
  });

  it('draws again for another day and another page', () => {
    const firsts = (read: (at: number) => [string, string]) =>
      new Set(
        Array.from(
          { length: 40 },
          (_, at) => inTurn(promotions, 'person', ...read(at))[0].id,
        ),
      );
    expect(firsts((at) => [`day-${at}`, 'post-1']).size).toBeGreaterThan(1);
    expect(firsts((at) => [DAY, `post-${at}`]).size).toBeGreaterThan(1);
  });
});
