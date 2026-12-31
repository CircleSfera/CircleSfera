import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  queryKeys,
  refreshHighlights,
  refreshPostLists,
  refreshStories,
} from './queryKeys';

const NAMES = Object.values(queryKeys).map(
  (key) => (key as (...of: string[]) => readonly unknown[])('x')[0] as string,
);
// Lists of words that are no key of the cache.
const NOT_KEYS = [
  '../components/marketing/features.ts',
  '../components/profile/profileTabUtils.ts',
  '../components/settings/settingsNav.ts',
  './actionLimit.ts',
  './queryKeys.ts',
];

const SOURCES = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'],
  { eager: true, import: 'default', query: '?raw' },
);

describe('the names of what is kept', () => {
  it('are written in one place only', () => {
    // An array that starts with one of them, or with a name nobody reads any
    // more. What follows a word or a type is an index, not an array.
    const byHand = new RegExp(
      String.raw`(?<![\w\]>)])\[\s*'(${[...NAMES, 'my-stories', 'highlights', 'bookmarks', 'bookmarkCheck', 'followers'].join('|')})'`,
    );
    const files = Object.keys(SOURCES);
    expect(files.length).toBeGreaterThan(500);
    expect(
      files.filter(
        (file) => !NOT_KEYS.includes(file) && byHand.test(SOURCES[file]),
      ),
    ).toEqual([]);
  });

  it('do not repeat', () => {
    expect(new Set(NAMES).size).toBe(NAMES.length);
  });
});

describe('what a change refreshes on the screens that are open', () => {
  const client = new QueryClient();
  const closes: (() => void)[] = [];

  // A screen that shows it, and how many times it asked for it.
  const open = (queryKey: readonly unknown[]) => {
    const queryFn = vi.fn().mockResolvedValue([]);
    closes.push(
      new QueryObserver(client, { queryKey, queryFn }).subscribe(() => {}),
    );
    return queryFn;
  };

  afterEach(() => {
    for (const close of closes.splice(0)) close();
    client.clear();
  });

  it.each([
    [
      'a highlight, on its Profile and on the highlight itself',
      refreshHighlights,
      [queryKeys.userHighlights('profile-1'), queryKeys.highlight('h-1')],
      queryKeys.stories(),
    ],
    [
      'a story, in the tray, on its Profile and in the archive',
      refreshStories,
      [
        queryKeys.stories(),
        queryKeys.userStories('ana'),
        queryKeys.myArchive(),
      ],
      queryKeys.userHighlights('profile-1'),
    ],
    [
      'a post, in every list and in the count of its Profile',
      refreshPostLists,
      [
        queryKeys.feed('following'),
        queryKeys.posts('explore', 'all'),
        queryKeys.frames(),
        queryKeys.userPosts('ana'),
        queryKeys.userFrames('ana'),
        queryKeys.userTagged('ana'),
        queryKeys.profile('ana'),
      ],
      queryKeys.stories(),
    ],
  ])('%s', async (_what, refresh, shown, other) => {
    const screens = shown.map(open);
    const apart = open(other);
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));

    refresh(client);

    await vi.waitFor(() => {
      for (const asked of screens) expect(asked).toHaveBeenCalledTimes(2);
    });
    expect(apart).toHaveBeenCalledTimes(1);
  });
});
