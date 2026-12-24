import type { CurrentUserData } from '../auth/decorators/current-user.decorator.js';

/**
 * A team member browses as the Business Profile they work on, so a list is
 * built, and cached, for that Profile and its owner's date of birth. The
 * member's own age is not the owner's: they see nothing that is paid for.
 */
export function withoutPromotionsForMembers<T>(
  user: CurrentUserData | null,
  feed: T,
): T {
  if (!user?.memberRole) return feed;
  const page = feed as { data?: unknown };
  if (!Array.isArray(page?.data)) return feed;
  return {
    ...page,
    data: page.data.filter(
      (item) => !(item as { isPromoted?: boolean } | null)?.isPromoted,
    ),
  } as T;
}
