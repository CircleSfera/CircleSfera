import { describe, expect, it } from 'vitest';
import type { Story } from '../types';
import { firstToSee, inPlayOrder, storiesOfPerson } from './storyOrder';

const story = (id: string, over: Partial<Story> = {}) =>
  ({ id, profileId: 'ana', ...over }) as Story;

describe('the order stories play in', () => {
  it('is the one they were published in, whatever the server gives first', () => {
    const newestFirst = [
      story('c', { createdAt: '2026-05-03T10:00:00Z' }),
      story('b', { createdAt: '2026-05-02T10:00:00Z' }),
      story('a', { createdAt: '2026-05-01T10:00:00Z' }),
    ];
    expect(inPlayOrder(newestFirst).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    // The list given is not changed.
    expect(newestFirst[0].id).toBe('c');
    // Without a date, as they came.
    expect(
      inPlayOrder([story('y'), story('x')] as Story[]).map((s) => s.id),
    ).toEqual(['y', 'x']);
  });

  it('starts at the first one not seen, or at the first when all were', () => {
    const seen = { isViewed: true };
    expect(firstToSee([story('a', seen), story('b'), story('c')])).toBe(1);
    expect(firstToSee([story('a'), story('b', seen)])).toBe(0);
    expect(firstToSee([story('a', seen), story('b', seen)])).toBe(0);
  });

  it('knows which stories are of the same person', () => {
    const bea = { profileId: 'bea' };
    const list = [story('a'), story('b', bea), story('c', bea), story('d')];
    expect(storiesOfPerson(list, 0)).toEqual({ start: 0, end: 1 });
    expect(storiesOfPerson(list, 2)).toEqual({ start: 1, end: 3 });
    expect(storiesOfPerson(list, 3)).toEqual({ start: 3, end: 4 });
  });
});
