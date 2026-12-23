import type { Story } from '../types';

const publishedAt = (story: Pick<Story, 'createdAt'>) =>
  new Date(story.createdAt).getTime() || 0;

/**
 * The stories of a person in the order they play, which is the order they were
 * published in. The server gives the newest first.
 */
export function inPlayOrder<T extends Pick<Story, 'createdAt'>>(
  stories: T[],
): T[] {
  return [...stories].sort((a, b) => publishedAt(a) - publishedAt(b));
}

/**
 * Where a person's stories start: at the first one not seen yet, or from the
 * beginning when all of them were.
 */
export function firstToSee(stories: Pick<Story, 'isViewed'>[]): number {
  return Math.max(
    0,
    stories.findIndex((story) => !story.isViewed),
  );
}

/**
 * Which stories of a list are of the person of the one at `index`: from
 * `start` up to, and without, `end`. The stories of a person come together.
 */
export function storiesOfPerson(
  stories: Pick<Story, 'profileId'>[],
  index: number,
): { start: number; end: number } {
  const owner = stories[index]?.profileId;
  let start = index;
  let end = index + 1;
  while (start > 0 && stories[start - 1].profileId === owner) start -= 1;
  while (end < stories.length && stories[end].profileId === owner) end += 1;
  return { start, end };
}
