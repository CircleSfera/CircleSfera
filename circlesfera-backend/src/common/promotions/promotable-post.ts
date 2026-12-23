import { ErrorCode } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';

// What is read of a post to know whether it may be promoted.
export const PROMOTABLE_POST_SELECT = {
  id: true,
  moderationStatus: true,
  moderationPassedAt: true,
  deletedAt: true,
  archivedAt: true,
  scheduledStatus: true,
  visibility: true,
  contentRating: true,
  profile: { select: { privacyLevel: true } },
} as const satisfies Prisma.PostSelect;

export type PromotablePost = Prisma.PostGetPayload<{
  select: typeof PROMOTABLE_POST_SELECT;
}>;

export type NotPromotable =
  | ErrorCode.POST_NOT_FOUND
  | ErrorCode.CONTENT_UNDER_REVIEW
  | ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC;

/**
 * Why a post is not promoted, or null when it is: the same rule before it is
 * bought, when it is bought and while it runs, as the feed shows no other.
 * It must be published and for everyone, of a public Profile, checked by
 * automatic moderation, and not removed, deleted or archived.
 */
export function whyNotPromotable(
  post: PromotablePost | null | undefined,
): NotPromotable | null {
  if (
    post?.moderationStatus !== 'VISIBLE' ||
    post.deletedAt ||
    post.archivedAt ||
    post.scheduledStatus !== 'PUBLISHED'
  ) {
    return ErrorCode.POST_NOT_FOUND;
  }
  if (!post.moderationPassedAt) return ErrorCode.CONTENT_UNDER_REVIEW;
  if (post.visibility !== 'PUBLIC' || post.profile.privacyLevel !== 'PUBLIC') {
    return ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC;
  }
  return null;
}
