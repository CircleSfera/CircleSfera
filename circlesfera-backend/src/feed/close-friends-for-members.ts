import type { CurrentUserData } from '../auth/decorators/current-user.decorator.js';

const CLOSE_FRIEND = 'close_friend';

/**
 * A list as whoever reads it may know it. A team member browses as the
 * Business Profile they work on but cannot read its close friends, so a post
 * placed for being of one says nothing of it.
 */
export function withoutCloseFriendsForMembers<T extends { data: unknown[] }>(
  user: CurrentUserData,
  page: T,
): T {
  if (!user.memberRole) return page;
  const data = page.data.map((item) => {
    const post = item as {
      recommendationReason?: string;
      recommendationSignals?: string[];
    };
    if (post.recommendationReason !== CLOSE_FRIEND) return item;
    return {
      ...post,
      recommendationReason: undefined,
      recommendationSignals: post.recommendationSignals?.filter(
        (signal) => signal !== CLOSE_FRIEND,
      ),
    };
  });
  return { ...page, data };
}
