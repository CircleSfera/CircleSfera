import { ErrorCode } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import {
  type PromotableStory,
  whyStoryNotPromotable,
  whyStoryNotSold,
} from './promotable-story.js';

const NOW = new Date('2026-06-15T12:00:00Z');
const profile: PromotableStory['profile'] = {
  privacyLevel: 'PUBLIC',
  isAccountBanned: false,
  suspendedUntil: null,
};
const story = (over: Partial<PromotableStory> = {}): PromotableStory => ({
  id: 'story-1',
  moderationStatus: 'VISIBLE',
  moderationPassedAt: new Date('2026-06-15T09:00:00Z'),
  deletedAt: null,
  expiresAt: new Date(NOW.getTime() + 1),
  scheduledStatus: 'PUBLISHED',
  isCloseFriendsOnly: false,
  profile,
  ...over,
});

describe('whyStoryNotPromotable', () => {
  it('has nothing against a public story that passed moderation, until it ends', () => {
    expect(whyStoryNotPromotable(story(), NOW)).toBeNull();
  });

  it.each([
    ['none', null],
    ['one removed', story({ moderationStatus: 'REMOVED' })],
    ['one deleted', story({ deletedAt: NOW })],
    ['one whose time is over', story({ expiresAt: NOW })],
    [
      'one of a banned Profile',
      story({ profile: { ...profile, isAccountBanned: true } }),
    ],
    [
      'one deleted while it waited for the check',
      story({ deletedAt: NOW, moderationPassedAt: null }),
    ],
  ])('says %s is not there', (_what, given) => {
    expect(whyStoryNotPromotable(given, NOW)).toBe(ErrorCode.STORY_NOT_FOUND);
  });

  it.each([
    ['not checked yet', story({ moderationPassedAt: null })],
    ['held for staff to look at', story({ moderationStatus: 'FLAGGED' })],
    ['hidden while staff look at it', story({ moderationStatus: 'HIDDEN' })],
  ])('says to wait for one %s', (_what, given) => {
    expect(whyStoryNotPromotable(given, NOW)).toBe(
      ErrorCode.CONTENT_UNDER_REVIEW,
    );
  });

  it.each([
    ['for close friends', story({ isCloseFriendsOnly: true })],
    ['not published yet', story({ scheduledStatus: 'SCHEDULED' })],
    [
      'of a private Profile',
      story({ profile: { ...profile, privacyLevel: 'PRIVATE' } }),
    ],
  ])('says one %s is not public', (_what, given) => {
    expect(whyStoryNotPromotable(given, NOW)).toBe(
      ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC,
    );
  });
});

describe('whyStoryNotSold', () => {
  const HOUR = 3_600_000;
  const lasting = (ms: number) =>
    story({ expiresAt: new Date(NOW.getTime() + ms) });

  it.each([
    [HOUR, 1, null],
    [HOUR - 1, 1, ErrorCode.PROMOTION_STORY_ENDING_SOON],
    [HOUR - 1, 2, ErrorCode.PROMOTION_STORY_ENDING_SOON],
    [0, 1, ErrorCode.STORY_NOT_FOUND],
    [24 * HOUR + 1, 2, null],
    [24 * HOUR, 2, ErrorCode.PROMOTION_LONGER_THAN_STORY],
    [20 * HOUR, 2, ErrorCode.PROMOTION_LONGER_THAN_STORY],
  ])('of one with %i ms left, for %i days: %s', (left, days, refusal) => {
    expect(whyStoryNotSold(lasting(left), days, NOW)).toBe(refusal);
  });

  it('says first what is wrong with the story itself', () => {
    expect(whyStoryNotSold(story({ isCloseFriendsOnly: true }), 2, NOW)).toBe(
      ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC,
    );
    expect(whyStoryNotSold(null, 1, NOW)).toBe(ErrorCode.STORY_NOT_FOUND);
  });
});
