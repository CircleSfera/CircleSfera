import { ErrorCode } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import { type PromotablePost, whyNotPromotable } from './promotable-post.js';

const profile: PromotablePost['profile'] = {
  privacyLevel: 'PUBLIC',
  isAccountBanned: false,
  suspendedUntil: null,
};
const post = (over: Partial<PromotablePost> = {}): PromotablePost => ({
  id: 'post-1',
  moderationStatus: 'VISIBLE',
  moderationPassedAt: new Date(),
  deletedAt: null,
  archivedAt: null,
  scheduledStatus: 'PUBLISHED',
  visibility: 'PUBLIC',
  contentRating: 'GENERAL',
  profile,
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
    ['one deleted', post({ deletedAt: new Date() })],
    ['one archived', post({ archivedAt: new Date() })],
    [
      'one of a banned Profile',
      post({ profile: { ...profile, isAccountBanned: true } }),
    ],
    [
      'one deleted while it waited for the check',
      post({ deletedAt: new Date(), moderationPassedAt: null }),
    ],
  ])('says %s is not there', (_what, given) => {
    expect(whyNotPromotable(given)).toBe(ErrorCode.POST_NOT_FOUND);
  });

  it.each([
    ['not checked yet', post({ moderationPassedAt: null })],
    ['held for staff to look at', post({ moderationStatus: 'FLAGGED' })],
    ['hidden while staff look at it', post({ moderationStatus: 'HIDDEN' })],
  ])('says to wait for one %s', (_what, given) => {
    expect(whyNotPromotable(given)).toBe(ErrorCode.CONTENT_UNDER_REVIEW);
  });

  it.each([
    ['for followers', post({ visibility: 'FOLLOWERS' })],
    ['not published yet', post({ scheduledStatus: 'SCHEDULED' })],
    [
      'of a private Profile',
      post({ profile: { ...profile, privacyLevel: 'PRIVATE' } }),
    ],
  ])('says one %s is not public', (_what, given) => {
    expect(whyNotPromotable(given)).toBe(
      ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC,
    );
  });
});
