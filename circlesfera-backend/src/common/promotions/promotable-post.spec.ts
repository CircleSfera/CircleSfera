import { ErrorCode } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import { type PromotablePost, whyNotPromotable } from './promotable-post.js';

const post = (over: Partial<PromotablePost> = {}): PromotablePost => ({
  id: 'post-1',
  moderationStatus: 'VISIBLE',
  moderationPassedAt: new Date(),
  deletedAt: null,
  archivedAt: null,
  scheduledStatus: 'PUBLISHED',
  visibility: 'PUBLIC',
  contentRating: 'GENERAL',
  profile: { privacyLevel: 'PUBLIC' },
  ...over,
});

describe('whyNotPromotable', () => {
  it('has nothing against a public post that passed moderation, sensitive or not', () => {
    expect(whyNotPromotable(post())).toBeNull();
    expect(whyNotPromotable(post({ contentRating: 'MATURE' }))).toBeNull();
  });

  it.each([
    ['none', null],
    ['one removed', post({ moderationStatus: 'REMOVED' })],
    ['one flagged', post({ moderationStatus: 'FLAGGED' })],
    ['one deleted', post({ deletedAt: new Date() })],
    ['one archived', post({ archivedAt: new Date() })],
    ['one not published yet', post({ scheduledStatus: 'SCHEDULED' })],
    [
      'one deleted while it waited for the check',
      post({ deletedAt: new Date(), moderationPassedAt: null }),
    ],
  ])('says %s is not there', (_what, given) => {
    expect(whyNotPromotable(given)).toBe(ErrorCode.POST_NOT_FOUND);
  });

  it('says to wait for one not checked yet', () => {
    expect(whyNotPromotable(post({ moderationPassedAt: null }))).toBe(
      ErrorCode.CONTENT_UNDER_REVIEW,
    );
  });

  it.each([
    ['for followers', post({ visibility: 'FOLLOWERS' })],
    ['of a private Profile', post({ profile: { privacyLevel: 'PRIVATE' } })],
  ])('says one %s is not public', (_what, given) => {
    expect(whyNotPromotable(given)).toBe(
      ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC,
    );
  });
});
