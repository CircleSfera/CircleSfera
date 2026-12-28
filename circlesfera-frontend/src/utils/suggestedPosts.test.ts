import { QueryClient } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { refreshSuggestedPosts } from './suggestedPosts';

it('reads again the feed, both views of Explore and Frames, and nothing else', () => {
  const queryClient = new QueryClient();
  const suggested = [
    ['feed', 'foryou'],
    ['posts', 'explore', 'foryou'],
    ['posts', 'explore', 'trending'],
    ['frames'],
  ];
  const others = [
    ['posts', 'tag', 'sea'],
    ['userPosts', 'ana'],
    ['post', 'p1'],
  ];
  for (const queryKey of [...suggested, ...others]) {
    queryClient.setQueryData(queryKey, []);
  }

  refreshSuggestedPosts(queryClient);

  const old = (queryKey: string[]) =>
    queryClient.getQueryState(queryKey)?.isInvalidated;
  expect(suggested.map(old)).toEqual([true, true, true, true]);
  expect(others.map(old)).toEqual([false, false, false]);
});
