import {
  type NotPromotable,
  type PromotablePost,
  whyNotPromotable,
} from './promotable-post.js';

export type NotShownReason = NotPromotable | 'PAYMENT_DISPUTED';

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
