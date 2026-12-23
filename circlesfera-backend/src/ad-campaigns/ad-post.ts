import { ErrorCode } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import {
  AWAITING_MODERATION,
  MODERATION_PASSED_POST,
} from '../common/policies/removed-content.policy.js';

// What an ad may show: a post or Frame already published, for everyone, of a
// public Profile, that automatic moderation checked and passed, and that is not removed, deleted
// or archived. The same rule as what may be promoted, and as what the feed
// shows of it.
export const ADVERTISABLE_POST = {
  ...MODERATION_PASSED_POST,
  visibility: 'PUBLIC',
  scheduledStatus: 'PUBLISHED',
  profile: { privacyLevel: 'PUBLIC' },
} as const satisfies Prisma.PostWhereInput;

// The post is the Profile's own and may be advertised. One only waiting for
// automatic moderation is told apart from one that is not there: the person
// waits for the first.
export async function assertAdvertisable(
  tx: Pick<Prisma.TransactionClient, 'post'>,
  profileId: string,
  postId: string,
): Promise<void> {
  const own = { id: postId, profileId };
  const post = await tx.post.findFirst({
    where: { ...own, ...ADVERTISABLE_POST },
    select: { id: true },
  });
  if (post) return;
  const waiting = await tx.post.findFirst({
    where: { ...own, ...ADVERTISABLE_POST, ...AWAITING_MODERATION },
    select: { id: true },
  });
  if (waiting) {
    throw AppException.BadRequest(
      ErrorCode.CONTENT_UNDER_REVIEW,
      'This content can be advertised once it has been checked.',
    );
  }
  throw AppException.NotFound(ErrorCode.POST_NOT_FOUND, 'Post not found');
}
