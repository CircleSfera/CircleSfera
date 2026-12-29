import { ErrorCode } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';

// What is read of a story to know whether it may be promoted.
export const PROMOTABLE_STORY_SELECT = {
  id: true,
  moderationStatus: true,
  moderationPassedAt: true,
  deletedAt: true,
  expiresAt: true,
  scheduledStatus: true,
  isCloseFriendsOnly: true,
  profile: { select: { privacyLevel: true, isAccountBanned: true } },
} as const satisfies Prisma.StorySelect;

export type PromotableStory = Prisma.StoryGetPayload<{
  select: typeof PROMOTABLE_STORY_SELECT;
}>;

export type StoryNotPromotable =
  | ErrorCode.STORY_NOT_FOUND
  | ErrorCode.CONTENT_UNDER_REVIEW
  | ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC;

/**
 * Why a story is not promoted, or null when it is: as whyNotPromotable says of
 * a post. A story whose time is over is gone, whoever may still watch it in a
 * highlight or in its author's archive.
 */
export function whyStoryNotPromotable(
  story: PromotableStory | null | undefined,
  now: Date,
): StoryNotPromotable | null {
  if (
    !story ||
    story.moderationStatus === 'REMOVED' ||
    story.deletedAt ||
    story.expiresAt <= now ||
    story.profile.isAccountBanned
  ) {
    return ErrorCode.STORY_NOT_FOUND;
  }
  if (
    story.scheduledStatus !== 'PUBLISHED' ||
    story.isCloseFriendsOnly ||
    story.profile.privacyLevel !== 'PUBLIC'
  ) {
    return ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC;
  }
  if (story.moderationStatus !== 'VISIBLE' || !story.moderationPassedAt) {
    return ErrorCode.CONTENT_UNDER_REVIEW;
  }
  return null;
}
