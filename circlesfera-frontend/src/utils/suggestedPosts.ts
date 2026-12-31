import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from './queryKeys';

/**
 * Reads again the lists that suggest posts (the feed, Explore and Frames)
 * after the person sets something aside, or takes it back.
 */
export function refreshSuggestedPosts(queryClient: QueryClient) {
  for (const queryKey of [
    queryKeys.feed(),
    queryKeys.posts('explore'),
    queryKeys.frames(),
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}
