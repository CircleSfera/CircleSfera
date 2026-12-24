import { createHash } from 'node:crypto';

// A number between 0 and 1, both left out, that is always the same for the
// same words.
function drawnFrom(words: string): number {
  const first = createHash('sha256').update(words).digest().readUInt32BE(0);
  return (first + 1) / (0xffffffff + 2);
}

// Whose turn it is among the ads a page may show: the more budget one has
// left, the more often it comes first. Drawn for each person, day and page,
// so the same page read again shows the same ads.
export function inTurnByBudget<T extends { id: string; budgetLeft: number }>(
  ads: T[],
  seed: string,
): T[] {
  return ads
    .map((ad) => ({
      ad,
      wait:
        -Math.log(drawnFrom(`${seed}:${ad.id}`)) /
        Math.max(0.01, ad.budgetLeft),
    }))
    .sort((a, b) => a.wait - b.wait)
    .map(({ ad }) => ad);
}

// Two lists taken by turns, the first of which is drawn; what one lacks, the
// other fills.
export function byTurns<A, B>(first: A[], second: B[], seed: string) {
  const lists: Array<Array<A | B>> =
    drawnFrom(seed) < 0.5 ? [first, second] : [second, first];
  const mixed: Array<A | B> = [];
  for (let i = 0; i < Math.max(first.length, second.length); i++) {
    for (const list of lists) if (i < list.length) mixed.push(list[i]);
  }
  return mixed;
}
