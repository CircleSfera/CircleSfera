import { describe, expect, it } from 'vitest';
import { type PromotablePost, whyNotPromotable } from './promotable-post.js';
import {
  type PromotableStory,
  whyStoryNotPromotable,
} from './promotable-story.js';
import { whyNotShown } from './promotion-not-shown.js';

const NOW = new Date('2026-06-15T12:00:00Z');
const promotion = (targetType: string, disputedAt: Date | null = null) => ({
  targetType,
  disputedAt,
});
const story: PromotableStory = {
  id: 'story-1',
  moderationStatus: 'VISIBLE',
  moderationPassedAt: NOW,
  deletedAt: null,
  expiresAt: new Date('2026-06-15T13:00:00Z'),
  scheduledStatus: 'PUBLISHED',
  isCloseFriendsOnly: false,
  profile: {
    privacyLevel: 'PUBLIC',
    isAccountBanned: false,
    suspendedUntil: null,
  },
};
const { expiresAt: _, isCloseFriendsOnly: __, ...common } = story;
const post: PromotablePost = {
  ...common,
  archivedAt: null,
  visibility: 'PUBLIC',
  contentRating: 'GENERAL',
};

describe('whyNotShown', () => {
  it('says of a story what keeps it from being promoted, at the moment asked', () => {
    expect(whyNotShown(promotion('STORY'), { story }, NOW)).toBeNull();
    expect(whyNotShown(promotion('STORY'), { story }, story.expiresAt)).toBe(
      'STORY_NOT_FOUND',
    );
    expect(whyNotShown(promotion('STORY'), {}, NOW)).toBe('STORY_NOT_FOUND');
  });

  it('says of a post that is not there that it is gone, and nothing of a Profile', () => {
    expect(whyNotShown(promotion('POST'), { story }, NOW)).toBe(
      'POST_NOT_FOUND',
    );
    expect(whyNotShown(promotion('PROFILE'), {}, NOW)).toBeNull();
  });

  it('says that the Profile is suspended until the suspension ends, of a post and of a story', () => {
    const until = new Date('2026-06-15T12:30:00Z');
    const profile = { ...story.profile, suspendedUntil: until };
    for (const [targetType, promoted] of [
      ['POST', { post: { ...post, profile } }],
      ['STORY', { story: { ...story, profile } }],
    ] as const) {
      const why = (at: Date) =>
        whyNotShown(promotion(targetType), promoted, at);
      expect(why(NOW)).toBe('PROFILE_SUSPENDED');
      expect(why(until)).toBeNull();
    }
    // It is gone, whatever happens to the Profile.
    const removed = { ...post, profile, deletedAt: NOW };
    expect(whyNotShown(promotion('POST'), { post: removed }, NOW)).toBe(
      'POST_NOT_FOUND',
    );
  });

  it('is no reason to refuse a purchase, which has its own answer', () => {
    const profile = {
      ...story.profile,
      suspendedUntil: new Date('2026-06-15T12:30:00Z'),
    };
    expect(whyNotPromotable({ ...post, profile })).toBeNull();
    expect(whyStoryNotPromotable({ ...story, profile }, NOW)).toBeNull();
  });

  it.each(['POST', 'STORY', 'PROFILE'])(
    'says first that the bank disputes the payment: %s',
    (targetType) => {
      expect(whyNotShown(promotion(targetType, NOW), {}, NOW)).toBe(
        'PAYMENT_DISPUTED',
      );
    },
  );
});
