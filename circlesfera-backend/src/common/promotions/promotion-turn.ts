import { createHash } from 'node:crypto';

// Whose turn it is among the promotions a page may show. The order is drawn
// for each person, day and page, so every promotion has the same chance
// however new it is, and it is the same each time that page is read again:
// the one on screen is not changed for another while it is being read.
export function inTurn<T extends { id: string }>(
  promotions: T[],
  person: string,
  day: string,
  page: string,
): T[] {
  return promotions
    .map((promotion) => ({
      promotion,
      drawn: createHash('sha256')
        .update(`${person}:${day}:${page}:${promotion.id}`)
        .digest('hex'),
    }))
    .sort((a, b) => (a.drawn < b.drawn ? -1 : 1))
    .map(({ promotion }) => promotion);
}
