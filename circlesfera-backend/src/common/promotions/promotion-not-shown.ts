import {
  type NotPromotable,
  type PromotablePost,
  whyNotPromotable,
} from './promotable-post.js';

export type NotShownReason = NotPromotable | 'PAYMENT_DISPUTED';

// Kept on one whose payment arrives when it is already rejected or cancelled:
// it is never shown, and all of the payment goes back.
export const PAID_ONCE_ENDED = 'PAID_ONCE_ENDED';

// What its buyer is told.
export type NotShownNotice = NotShownReason | typeof PAID_ONCE_ENDED;

/**
 * Why a promotion that runs, or is paused, is shown to nobody, or null when
 * nothing keeps it from being shown. A payment the bank disputes comes first:
 * it stops it whatever its post is. Only a post says more: a story or a
 * Profile is not promoted any more.
 */
export function whyNotShown(
  promotion: { targetType: string; disputedAt: Date | null },
  post: PromotablePost | null | undefined,
): NotShownReason | null {
  if (promotion.disputedAt) return 'PAYMENT_DISPUTED';
  return promotion.targetType === 'POST' ? whyNotPromotable(post) : null;
}
