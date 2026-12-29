import {
  type NotPromotable,
  type PromotablePost,
  whyNotPromotable,
} from './promotable-post.js';
import {
  type PromotableStory,
  type StoryNotPromotable,
  whyStoryNotPromotable,
} from './promotable-story.js';

export type NotShownReason =
  NotPromotable | StoryNotPromotable | 'PROFILE_SUSPENDED' | 'PAYMENT_DISPUTED';

// Kept on one whose payment arrives when it is already rejected or cancelled:
// it is never shown, and all of the payment goes back.
export const PAID_ONCE_ENDED = 'PAID_ONCE_ENDED';

// What its buyer is told.
export type NotShownNotice = NotShownReason | typeof PAID_ONCE_ENDED;

// What a promotion promotes, as it is now: its post or its story.
export type Promoted = {
  post?: PromotablePost | null;
  story?: PromotableStory | null;
};

/**
 * Why a promotion that runs, or is paused, is shown to nobody, or null when
 * nothing keeps it from being shown. A payment the bank disputes comes first:
 * it stops it whatever it promotes. Only a post or a story says more: a
 * Profile is not promoted any more. The suspension of its author is said once
 * nothing about the post or story itself keeps it from being shown, as it ends
 * by itself.
 */
export function whyNotShown(
  promotion: { targetType: string; disputedAt: Date | null },
  { post, story }: Promoted,
  now = new Date(),
): NotShownReason | null {
  if (promotion.disputedAt) return 'PAYMENT_DISPUTED';
  if (promotion.targetType === 'POST')
    return whyNotPromotable(post) ?? whileSuspended(post, now);
  if (promotion.targetType === 'STORY')
    return whyStoryNotPromotable(story, now) ?? whileSuspended(story, now);
  return null;
}

// A suspension that has ended says nothing.
function whileSuspended(
  promoted: PromotablePost | PromotableStory | null | undefined,
  now: Date,
): 'PROFILE_SUSPENDED' | null {
  const until = promoted?.profile.suspendedUntil;
  return until && until > now ? 'PROFILE_SUSPENDED' : null;
}
