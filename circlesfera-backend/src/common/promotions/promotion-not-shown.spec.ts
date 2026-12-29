import { describe, expect, it } from 'vitest';
import type { PromotableStory } from './promotable-story.js';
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
  profile: { privacyLevel: 'PUBLIC', isAccountBanned: false },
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

  it.each(['POST', 'STORY', 'PROFILE'])(
    'says first that the bank disputes the payment: %s',
    (targetType) => {
      expect(whyNotShown(promotion(targetType, NOW), {}, NOW)).toBe(
        'PAYMENT_DISPUTED',
      );
    },
  );
});
